/**
 * 自动同步调度：只负责开关、节流、在途与静默失败，不做具体同步
 */
import { getNetworkClass, type NetworkClass } from '@/infra/network';

import type { ISync } from './types';
import type { IConfig } from '@/core/config';

export const AUTO_SYNC_INTERVAL_MS = 30 * 60 * 1000;

export interface AutoSyncDeps {
    config: IConfig;
    sync: ISync;
    now?: () => number;
    getNetworkClass?: () => Promise<NetworkClass>;
}

let inFlight = false;

/** 仅用于测试重置在途标记；正常运行由 finally 收口 */
export function resetAutoSyncState(): void {
    inFlight = false;
}

/** 全部条件满足才跑；失败静默，下次到点再来 */
export async function runAutoSyncIfDue(deps: AutoSyncDeps): Promise<void> {
    if (inFlight) {
        return;
    }
    if (
        !deps.config.get('webdav.syncSpace') ||
        !deps.config.get('webdav.url')
    ) {
        return;
    }
    const now = deps.now?.() ?? Date.now();
    const lastAt = deps.config.get('webdav.autoSyncAt') ?? 0;
    if (now - lastAt < AUTO_SYNC_INTERVAL_MS) {
        return;
    }
    const getKind = deps.getNetworkClass ?? getNetworkClass;
    const networkClass = await getKind();
    if (networkClass !== 'nonCellular') {
        return;
    }
    // 网络判定是异步的：等它的空档里另一个调用可能已经开跑
    if (inFlight) {
        return;
    }

    inFlight = true;
    try {
        const result = await deps.sync.run();
        if (result.ok) {
            deps.config.set('webdav.autoSyncAt', now);
        }
    } catch {
        // 后台同步不打扰用户；下一次到点会重试
    } finally {
        inFlight = false;
    }
}
