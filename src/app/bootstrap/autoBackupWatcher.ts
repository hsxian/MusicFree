/**
 * 自动备份调度接线：冷启先查一次，之后每次回前台再查。
 * 间隔节流在 core 内部，频繁回前台只是空转。core 不自起定时器，节奏全由 app 生命周期给。
 */
import { AppState } from 'react-native';

import { backup, runAutoBackupIfDue } from '@/core/backup';
import { config } from '@/core/config';

/** 激活自动备份检查；监听随 app 进程常驻（与播放器等生命周期监听同侧） */
export function activateAutoBackup(): void {
    const check = () =>
        runAutoBackupIfDue({
            config,
            backup: () => backup.exportBackupToWebdav(),
        });
    void check();
    AppState.addEventListener('change', state => {
        if (state === 'active') {
            void check();
        }
    });
}
