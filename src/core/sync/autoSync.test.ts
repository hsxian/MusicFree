import { resetAutoSyncState, runAutoSyncIfDue } from './autoSync';

import type { ISync } from './types';
import type { IConfig } from '@/core/config';

jest.mock('@/infra/network', () => ({ getNetworkClass: jest.fn() }));

function setup(overrides: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = {
        'webdav.syncSpace': 'family',
        'webdav.url': 'https://dav.example.com',
        'webdav.autoSyncAt': 0,
        ...overrides,
    };
    const config = {
        get: (key: string) => values[key],
        set: jest.fn((key: string, value: unknown) => {
            values[key] = value;
        }),
    } as unknown as IConfig;
    const run = jest.fn(async () => ({ ok: true, devices: 2 }));
    const sync = { run } as unknown as ISync;
    return {
        config,
        sync,
        run,
        values,
        deps: () => ({
            config,
            sync,
            now: () => 100 * 60 * 1000,
            getNetworkClass: async () => 'nonCellular' as const,
        }),
    };
}

describe('runAutoSyncIfDue', () => {
    beforeEach(() => resetAutoSyncState());

    it('未填同步码时不跑', async () => {
        const ctx = setup({ 'webdav.syncSpace': '' });
        await runAutoSyncIfDue(ctx.deps());
        expect(ctx.run).not.toHaveBeenCalled();
    });

    it('未到间隔不跑', async () => {
        const ctx = setup({ 'webdav.autoSyncAt': 99 * 60 * 1000 });
        await runAutoSyncIfDue(ctx.deps());
        expect(ctx.run).not.toHaveBeenCalled();
    });

    it('蜂窝网络不跑', async () => {
        const ctx = setup();
        await runAutoSyncIfDue({
            ...ctx.deps(),
            getNetworkClass: async () => 'cellular',
        });
        expect(ctx.run).not.toHaveBeenCalled();
    });

    it('在途时不重复跑', async () => {
        const ctx = setup();
        let release: (() => void) | undefined;
        const pending = new Promise<void>(resolve => {
            release = resolve;
        });
        ctx.run.mockImplementationOnce(async () => {
            await pending;
            return { ok: true, devices: 1 };
        });
        const first = runAutoSyncIfDue(ctx.deps());
        await runAutoSyncIfDue(ctx.deps());
        release?.();
        await first;
        expect(ctx.run).toHaveBeenCalledTimes(1);
    });

    it('成功后记录时间，失败静默', async () => {
        const ctx = setup();
        await runAutoSyncIfDue(ctx.deps());
        expect(ctx.config.set).toHaveBeenCalledWith(
            'webdav.autoSyncAt',
            100 * 60 * 1000,
        );

        resetAutoSyncState();
        ctx.values['webdav.autoSyncAt'] = 0;
        ctx.run.mockRejectedValueOnce(new Error('offline'));
        await expect(runAutoSyncIfDue(ctx.deps())).resolves.toBeUndefined();
    });
});
