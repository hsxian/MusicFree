/**
 * WebDAV 多设备同步编排：同同步码目录下每台设备一个状态文件，读全量 → 合并 → 差量应用 → 回写自己
 */
import { appVersion, os } from '@/infra/device';
import { getInstallationId } from '@/infra/installationId';
import { createWebdavStore } from '@/infra/webdav';
import { isLocalPlatform } from '@/utils/media';
import { utf8ByteLength } from '@/utils/text';

import { applyMergedState } from './apply';
import { createArtworkPort } from './artwork';
import { mergeSyncStates } from './merge';
import {
    newSyncSpace,
    normalizeSyncSpace,
    syncDir,
    syncFilePath,
} from './space';
import { buildLocalState, latestRevisionAt } from './state';
import { readSyncMapping, writeSyncMapping } from './store';

import type {
    ISync,
    SyncDeps,
    SyncEnvelope,
    SyncRunResult,
    SyncState,
} from './types';

const MAX_STATE_BYTES = 64 * 1024 * 1024;

function validEntry(entry: unknown): boolean {
    const value = entry as { rev?: { at?: unknown; device?: unknown } };
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof value.rev?.at === 'number' &&
        typeof value.rev?.device === 'string'
    );
}

function cleanEntries<T>(entries: unknown): Record<string, T> {
    const result: Record<string, T> = {};
    if (!entries || typeof entries !== 'object') {
        return result;
    }
    for (const [key, entry] of Object.entries(entries)) {
        if (validEntry(entry)) {
            result[key] = entry as T;
        }
    }
    return result;
}

/** 远端文件只可能是同码成员写的；坏文件与本地平台曲引用都不该污染合并 */
function readRemoteState(text: string): SyncState | undefined {
    try {
        if (utf8ByteLength(text) > MAX_STATE_BYTES) {
            return undefined;
        }
        const parsed = JSON.parse(text) as SyncEnvelope;
        if (
            parsed?.format !== 'musicfree-sync' ||
            parsed.version !== 1 ||
            !parsed.state ||
            typeof parsed.state !== 'object'
        ) {
            return undefined;
        }
        const raw = parsed.state;
        const playlists: SyncState['playlists'] = {};
        for (const [id, playlist] of Object.entries(raw.playlists ?? {})) {
            if (!playlist || typeof playlist.fields !== 'object') {
                continue;
            }
            playlists[id] = {
                fields: playlist.fields,
                tracks: cleanEntries(playlist.tracks),
                ...(playlist.deleted && validEntry(playlist.deleted)
                    ? { deleted: playlist.deleted }
                    : {}),
            };
        }
        const state: SyncState = {
            playlists,
            starred: cleanEntries(raw.starred),
            plugins: {
                ...(raw.plugins?.order && validEntry(raw.plugins.order)
                    ? { order: raw.plugins.order }
                    : {}),
                installed: cleanEntries(raw.plugins?.installed),
                subscriptions: cleanEntries(raw.plugins?.subscriptions),
                alternatives: cleanEntries(raw.plugins?.alternatives),
            },
        };
        for (const playlist of Object.values(state.playlists)) {
            for (const [key, entry] of Object.entries(playlist.tracks)) {
                if (entry.value && isLocalPlatform(entry.value.platform)) {
                    delete playlist.tracks[key];
                }
            }
        }
        for (const [key, entry] of Object.entries(state.starred)) {
            if (entry.value && isLocalPlatform(entry.value.platform)) {
                delete state.starred[key];
            }
        }
        return state;
    } catch {
        return undefined;
    }
}

export class Sync implements ISync {
    private readonly deps: SyncDeps;

    constructor(deps: SyncDeps) {
        this.deps = deps;
    }

    async run(): Promise<SyncRunResult> {
        const space = this.deps.config.get('webdav.syncSpace');
        const url = this.deps.config.get('webdav.url');
        if (!space || !url) {
            return { ok: false, devices: 0, error: 'notConfigured' };
        }
        const username = this.deps.config.get('webdav.username') ?? '';
        const password = this.deps.config.get('webdav.password') ?? '';
        const installationId = getInstallationId();
        const dir = syncDir(space);
        const ownPath = syncFilePath(space, installationId);
        const mapping = readSyncMapping();
        const now = this.deps.now ?? (() => Date.now());
        const at = Math.max(now(), latestRevisionAt(mapping.lastState) + 1);
        const revision = { at, device: installationId };

        try {
            const store = createWebdavStore({ url, username, password });
            await store.ensureDir(dir);
            const names = await store.listFiles(dir);
            const states: SyncState[] = [];
            for (const name of names) {
                if (
                    !name.endsWith('.json') ||
                    name === `${installationId}.json`
                ) {
                    continue;
                }
                const text = await store.readFile(
                    `${dir}/${name}`,
                    MAX_STATE_BYTES,
                );
                const state = readRemoteState(text);
                if (state) {
                    states.push(state);
                }
            }

            const local = await buildLocalState(
                this.deps,
                mapping,
                mapping.lastState,
                revision,
            );
            const merged = mergeSyncStates([local, ...states]);
            await applyMergedState(this.deps, merged, mapping);
            const finalState = await buildLocalState(
                this.deps,
                mapping,
                merged,
                { at: at + 1, device: installationId },
            );
            const envelope: SyncEnvelope = {
                format: 'musicfree-sync',
                version: 1,
                createdAt: now(),
                origin: { installationId, appVersion, os },
                state: finalState,
            };
            const text = JSON.stringify(envelope);
            await store.writeFile(ownPath, text, utf8ByteLength(text));
            writeSyncMapping({ ...mapping, lastState: finalState });
            return { ok: true, devices: states.length + 1 };
        } catch (error) {
            return {
                ok: false,
                devices: 0,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }
}

export { createArtworkPort, newSyncSpace, normalizeSyncSpace };
export { AUTO_SYNC_INTERVAL_MS, runAutoSyncIfDue } from './autoSync';

export let sync: ISync;

export function provideSync(instance: ISync): void {
    sync = instance;
}
