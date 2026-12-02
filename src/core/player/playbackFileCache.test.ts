import { PlaybackFileCache } from './playbackFileCache';

import type { DownloadCompleteEvent } from '@/native/downloadEngine';
import type { MusicItem } from '@/types';

const mockExists = jest.fn(async (_path: string) => true);
const mockUnlink = jest.fn(async (_path: string) => undefined);
const mockMkdir = jest.fn(async (_path: string) => undefined);

jest.mock('@dr.pogodin/react-native-fs', () => ({
    exists: (path: string) => mockExists(path),
    mkdir: (path: string) => mockMkdir(path),
    unlink: (path: string) => mockUnlink(path),
}));

jest.mock('@/infra/paths', () => ({ playbackCacheDir: '/cache/playback' }));

const mockReadTags = jest.fn(async (_path: string) => ({
    fields: { TITLE: ['测试曲'], ARTIST: ['测试'] },
    durationMs: 100000,
    bitrateKbps: 128,
    sampleRateHz: 44100,
    channels: 2,
    hasCoverArt: false,
}));
jest.mock('@/infra/audioTags', () => ({
    readTags: (path: string) => mockReadTags(path),
}));

const mockStore = new Map<string, string>();
const mockMmkV = {
    getAllKeys: () => [...mockStore.keys()],
    getString: (key: string) => mockStore.get(key),
    remove: (key: string) => mockStore.delete(key),
    set: (key: string, value: string) => mockStore.set(key, value),
};
jest.mock('@/infra/storage', () => ({
    getObject: (instance: typeof mockMmkV, key: string) =>
        instance.getString(key)
            ? JSON.parse(instance.getString(key)!)
            : undefined,
    getOrCreateMMKV: () => mockMmkV,
    setObject: (instance: typeof mockMmkV, key: string, value: unknown) => {
        instance.set(key, JSON.stringify(value));
        return true;
    },
}));

const mockListeners: Record<string, (event: any) => void> = {};
const mockStart = jest.fn(async (_request: any) => ({
    taskId: '',
    attemptId: 7,
    existingBytes: 0,
}));
const mockCancel = jest.fn(async (_taskId: string) => undefined);
const mockAckCompletion = jest.fn((_taskId: string) => undefined);

jest.mock('@/native/downloadEngine', () => ({
    DownloadConflictStrategy: { Overwrite: 'overwrite' },
    isDownloadEngineSupported: true,
    downloadEngine: {
        setup: jest.fn(async () => undefined),
        start: (request: any) => mockStart(request),
        cancel: (taskId: string) => mockCancel(taskId),
        ackCompletion: (taskId: string) => mockAckCompletion(taskId),
        onComplete: (cb: (event: DownloadCompleteEvent) => void) => {
            mockListeners.onComplete = cb;
            return () => undefined;
        },
        onError: (cb: (event: any) => void) => {
            mockListeners.onError = cb;
            return () => undefined;
        },
        onCanceled: (cb: (event: any) => void) => {
            mockListeners.onCanceled = cb;
            return () => undefined;
        },
        onPaused: (cb: (event: any) => void) => {
            mockListeners.onPaused = cb;
            return () => undefined;
        },
        onProgress: (cb: (event: any) => void) => {
            mockListeners.onProgress = cb;
            return () => undefined;
        },
    },
}));

const item: MusicItem = {
    platform: 'test',
    id: 'track-1',
    title: '测试曲',
    artist: '测试',
    album: '测试专辑',
    artwork: '',
    duration: 100,
};

describe('PlaybackFileCache', () => {
    beforeEach(() => {
        mockStore.clear();
        mockExists.mockClear();
        mockExists.mockResolvedValue(true);
        mockUnlink.mockClear();
        mockStart.mockClear();
        mockCancel.mockClear();
        mockAckCompletion.mockClear();
        mockReadTags.mockClear();
        mockReadTags.mockResolvedValue({
            fields: { TITLE: ['测试曲'], ARTIST: ['测试'] },
            durationMs: 100000,
            bitrateKbps: 128,
            sampleRateHz: 44100,
            channels: 2,
            hasCoverArt: false,
        });
        for (const key of Object.keys(mockListeners)) {
            delete mockListeners[key];
        }
    });

    it('下载完成后记入索引，命中不再重复下载', async () => {
        const cache = new PlaybackFileCache();
        await cache.setup();
        let taskId = '';
        let contentKey = '';
        mockStart.mockImplementationOnce(async request => {
            taskId = request.taskId;
            contentKey = request.contentKey;
            return { ...request, attemptId: 7, existingBytes: 0 };
        });

        const pending = cache.ensure(item, 'standard', {
            url: 'https://example.com/a.mp3',
        });
        for (let i = 0; i < 20 && mockStart.mock.calls.length === 0; i += 1) {
            await new Promise<void>(resolve => setImmediate(resolve));
        }
        mockListeners.onComplete!({
            taskId,
            attemptId: 7,
            contentKey,
            path: '/cache/playback/abc.mp3',
            extension: 'mp3',
            sizeBytes: 2048,
            taggedOk: true,
        });

        await expect(pending).resolves.toBe('/cache/playback/abc.mp3');
        expect(mockStart).toHaveBeenCalledTimes(1);
        expect(mockStart.mock.calls[0]![0]).toMatchObject({
            url: 'https://example.com/a.mp3',
            destDir: '/cache/playback',
            conflictStrategy: 'overwrite',
        });
        expect(mockAckCompletion).toHaveBeenCalledWith(taskId);

        await expect(cache.get(item, 'standard')).resolves.toBe(
            '/cache/playback/abc.mp3',
        );
        expect(mockStart).toHaveBeenCalledTimes(1);
        cache.dispose();
    });

    it('取消在途缓存后回退为空', async () => {
        const cache = new PlaybackFileCache();
        await cache.setup();
        let taskId = '';
        mockStart.mockImplementationOnce(async request => {
            taskId = request.taskId;
            return { ...request, attemptId: 7, existingBytes: 0 };
        });

        const pending = cache.ensure(item, 'standard', {
            url: 'https://example.com/a.mp3',
        });
        await Promise.resolve();
        cache.cancel(item, 'standard');

        await expect(pending).resolves.toBeNull();
        expect(mockCancel).toHaveBeenCalledWith(taskId);
        cache.dispose();
    });

    it('下载文件 tag 与曲目不符时丢弃，不写入索引', async () => {
        mockReadTags.mockResolvedValue({
            fields: { TITLE: ['爸爸妈妈'], ARTIST: ['DJ Wave'] },
            durationMs: 100000,
            bitrateKbps: 128,
            sampleRateHz: 44100,
            channels: 2,
            hasCoverArt: false,
        });
        const cache = new PlaybackFileCache();
        await cache.setup();
        let taskId = '';
        let contentKey = '';
        mockStart.mockImplementationOnce(async request => {
            taskId = request.taskId;
            contentKey = request.contentKey;
            return { ...request, attemptId: 7, existingBytes: 0 };
        });

        const pending = cache.ensure(item, 'standard', {
            url: 'https://example.com/wrong.mp3',
        });
        for (let i = 0; i < 10 && !taskId; i++) {
            await Promise.resolve();
        }
        mockListeners.onComplete!({
            taskId,
            attemptId: 7,
            contentKey,
            path: '/cache/playback/wrong.mp3',
            extension: 'mp3',
            sizeBytes: 2048,
            taggedOk: true,
        });

        await expect(pending).resolves.toBeNull();
        expect(mockUnlink).toHaveBeenCalledWith('/cache/playback/wrong.mp3');
        await expect(cache.get(item, 'standard')).resolves.toBeNull();
        cache.dispose();
    });

    it('下载文件读不出 tag 时不误杀，仍写入索引', async () => {
        mockReadTags.mockResolvedValue({
            fields: { TITLE: [], ARTIST: [] },
            durationMs: 100000,
            bitrateKbps: 128,
            sampleRateHz: 44100,
            channels: 2,
            hasCoverArt: false,
        });
        const cache = new PlaybackFileCache();
        await cache.setup();
        let taskId = '';
        let contentKey = '';
        mockStart.mockImplementationOnce(async request => {
            taskId = request.taskId;
            contentKey = request.contentKey;
            return { ...request, attemptId: 7, existingBytes: 0 };
        });

        const pending = cache.ensure(item, 'standard', {
            url: 'https://example.com/notag.mp3',
        });
        for (let i = 0; i < 20 && mockStart.mock.calls.length === 0; i += 1) {
            await new Promise<void>(resolve => setImmediate(resolve));
        }
        mockListeners.onComplete!({
            taskId,
            attemptId: 7,
            contentKey,
            path: '/cache/playback/notag.mp3',
            extension: 'mp3',
            sizeBytes: 2048,
            taggedOk: true,
        });

        await expect(pending).resolves.toBe('/cache/playback/notag.mp3');
        expect(mockUnlink).not.toHaveBeenCalled();
        await expect(cache.get(item, 'standard')).resolves.toBe(
            '/cache/playback/notag.mp3',
        );
        cache.dispose();
    });
});
