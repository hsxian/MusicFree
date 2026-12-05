import type {
    SyncEntry,
    SyncPlaylist,
    SyncPlaylistFields,
    SyncRevision,
    SyncState,
} from './types';

/** 正数 a 更新；同毫秒按设备号定序，保证各设备算出同一个赢家 */
function compareRevs(a: SyncRevision, b: SyncRevision): number {
    return a.at !== b.at ? a.at - b.at : a.device.localeCompare(b.device);
}

export function isNewer(a: SyncRevision, b: SyncRevision): boolean {
    return compareRevs(a, b) > 0;
}

/** 多条记录取最新；null 也是有效值（墓碑），不能当不存在丢掉 */
function pickLatest<T>(
    entries: readonly (SyncEntry<T> | undefined)[],
): SyncEntry<T> | undefined {
    let winner: SyncEntry<T> | undefined;
    for (const entry of entries) {
        if (entry && (!winner || isNewer(entry.rev, winner.rev))) {
            winner = entry;
        }
    }
    return winner;
}

/** 通用 LWW 字典合并：键取并集，值取最新（含墓碑） */
function mergeRecord<T>(
    records: readonly (Record<string, SyncEntry<T>> | undefined)[],
): Record<string, SyncEntry<T>> {
    const result: Record<string, SyncEntry<T>> = {};
    const keys = new Set<string>();
    for (const record of records) {
        if (record) {
            for (const key of Object.keys(record)) {
                keys.add(key);
            }
        }
    }
    for (const key of keys) {
        const winner = pickLatest(records.map(record => record?.[key]));
        if (winner) {
            result[key] = winner;
        }
    }
    return result;
}

export function emptySyncState(): SyncState {
    return {
        playlists: {},
        starred: {},
        plugins: { installed: {}, subscriptions: {}, alternatives: {} },
    };
}

const FIELD_KEYS = [
    'title',
    'description',
    'createdAt',
    'sortMode',
    'artwork',
] as const;

/** 字段级 LWW；删除墓碑比它新的改动一律不采纳 */
function mergeFields(
    items: readonly SyncPlaylist[],
    deleted: SyncEntry<true> | undefined,
): SyncPlaylistFields {
    const result: Record<string, SyncEntry<unknown>> = {};
    for (const key of FIELD_KEYS) {
        const winner = pickLatest(
            items.map(
                item => item.fields[key] as SyncEntry<unknown> | undefined,
            ),
        );
        if (winner && (!deleted || isNewer(winner.rev, deleted.rev))) {
            result[key] = winner;
        }
    }
    return result as unknown as SyncPlaylistFields;
}

/**
 * 歌单先判删除再合字段：墓碑比所有字段都新才真正删除，
 * 否则视为删除后又改过（复活），字段与曲目照常合并
 */
function mergePlaylist(items: readonly SyncPlaylist[]): SyncPlaylist {
    const deleted = pickLatest(items.map(item => item.deleted));
    const fields = mergeFields(items, deleted);
    const revived = Object.values(fields).some(
        entry => deleted && isNewer(entry.rev, deleted.rev),
    );
    if (deleted && !revived) {
        return { fields: {} as SyncPlaylistFields, tracks: {}, deleted };
    }
    return { fields, tracks: mergeRecord(items.map(item => item.tracks)) };
}

/** 纯函数：任意设备文件顺序都得同一个结果 */
export function mergeSyncStates(states: readonly SyncState[]): SyncState {
    const ids = new Set<string>();
    for (const state of states) {
        for (const id of Object.keys(state.playlists)) {
            ids.add(id);
        }
    }
    const playlists: Record<string, SyncPlaylist> = {};
    for (const id of ids) {
        const items = states
            .map(state => state.playlists[id])
            .filter((item): item is SyncPlaylist => item !== undefined);
        playlists[id] = mergePlaylist(items);
    }
    return {
        playlists,
        starred: mergeRecord(states.map(state => state.starred)),
        plugins: {
            order: pickLatest(states.map(state => state.plugins.order)),
            installed: mergeRecord(
                states.map(state => state.plugins.installed),
            ),
            subscriptions: mergeRecord(
                states.map(state => state.plugins.subscriptions),
            ),
            alternatives: mergeRecord(
                states.map(state => state.plugins.alternatives),
            ),
        },
    };
}
