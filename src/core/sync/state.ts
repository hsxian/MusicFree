/**
 * 本地快照 → 同步状态：不改动歌单 / 插件写入路径，靠与上次同步状态对比给新差异打时间戳
 */
import { v4 as uuidv4 } from 'uuid';

import { isLocalPlatform, mediaKey } from '@/utils/media';

import { emptySyncState } from './merge';

import type {
    SyncDeps,
    SyncEntry,
    SyncMapping,
    SyncPlaylist,
    SyncPlaylistFields,
    SyncRevision,
    SyncState,
} from './types';
import type { MusicItem } from '@/types';

export function starKey(ref: { platform: string; id: string }): string {
    return `${ref.platform}::${ref.id}`;
}

/** 「我喜欢」在各设备都是固定 id，必须共用同一同步身份，否则会同步成另一个歌单 */
const FAVORITE_SYNC_ID = 'favorite';

function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** 没变沿用旧版本；变了或首次出现才打本轮时间戳 */
function stamp<T>(
    previous: SyncEntry<T> | undefined,
    value: T,
    now: SyncRevision,
    baseline: SyncRevision,
): SyncEntry<T> {
    if (previous && sameValue(previous.value, value)) {
        return previous;
    }
    return { value, rev: previous ? now : baseline };
}

/** 本轮时间戳要严格晚于上次写出的任一版本，避免合并时被自己的旧文件压住 */
export function latestRevisionAt(state: SyncState | undefined): number {
    let latest = 0;
    const visit = (entry: SyncEntry<unknown> | undefined) => {
        if (entry && entry.rev.at > latest) {
            latest = entry.rev.at;
        }
    };
    if (state) {
        for (const playlist of Object.values(state.playlists)) {
            visit(playlist.deleted);
            for (const field of Object.values(playlist.fields)) {
                visit(field);
            }
            for (const track of Object.values(playlist.tracks)) {
                visit(track);
            }
        }
        for (const item of Object.values(state.starred)) {
            visit(item);
        }
        visit(state.plugins.order);
        for (const group of [
            state.plugins.installed,
            state.plugins.subscriptions,
            state.plugins.alternatives,
        ]) {
            for (const item of Object.values(group)) {
                visit(item);
            }
        }
    }
    return latest;
}

/** 只处理歌单 / 收藏 / 插件三段；本地平台曲跨设备无意义，直接剔除 */
export async function buildLocalState(
    deps: SyncDeps,
    mapping: SyncMapping,
    previous: SyncState | undefined,
    now: SyncRevision,
): Promise<SyncState> {
    const baseline: SyncRevision = { at: 0, device: '' };
    const envelope = await deps.backup.createBackup([
        'musicSheets',
        'starredPlaylists',
        'plugins',
    ]);
    const sections = envelope.sections;
    const localPlaylists = deps.playlist.getLocalPlaylists();
    const state = emptySyncState();

    for (const item of localPlaylists) {
        if (!mapping.byLocal[item.id]) {
            const syncId =
                item.id === FAVORITE_SYNC_ID ? FAVORITE_SYNC_ID : uuidv4();
            mapping.byLocal[item.id] = syncId;
            mapping.bySync[syncId] = item.id;
        }
    }

    const seenPlaylists = new Set<string>();
    for (const sheet of sections.musicSheets ?? []) {
        const syncId = mapping.byLocal[sheet.id];
        if (!syncId) {
            continue;
        }
        seenPlaylists.add(syncId);
        const prev = previous?.playlists[syncId];
        const info = localPlaylists.find(item => item.id === sheet.id);
        const fieldBase = { at: sheet.createdAt ?? 0, device: '' };
        const fields: SyncPlaylistFields = {
            title: stamp(prev?.fields.title, sheet.title, now, fieldBase),
        };
        if (sheet.description !== undefined) {
            fields.description = stamp(
                prev?.fields.description,
                sheet.description,
                now,
                fieldBase,
            );
        }
        if (sheet.createdAt !== undefined) {
            fields.createdAt = stamp(
                prev?.fields.createdAt,
                sheet.createdAt,
                now,
                fieldBase,
            );
        }
        if (sheet.sortMode !== undefined) {
            fields.sortMode = stamp(
                prev?.fields.sortMode,
                sheet.sortMode,
                now,
                fieldBase,
            );
        }
        const artwork = info?.hasCustomArtwork
            ? await deps.artwork.read(info.artwork ?? '')
            : undefined;
        if (artwork !== undefined) {
            fields.artwork = stamp(
                prev?.fields.artwork,
                artwork,
                now,
                fieldBase,
            );
        } else if (prev?.fields.artwork) {
            // 空串是清除封面的信号，应用端据此恢复自动封面
            fields.artwork = { value: '', rev: now };
        }

        const tracks: SyncPlaylist['tracks'] = {};
        const seen = new Set<string>();
        for (const item of sheet.musicList) {
            if (isLocalPlatform(item.platform)) {
                continue;
            }
            const key = mediaKey(item);
            seen.add(key);
            // 备份信封是深只读快照；同步状态只比较与透传，不写入曲目
            tracks[key] = stamp(
                prev?.tracks[key],
                item as MusicItem,
                now,
                baseline,
            );
        }
        for (const [key, entry] of Object.entries(prev?.tracks ?? {})) {
            if (seen.has(key)) {
                continue;
            }
            tracks[key] =
                entry.value === null ? entry : { value: null, rev: now };
        }
        state.playlists[syncId] = { fields, tracks };
    }

    for (const [syncId, playlist] of Object.entries(
        previous?.playlists ?? {},
    )) {
        if (seenPlaylists.has(syncId)) {
            continue;
        }
        state.playlists[syncId] = playlist.deleted
            ? playlist
            : {
                  fields: {} as SyncState['playlists'][string]['fields'],
                  tracks: {},
                  deleted: { value: true, rev: now },
              };
    }

    const starredKeys = new Set<string>();
    for (const item of sections.starredPlaylists ?? []) {
        if (isLocalPlatform(item.platform)) {
            continue;
        }
        const key = starKey(item);
        starredKeys.add(key);
        state.starred[key] = stamp(previous?.starred[key], item, now, baseline);
    }
    for (const [key, entry] of Object.entries(previous?.starred ?? {})) {
        if (!starredKeys.has(key)) {
            state.starred[key] =
                entry.value === null ? entry : { value: null, rev: now };
        }
    }

    const plugins = sections.plugins;
    const installed = plugins?.installed ?? [];
    const urls = installed.map(item => item.srcUrl);
    state.plugins.order = stamp(previous?.plugins.order, urls, now, baseline);
    for (const item of installed) {
        const prev = previous?.plugins.installed[item.srcUrl];
        state.plugins.installed[item.srcUrl] =
            prev?.value === null ? prev : stamp(prev, item, now, baseline);
    }
    for (const [key, entry] of Object.entries(
        previous?.plugins.installed ?? {},
    )) {
        if (!urls.includes(key)) {
            state.plugins.installed[key] =
                entry.value === null ? entry : { value: null, rev: now };
        }
    }

    const subscriptions = plugins?.subscriptions ?? [];
    const subUrls = subscriptions.map(item => item.url);
    for (const item of subscriptions) {
        state.plugins.subscriptions[item.url] = stamp(
            previous?.plugins.subscriptions[item.url],
            item,
            now,
            baseline,
        );
    }
    for (const [key, entry] of Object.entries(
        previous?.plugins.subscriptions ?? {},
    )) {
        if (!subUrls.includes(key)) {
            state.plugins.subscriptions[key] =
                entry.value === null ? entry : { value: null, rev: now };
        }
    }

    const alternatives = plugins?.alternatives ?? [];
    const platforms = alternatives.map(item => item.platform);
    for (const item of alternatives) {
        state.plugins.alternatives[item.platform] = stamp(
            previous?.plugins.alternatives[item.platform],
            item,
            now,
            baseline,
        );
    }
    for (const [key, entry] of Object.entries(
        previous?.plugins.alternatives ?? {},
    )) {
        if (!platforms.includes(key)) {
            state.plugins.alternatives[key] =
                entry.value === null ? entry : { value: null, rev: now };
        }
    }

    return state;
}

export function liveValues<T>(
    entries: Record<string, SyncEntry<T | null>>,
): T[] {
    return Object.values(entries)
        .map(entry => entry.value)
        .filter((value): value is T => value !== null);
}
