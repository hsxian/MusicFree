import type { BackupEnvelope, BackupSectionName } from '@/core/backup';
import type { IConfig } from '@/core/config';
import type {
    ILocalPlaylistTransfer,
    IPlaylist,
    IStarredTransfer,
    PlaylistMusicSortMode,
    StarredPlaylist,
} from '@/core/playlist';
import type {
    IPluginManager,
    IPluginTransfer,
    InstalledPluginTransfer,
    PluginAlternativeTransfer,
    SubscribeSource,
} from '@/core/plugin';
import type { MusicItem } from '@/types';

/** 一次修改的时空坐标；同毫秒按设备号定序，保证各设备合并结果一致 */
export interface SyncRevision {
    at: number;
    device: string;
}

/** value 为 null 表示墓碑（该条目已删除） */
export interface SyncEntry<T> {
    value: T;
    rev: SyncRevision;
}

/** 歌单元数据逐字段带版本：两端同时改标题与描述时互不覆盖 */
export interface SyncPlaylistFields {
    title: SyncEntry<string>;
    description?: SyncEntry<string>;
    createdAt?: SyncEntry<number>;
    sortMode?: SyncEntry<PlaylistMusicSortMode>;
    artwork?: SyncEntry<string>;
}

/** tracks 的键为 mediaKey(platform,id) */
export interface SyncPlaylist {
    fields: SyncPlaylistFields;
    tracks: Record<string, SyncEntry<MusicItem | null>>;
    deleted?: SyncEntry<true>;
}

/** 同步状态：playlists 的键是稳定同步 id，不是本机歌单 id */
export interface SyncState {
    playlists: Record<string, SyncPlaylist>;
    /** 键为 `${platform}::${id}` */
    starred: Record<string, SyncEntry<StarredPlaylist | null>>;
    plugins: {
        /** srcUrl 的规范展示序；只调已装插件的顺序，不删本机独有插件 */
        order?: SyncEntry<string[]>;
        /** 键为 srcUrl；插件卸载只记墓碑，不卸载本机已装插件 */
        installed: Record<string, SyncEntry<InstalledPluginTransfer | null>>;
        /** 键为 url */
        subscriptions: Record<string, SyncEntry<SubscribeSource | null>>;
        /** 键为 platform */
        alternatives: Record<
            string,
            SyncEntry<PluginAlternativeTransfer | null>
        >;
    };
}

/** musicfree-sync v1 远端文件；与备份 v2 信封互不兼容 */
export interface SyncEnvelope {
    format: 'musicfree-sync';
    version: 1;
    createdAt: number;
    origin: { installationId: string; appVersion: string; os: string };
    state: SyncState;
}

/** 本机映射与上次写出的状态；存于独立 MMKV store，不碰歌单 wire */
export interface SyncMapping {
    byLocal: Record<string, string>;
    bySync: Record<string, string>;
    lastState?: SyncState;
}

export interface SyncArtworkPort {
    /** 托管封面 file:// URI → data URL；读不到返回 undefined */
    read(uri: string): Promise<string | undefined>;
    /** data URL 落成缓存文件，返回可交给 setLocalPlaylistArtwork 的 file:// URI */
    write(playlistId: string, dataUrl: string): Promise<string>;
}

export interface SyncDeps {
    config: IConfig;
    backup: {
        createBackup(
            selection?: readonly BackupSectionName[],
        ): Promise<BackupEnvelope>;
    };
    playlist: IPlaylist & ILocalPlaylistTransfer & IStarredTransfer;
    pluginManager: IPluginManager & IPluginTransfer;
    artwork: SyncArtworkPort;
    now?: () => number;
}

export interface SyncRunResult {
    ok: boolean;
    devices: number;
    error?: string;
}

export interface ISync {
    run(): Promise<SyncRunResult>;
}
