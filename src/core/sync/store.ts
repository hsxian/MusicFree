import { getObject, getOrCreateMMKV, setObject } from '@/infra/storage';

import type { SyncMapping } from './types';

const STORE_ID = 'Sync.state';
const DATA_KEY = 'data';

function store() {
    return getOrCreateMMKV(STORE_ID);
}

/** 映射损坏就丢弃重建：它只影响同步身份，动不了歌单本身 */
export function readSyncMapping(): SyncMapping {
    const saved = getObject<SyncMapping>(store(), DATA_KEY);
    if (
        !saved ||
        typeof saved.byLocal !== 'object' ||
        typeof saved.bySync !== 'object'
    ) {
        return { byLocal: {}, bySync: {} };
    }
    return saved;
}

export function writeSyncMapping(mapping: SyncMapping): void {
    setObject(store(), DATA_KEY, mapping);
}
