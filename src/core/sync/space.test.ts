import {
    newSyncSpace,
    normalizeSyncSpace,
    syncDir,
    syncFilePath,
} from './space';

describe('sync space', () => {
    it('同码同目录，不同码不同目录', () => {
        expect(syncDir('family')).toBe(syncDir('family'));
        expect(syncDir('family')).not.toBe(syncDir('other'));
    });

    it('同步码明文不出现在远端路径里', () => {
        expect(syncDir('my-secret-code')).not.toContain('my-secret-code');
    });

    it('首尾空格不影响分组成员', () => {
        expect(syncDir(' family ')).toBe(syncDir('family'));
    });

    it('过长的码按未配置处理', () => {
        expect(normalizeSyncSpace('x'.repeat(129))).toBe('');
    });

    it('每台设备写自己的文件', () => {
        const dir = syncDir('family');
        expect(syncFilePath('family', 'dev-1')).toBe(`${dir}/dev-1.json`);
        expect(syncFilePath('family', 'dev-2')).toBe(`${dir}/dev-2.json`);
    });

    it('生成的同步码可直接抄写', () => {
        const code = newSyncSpace();
        expect(code).toMatch(/^[0-9a-f]{12}$/);
    });
});
