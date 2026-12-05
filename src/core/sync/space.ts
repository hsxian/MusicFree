import CryptoJS from 'crypto-js';
import { v4 as uuidv4 } from 'uuid';

/** 同步码只用来派生目录名；明文不进路径，长度上限防误贴整段文本 */
const MAX_SPACE_LENGTH = 128;

export function normalizeSyncSpace(value: string): string {
    const trimmed = value.trim();
    return trimmed.length <= MAX_SPACE_LENGTH ? trimmed : '';
}

/** 首次开启时生成的随机同步码：去掉连字符便于手工抄到另一台设备 */
export function newSyncSpace(): string {
    return uuidv4().replace(/-/g, '').slice(0, 12);
}

/** 远端同步目录；同码得到同目录，不同码互不可见（应用层隔离，不加密） */
export function syncDir(space: string): string {
    const hash = CryptoJS.SHA256(normalizeSyncSpace(space)).toString();
    return `/MusicFree/Sync/${hash.slice(0, 16)}`;
}

/** 每台设备只写自己的文件，避开多设备 PUT 同一文件的覆盖冲突 */
export function syncFilePath(space: string, installationId: string): string {
    return `${syncDir(space)}/${installationId}.json`;
}
