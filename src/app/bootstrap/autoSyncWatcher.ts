/**
 * 前台定时 + 回前台触发自动同步；进程退出不运行
 */
import { AppState } from 'react-native';

import { config } from '@/core/config';
import { AUTO_SYNC_INTERVAL_MS, runAutoSyncIfDue, sync } from '@/core/sync';

let timer: ReturnType<typeof setInterval> | undefined;

function check(): void {
    runAutoSyncIfDue({ config, sync }).catch(() => undefined);
}

function start(): void {
    check();
    if (timer === undefined) {
        timer = setInterval(check, AUTO_SYNC_INTERVAL_MS);
    }
}

function stop(): void {
    if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
    }
}

export function activateAutoSync(): void {
    AppState.addEventListener('change', state => {
        if (state === 'active') {
            start();
        } else {
            stop();
        }
    });
    if (AppState.currentState === 'active') {
        start();
    }
}
