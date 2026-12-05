/**
 * 合并结果 → 本地增量应用：只改与本地不同的部分，歌单 id 沿用本机，插件不卸载
 */
import { mediaKey } from '@/utils/media';

import { liveValues, starKey } from './state';

import type { SyncDeps, SyncMapping, SyncState } from './types';
import type { PlaylistItemBase } from '@/types';

function sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** 「我喜欢」是内建歌单，远端删除不该把它从本机抹掉 */
const FAVORITE_SYNC_ID = 'favorite';

export async function applyMergedState(
    deps: SyncDeps,
    merged: SyncState,
    mapping: SyncMapping,
): Promise<void> {
    const local = deps.playlist.getLocalPlaylists();

    for (const [syncId, playlist] of Object.entries(merged.playlists)) {
        let localId = mapping.bySync[syncId];
        if (playlist.deleted) {
            if (localId && syncId !== FAVORITE_SYNC_ID) {
                await deps.playlist.removeLocalPlaylists([localId]);
                delete mapping.byLocal[localId];
                delete mapping.bySync[syncId];
            }
            continue;
        }

        const title = playlist.fields.title?.value || '新歌单';
        const description = playlist.fields.description?.value;
        if (!localId || !local.some(item => item.id === localId)) {
            localId = await deps.playlist.createLocalPlaylist({
                title,
                ...(description !== undefined ? { description } : {}),
            });
            mapping.byLocal[localId] = syncId;
            mapping.bySync[syncId] = localId;
        }
        const detail = await deps.playlist.loadLocalPlaylist(localId);
        if (!detail) {
            continue;
        }

        const titleChanged =
            detail.kind !== 'favorite' && detail.title !== title;
        const descriptionChanged =
            description !== undefined
                ? detail.description !== description
                : detail.description !== undefined;
        if (titleChanged || descriptionChanged) {
            await deps.playlist.updateLocalPlaylist(localId, {
                ...(titleChanged ? { title } : {}),
                description: description ?? null,
            });
        }
        const sortMode = playlist.fields.sortMode?.value;
        if (sortMode !== undefined && detail.sortMode !== sortMode) {
            await deps.playlist.setLocalPlaylistMusicSortMode(
                localId,
                sortMode,
            );
        }

        const desired = liveValues(playlist.tracks);
        const currentKeys = new Set(detail.musicList.map(mediaKey));
        const desiredKeys = new Set(desired.map(mediaKey));
        if (
            currentKeys.size !== desiredKeys.size ||
            [...currentKeys].some(key => !desiredKeys.has(key))
        ) {
            await deps.playlist.setLocalPlaylistMusic(localId, desired);
        }

        const desiredArtwork = playlist.fields.artwork?.value;
        const currentArtwork =
            detail.hasCustomArtwork && detail.artwork
                ? await deps.artwork.read(detail.artwork)
                : undefined;
        if ((desiredArtwork ?? '') !== (currentArtwork ?? '')) {
            if (desiredArtwork) {
                const uri = await deps.artwork.write(localId, desiredArtwork);
                await deps.playlist.setLocalPlaylistArtwork(localId, uri);
            } else {
                await deps.playlist.setLocalPlaylistArtwork(localId, null);
            }
        }
    }

    const currentStarred = new Map(
        deps.playlist.getStarredPlaylists().map(item => [starKey(item), item]),
    );
    for (const [key, entry] of Object.entries(merged.starred)) {
        if (entry.value === null) {
            const current = currentStarred.get(key);
            if (current) {
                await deps.playlist.unstarPlaylist({
                    platform: current.platform,
                    id: current.id,
                });
            }
        } else if (!currentStarred.has(key)) {
            await deps.playlist.starPlaylist(entry.value as PlaylistItemBase);
        }
    }

    const all = deps.pluginManager.getAll();
    const platformOfUrl = new Map<string, string>();
    for (const plugin of all) {
        if (plugin.srcUrl) {
            platformOfUrl.set(plugin.srcUrl, plugin.platform);
        }
    }
    for (const [url, entry] of Object.entries(merged.plugins.installed)) {
        const item = entry.value;
        if (!item) {
            continue;
        }
        let platform = platformOfUrl.get(url);
        if (!platform) {
            await deps.pluginManager.restorePlugins({
                installed: [item],
                subscriptions: [],
                alternatives: [],
            });
            platform = deps.pluginManager
                .getAll()
                .find(plugin => plugin.srcUrl === url)?.platform;
            if (platform) {
                platformOfUrl.set(url, platform);
            }
        }
        if (
            platform &&
            deps.pluginManager.isEnabled(platform) !== item.enabled
        ) {
            deps.pluginManager.setEnabled(platform, item.enabled);
        }
    }

    const desiredSubscriptions = liveValues(merged.plugins.subscriptions).map(
        item => ({ name: item.name, url: item.url }),
    );
    if (
        !sameJson(deps.pluginManager.getSubscriptions(), desiredSubscriptions)
    ) {
        deps.pluginManager.setSubscriptions(desiredSubscriptions);
    }
    for (const item of liveValues(merged.plugins.alternatives)) {
        if (
            deps.pluginManager.getAlternative(item.platform) !==
            item.alternativePlatform
        ) {
            deps.pluginManager.setAlternative(
                item.platform,
                item.alternativePlatform,
            );
        }
    }

    const order = merged.plugins.order?.value;
    if (order) {
        const desired = order
            .map(url => platformOfUrl.get(url))
            .filter((value): value is string => value !== undefined);
        const currentOrder = deps.pluginManager.getOrder();
        const next = [
            ...desired,
            ...currentOrder.filter(platform => !desired.includes(platform)),
        ];
        if (!sameJson(currentOrder, next)) {
            deps.pluginManager.setOrder(next);
        }
    }
}
