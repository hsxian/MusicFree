import { runAutoBackupIfDue } from './autoBackup';

import type { IConfig } from '@/core/config';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

/** 注入假依赖：config 用内存对象承载 get/set，默认开关开、已配地址、从未备份 */
function makeDeps(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = {
        'webdav.autoBackup': true,
        'webdav.url': 'https://dav.example.com/dav',
        'webdav.autoBackupAt': 0,
        ...initial,
    };
    const config = {
        get: jest.fn((key: string) => data[key]),
        set: jest.fn((key: string, value: unknown) => {
            data[key] = value;
        }),
    } as unknown as IConfig;
    const backup = jest.fn().mockResolvedValue({});
    return { config, backup, data };
}

describe('runAutoBackupIfDue', () => {
    beforeEach(() => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('开关关闭时直接返回，不备份', async () => {
        const { config, backup } = makeDeps({ 'webdav.autoBackup': false });
        await runAutoBackupIfDue({ config, backup });
        expect(backup).not.toHaveBeenCalled();
    });

    it('未配置服务器地址时跳过', async () => {
        const { config, backup } = makeDeps({ 'webdav.url': '' });
        await runAutoBackupIfDue({ config, backup });
        expect(backup).not.toHaveBeenCalled();
    });

    it('距上次未满一天时跳过', async () => {
        const { config, backup } = makeDeps({
            'webdav.autoBackupAt': NOW - DAY / 2,
        });
        await runAutoBackupIfDue({ config, backup });
        expect(backup).not.toHaveBeenCalled();
    });

    it('距上次满一天则备份并写回本次时间', async () => {
        const { config, backup, data } = makeDeps({
            'webdav.autoBackupAt': NOW - DAY - 1,
        });
        await runAutoBackupIfDue({ config, backup });
        expect(backup).toHaveBeenCalledTimes(1);
        expect(data['webdav.autoBackupAt']).toBe(NOW);
    });

    it('从未备份过(时间戳为 0)时立即备份', async () => {
        const { config, backup, data } = makeDeps();
        await runAutoBackupIfDue({ config, backup });
        expect(backup).toHaveBeenCalledTimes(1);
        expect(data['webdav.autoBackupAt']).toBe(NOW);
    });

    it('备份失败时静默不外抛，但仍先记账避免本周期重试', async () => {
        const { config, data } = makeDeps();
        const backup = jest.fn().mockRejectedValue(new Error('network down'));
        await expect(
            runAutoBackupIfDue({ config, backup }),
        ).resolves.toBeUndefined();
        expect(backup).toHaveBeenCalledTimes(1);
        expect(data['webdav.autoBackupAt']).toBe(NOW);
    });

    it('已有备份在途时并发调用被跳过', async () => {
        const { config } = makeDeps();
        let resolveBackup: () => void = () => {};
        const backup = jest.fn(
            () => new Promise<void>(resolve => (resolveBackup = resolve)),
        );
        const first = runAutoBackupIfDue({ config, backup });
        await runAutoBackupIfDue({ config, backup }); // 在途期间应直接跳过
        expect(backup).toHaveBeenCalledTimes(1);
        resolveBackup();
        await first;
    });
});
