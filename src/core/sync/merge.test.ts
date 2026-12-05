import { emptySyncState, mergeSyncStates } from './merge';

import type { SyncEntry, SyncPlaylist, SyncState } from './types';

function entry<T>(value: T, at = 0, device = 'a'): SyncEntry<T> {
    return { value, rev: { at, device } };
}

function playlist(
    fields: Partial<SyncPlaylist['fields']> = {},
    tracks: SyncPlaylist['tracks'] = {},
): SyncPlaylist {
    return {
        fields: { title: entry('歌单'), ...fields },
        tracks,
    };
}

function music(id: string) {
    return {
        platform: 'netease',
        id,
        title: id,
        artist: '',
        album: '',
        artwork: '',
        duration: 0,
    };
}

describe('mergeSyncStates', () => {
    it('并集合并两设备各自新增的曲目', () => {
        const a = emptySyncState();
        const b = emptySyncState();
        a.playlists.p1 = playlist({}, { k1: entry(music('1'), 1) });
        b.playlists.p1 = playlist({}, { k2: entry(music('2'), 2) });

        const merged = mergeSyncStates([a, b]);
        expect(Object.keys(merged.playlists.p1!.tracks).sort()).toEqual([
            'k1',
            'k2',
        ]);
    });

    it('较新的删除墓碑压住旧曲目，旧设备数据不会复活', () => {
        const a = emptySyncState();
        const b = emptySyncState();
        a.playlists.p1 = playlist({}, { k1: entry(music('1'), 1) });
        b.playlists.p1 = {
            ...playlist(),
            tracks: { k1: entry(null, 9) },
        };

        const merged = mergeSyncStates([a, b]);
        expect(merged.playlists.p1!.tracks.k1!.value).toBeNull();
    });

    it('歌单元数据按字段取新，互不覆盖', () => {
        const a = emptySyncState();
        const b = emptySyncState();
        a.playlists.p1 = playlist({ title: entry('甲', 10) });
        b.playlists.p1 = playlist({
            title: entry('乙', 5),
            description: entry('描述', 20),
        });

        const merged = mergeSyncStates([a, b]);
        expect(merged.playlists.p1!.fields.title.value).toBe('甲');
        expect(merged.playlists.p1!.fields.description?.value).toBe('描述');
    });

    it('同时间按设备号定序，输入顺序不影响结果', () => {
        const a = emptySyncState();
        const b = emptySyncState();
        a.playlists.p1 = playlist({ title: entry('甲', 10, 'a') });
        b.playlists.p1 = playlist({ title: entry('乙', 10, 'b') });

        const forward = mergeSyncStates([a, b]);
        const backward = mergeSyncStates([b, a]);
        expect(forward.playlists.p1!.fields.title.value).toBe('乙');
        expect(backward).toEqual(forward);
    });

    it('删除之后又有改动则复活，墓碑不再生效', () => {
        const a = emptySyncState();
        const b = emptySyncState();
        a.playlists.p1 = { ...playlist(), deleted: entry(true, 5) };
        b.playlists.p1 = playlist({ title: entry('重建', 8) }, {});

        const merged = mergeSyncStates([a, b]);
        expect(merged.playlists.p1!.deleted).toBeUndefined();
        expect(merged.playlists.p1!.fields.title.value).toBe('重建');
    });

    it('收藏删除墓碑与插件配置各自独立合并', () => {
        const a: SyncState = emptySyncState();
        const b: SyncState = emptySyncState();
        a.starred['netease::1'] = entry({ platform: 'netease', id: '1' }, 3);
        b.starred['netease::1'] = entry(null, 7);
        a.plugins.subscriptions.u1 = entry({ name: '源', url: 'u1' }, 2);
        b.plugins.installed.s1 = entry({ srcUrl: 's1', enabled: true }, 4);

        const merged = mergeSyncStates([a, b]);
        expect(merged.starred['netease::1']!.value).toBeNull();
        expect(merged.plugins.subscriptions.u1!.value).toEqual({
            name: '源',
            url: 'u1',
        });
        expect(merged.plugins.installed.s1!.value?.enabled).toBe(true);
    });
});
