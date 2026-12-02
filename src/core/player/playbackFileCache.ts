/**
 * 播放文件缓存：整曲下载到私有目录，命中后直接播本地文件。
 * 与用户「已下载」库、sourceCache（URL 结果）和原生流式字节缓存互不混用。
 */
import { exists, mkdir, unlink } from '@dr.pogodin/react-native-fs';

import { readTags } from '@/infra/audioTags';
import { playbackCacheDir } from '@/infra/paths';
import {
    getObject,
    getOrCreateMMKV,
    getStoreVersion,
    setObject,
    setStoreVersion,
} from '@/infra/storage';
import {
    DownloadConflictStrategy,
    downloadEngine,
    isDownloadEngineSupported,
} from '@/native/downloadEngine';
import { contentKeyOf, isLocalPlatform } from '@/utils/media';

import { sourceCacheKey } from './sourceCache';

import type { AudioSource } from '@/native/audioEngine';
import type { MediaRef, MusicItem, QualityKey } from '@/types';

const STORE_ID = 'Cache.PlaybackFile';
const TASK_PREFIX = 'playback-cache:';
/** 进度停滞上限：无字节进账超过此时长即放弃，回退远程串流 */
const STALL_MS = 10_000;
/** 单曲缓存总预算：防止超大文件长期占住下载引擎 */
const TOTAL_MS = 3 * 60_000;
/** 看门狗周期 */
const TICK_MS = 1_000;
/** 默认容量 512MB，由 Player 用 basic.maxCacheSize 覆盖 */
const DEFAULT_LIMIT = 512 * 1024 * 1024;
/** 索引格式版本：旧索引里的文件可能来自插件兜底拿错的曲目，升级后丢弃重建 */
const STORE_VERSION = 2;

/** 归一化歌名/歌手用于比对：插件兜底可能拿同名不同歌手的版本，不能只靠 URL 成功就缓存 */
function matchesItem(
    tags: { fields: Record<string, string[]> },
    item: Pick<MusicItem, 'title' | 'artist'>,
): boolean {
    const norm = (value: string) =>
        value.toLowerCase().replace(/[^0-9a-z\u4e00-\u9fa5]/g, '');
    const title = tags.fields.TITLE?.[0];
    const artist = tags.fields.ARTIST?.[0];
    // 读不出 tag（无 ID3 的正经文件）时无从校验，放行缓存：
    // 否则每次联网都整首下完又丢弃，永不命中，白耗流量。真错版仍带 tag 且对不上，照样拦。
    if (!title || !artist) {
        return true;
    }
    return norm(title) === norm(item.title) && norm(artist) === norm(item.artist);
}

interface CacheEntry {
    contentKey: string;
    path: string;
    platform: string;
    id: string;
    quality: QualityKey;
    sizeBytes: number;
    lastAccess: number;
}

interface PendingTask {
    taskId: string;
    contentKey: string;
    platform: string;
    id: string;
    title: string;
    artist: string;
    quality: QualityKey;
    attemptId?: number;
    resolve: (path: string | null) => void;
    lastProgressAt: number;
    startedAt: number;
}

function isValidEntry(value: unknown): value is CacheEntry {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const entry = value as Record<string, unknown>;
    return (
        typeof entry.contentKey === 'string' &&
        typeof entry.path === 'string' &&
        typeof entry.platform === 'string' &&
        typeof entry.id === 'string' &&
        typeof entry.quality === 'string' &&
        typeof entry.sizeBytes === 'number' &&
        Number.isFinite(entry.sizeBytes) &&
        typeof entry.lastAccess === 'number' &&
        Number.isFinite(entry.lastAccess)
    );
}

/** 播放文件缓存；未缓存 / 下载失败一律返回 null，由调用方回退原有远程播放 */
export class PlaybackFileCache {
    readonly #mmkv = getOrCreateMMKV(STORE_ID);
    readonly #entries = new Map<string, CacheEntry>();
    readonly #inflight = new Map<string, Promise<string | null>>();
    readonly #pending = new Map<string, PendingTask>();
    #watchdog: ReturnType<typeof setInterval> | undefined;
    #setupPromise: Promise<void> | undefined;
    #limitBytes = DEFAULT_LIMIT;

    /** 容量与 basic.maxCacheSize 共用同一上限 */
    configure(limitBytes: number): void {
        if (Number.isFinite(limitBytes) && limitBytes > 0) {
            this.#limitBytes = limitBytes;
        }
    }

    setup(): Promise<void> {
        this.#setupPromise ??= this.#doSetup();
        return this.#setupPromise;
    }

    async #doSetup(): Promise<void> {
        mkdir(playbackCacheDir).catch(() => undefined);
        this.#hydrate();
        if (!isDownloadEngineSupported) {
            return;
        }
        // 首个缓存任务必须排在下载引擎初始化之后；失败不抛，任务侧再按 unsupported 回退
        await downloadEngine.setup().catch(() => undefined);
        downloadEngine.onComplete(event => {
            this.#finish(
                event.taskId,
                event.attemptId,
                event.path,
                event.sizeBytes,
                event.contentKey,
            ).catch(() => undefined);
            downloadEngine.ackCompletion(event.taskId);
        });
        downloadEngine.onError(event => {
            console.warn(
                `[PlaybackCache] task=${event.taskId} 下载失败 ${event.code}/${event.phase} http=${event.httpStatus}`,
            );
            this.#settle(event.taskId, null, event.attemptId);
        });
        downloadEngine.onCanceled(event =>
            this.#settle(event.taskId, null, event.attemptId),
        );
        downloadEngine.onPaused(event => {
            const task = this.#pending.get(event.taskId);
            if (!task || !this.#isAttempt(task, event.attemptId)) {
                return;
            }
            // dataSync 前台服务超时被系统暂停：本次不等续传，直接回退远程播放
            downloadEngine.cancel(event.taskId).catch(() => undefined);
            this.#settle(event.taskId, null, event.attemptId);
        });
        downloadEngine.onProgress(event => {
            const task = this.#pending.get(event.taskId);
            if (task && this.#isAttempt(task, event.attemptId)) {
                task.lastProgressAt = Date.now();
            }
        });
        this.#watchdog = setInterval(() => this.#checkStall(), TICK_MS);
    }

    /** 已缓存且文件仍在则返回本地路径 */
    async get(ref: MediaRef, quality: QualityKey): Promise<string | null> {
        if (isLocalPlatform(ref.platform)) {
            return null;
        }
        const key = sourceCacheKey(ref, quality);
        const entry = this.#entries.get(key);
        if (!entry || !(await exists(entry.path))) {
            if (entry) {
                this.#delete(key);
            }
            return null;
        }
        entry.lastAccess = Date.now();
        this.#entries.delete(key);
        this.#entries.set(key, entry);
        this.#persist(key, entry);
        return entry.path;
    }

    /** 用精确 progressive 音源整曲下载；失败返回 null，不影响原播放路径 */
    async ensure(
        item: MusicItem,
        quality: QualityKey,
        source: AudioSource,
    ): Promise<string | null> {
        await this.setup();
        if (!isDownloadEngineSupported || isLocalPlatform(item.platform)) {
            return null;
        }
        const cached = await this.get(item, quality);
        if (cached) {
            return cached;
        }
        const key = sourceCacheKey(item, quality);
        const existing = this.#inflight.get(key);
        if (existing) {
            return existing;
        }
        const task = this.#download(item, quality, source);
        this.#inflight.set(key, task);
        try {
            return await task;
        } finally {
            this.#inflight.delete(key);
        }
    }

    /** 取消指定曲目的在途缓存；切歌时丢弃旧预取结果 */
    cancel(ref: MediaRef, quality: QualityKey): void {
        const taskId = `${TASK_PREFIX}${contentKeyOf(ref, quality)}`;
        if (!this.#pending.has(taskId)) {
            return;
        }
        downloadEngine.cancel(taskId).catch(() => undefined);
        this.#settle(taskId, null);
    }

    /** 取消全部在途缓存：用户主动切歌 / 停止时立即收口，不让 reconciler 等下载 */
    cancelAll(): void {
        for (const taskId of [...this.#pending.keys()]) {
            downloadEngine.cancel(taskId).catch(() => undefined);
            this.#settle(taskId, null);
        }
    }

    async getSize(): Promise<number> {
        let total = 0;
        for (const [key, entry] of this.#entries) {
            if (await exists(entry.path)) {
                total += entry.sizeBytes;
            } else {
                this.#delete(key);
            }
        }
        return total;
    }

    async clear(): Promise<void> {
        for (const [key, entry] of this.#entries) {
            this.#delete(key);
            await unlink(entry.path).catch(() => undefined);
        }
        for (const taskId of [...this.#pending.keys()]) {
            downloadEngine.cancel(taskId).catch(() => undefined);
            this.#settle(taskId, null);
        }
        this.#inflight.clear();
    }

    /** 平台身份变化后失效该平台的缓存索引与文件 */
    async invalidatePlatform(platform: string): Promise<void> {
        for (const [key, entry] of this.#entries) {
            if (entry.platform !== platform) {
                continue;
            }
            this.#delete(key);
            await unlink(entry.path).catch(() => undefined);
        }
    }

    dispose(): void {
        if (this.#watchdog) {
            clearInterval(this.#watchdog);
            this.#watchdog = undefined;
        }
    }

    async #download(
        item: MusicItem,
        quality: QualityKey,
        source: AudioSource,
    ): Promise<string | null> {
        const contentKey = contentKeyOf(item, quality);
        const taskId = `${TASK_PREFIX}${contentKey}`;
        const promise = new Promise<string | null>(resolve => {
            this.#pending.set(taskId, {
                taskId,
                contentKey,
                platform: item.platform,
                id: item.id,
                title: item.title,
                artist: item.artist,
                quality,
                resolve,
                lastProgressAt: Date.now(),
                startedAt: Date.now(),
            });
        });
        console.warn(`[PlaybackCache] task=${taskId} start`);
        try {
            const ack = await downloadEngine.start({
                taskId,
                attemptId: 0,
                contentKey,
                url: source.url,
                ...(source.headers ? { headers: source.headers } : {}),
                destDir: playbackCacheDir,
                stagingKey: contentKey,
                finalName: contentKey,
                conflictStrategy: DownloadConflictStrategy.Overwrite,
            });
            const task = this.#pending.get(taskId);
            if (task) {
                task.attemptId = ack.attemptId;
            }
            return await promise;
        } catch {
            this.#settle(taskId, null);
            return null;
        }
    }

    #isAttempt(task: PendingTask, attemptId: number | undefined): boolean {
        return task.attemptId === undefined || task.attemptId === attemptId;
    }

    async #finish(
        taskId: string,
        attemptId: number | undefined,
        path: string | undefined,
        sizeBytes: number,
        contentKey: string,
    ): Promise<void> {
        const task = this.#pending.get(taskId);
        if (
            !task ||
            !this.#isAttempt(task, attemptId) ||
            !path ||
            task.contentKey !== contentKey
        ) {
            this.#settle(taskId, null, attemptId);
            return;
        }
        if (!(await exists(path))) {
            this.#settle(taskId, null, attemptId);
            return;
        }
        try {
            const tags = await readTags(path);
            if (!matchesItem(tags, task)) {
                // 插件兜底拿到了同名错曲：删文件、不写索引，交回上层升档重试
                await unlink(path).catch(() => undefined);
                console.warn(
                    `[PlaybackCache] task=${taskId} 曲目身份不符，丢弃 ` +
                        `tagTitle=${JSON.stringify(tags.fields.TITLE?.[0] ?? null)} ` +
                        `tagArtist=${JSON.stringify(tags.fields.ARTIST?.[0] ?? null)} ` +
                        `wantTitle=${JSON.stringify(task.title)} ` +
                        `wantArtist=${JSON.stringify(task.artist)}`,
                );
                this.#settle(taskId, null, attemptId);
                return;
            }
        } catch {
            // 无 tag / 格式不支持时无从校验，不误杀缓存
        }
        const key = sourceCacheKey(
            { platform: task.platform, id: task.id },
            task.quality,
        );
        this.#entries.set(key, {
            contentKey: task.contentKey,
            path,
            platform: task.platform,
            id: task.id,
            quality: task.quality,
            sizeBytes:
                Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0,
            lastAccess: Date.now(),
        });
        this.#persist(key, this.#entries.get(key) as CacheEntry);
        this.#evict();
        this.#settle(taskId, path, attemptId);
    }

    #settle(taskId: string, path: string | null, attemptId?: number): void {
        const task = this.#pending.get(taskId);
        if (
            !task ||
            (attemptId !== undefined && !this.#isAttempt(task, attemptId))
        ) {
            return;
        }
        this.#pending.delete(taskId);
        task.resolve(path);
    }

    #checkStall(): void {
        const now = Date.now();
        for (const [taskId, task] of this.#pending) {
            if (
                now - task.lastProgressAt < STALL_MS &&
                now - task.startedAt < TOTAL_MS
            ) {
                continue;
            }
            downloadEngine.cancel(taskId).catch(() => undefined);
            this.#settle(taskId, null);
        }
    }

    #hydrate(): void {
        try {
            // 老版本索引里的文件可能来自插件兜底拿错的曲目，清掉索引与文件重新下载
            if (getStoreVersion(this.#mmkv) < STORE_VERSION) {
                for (const key of this.#mmkv.getAllKeys()) {
                    const entry = getObject<unknown>(this.#mmkv, key);
                    if (isValidEntry(entry)) {
                        unlink(entry.path).catch(() => undefined);
                    }
                    this.#mmkv.remove(key);
                }
                setStoreVersion(this.#mmkv, STORE_VERSION);
                return;
            }
            for (const key of this.#mmkv.getAllKeys()) {
                if (key.startsWith('$')) {
                    continue;
                }
                const entry = getObject<unknown>(this.#mmkv, key);
                if (!isValidEntry(entry)) {
                    this.#mmkv.remove(key);
                    continue;
                }
                this.#entries.set(key, entry);
            }
        } catch {
            // 索引损坏时以空缓存起步，不牵连播放
        }
    }

    #persist(key: string, entry: CacheEntry): void {
        try {
            setObject(this.#mmkv, key, entry);
        } catch {
            // 缓存索引写失败只影响本次命中，不阻断播放
        }
    }

    #delete(key: string): void {
        this.#entries.delete(key);
        try {
            this.#mmkv.remove(key);
        } catch {
            // 忽略落盘删除失败
        }
    }

    #evict(): void {
        const sorted = [...this.#entries.values()].sort(
            (a, b) => a.lastAccess - b.lastAccess,
        );
        let total = sorted.reduce((sum, entry) => sum + entry.sizeBytes, 0);
        for (const entry of sorted) {
            if (total <= this.#limitBytes) {
                break;
            }
            for (const [key, candidate] of this.#entries) {
                if (candidate === entry) {
                    this.#delete(key);
                    unlink(entry.path).catch(() => undefined);
                    total -= entry.sizeBytes;
                    break;
                }
            }
        }
    }
}

/** 全局单实例：播放器、设置页共用同一份索引 */
export const playbackFileCache = new PlaybackFileCache();
