/**
 * 封面同步的 data URL 转换：只做格式转换，落盘仍交给 playlist 的托管封面机制
 */
import {
    CachesDirectoryPath,
    read,
    stat,
    writeFile,
} from '@dr.pogodin/react-native-fs';
import CryptoJS from 'crypto-js';

const MIME_EXTENSION: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
};

function toPath(uri: string): string {
    return uri.startsWith('file://') ? uri.slice('file://'.length) : uri;
}

function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    if (dot <= 0 || dot === name.length - 1) {
        return '';
    }
    const ext = name.slice(dot + 1).toLowerCase();
    return /^[a-z0-9]+$/.test(ext) ? ext : '';
}

export function createArtworkPort() {
    return {
        async read(uri: string): Promise<string | undefined> {
            const path = toPath(uri);
            const ext = extensionOf(path);
            if (
                !ext ||
                !MIME_EXTENSION[`image/${ext === 'jpg' ? 'jpeg' : ext}`]
            ) {
                return undefined;
            }
            try {
                const info = await stat(path);
                if (info.size <= 0) {
                    return undefined;
                }
                const base64 = await read(path, info.size, 0, 'base64');
                return `data:image/${
                    ext === 'jpg' ? 'jpeg' : ext
                };base64,${base64}`;
            } catch {
                return undefined;
            }
        },
        async write(_playlistId: string, dataUrl: string): Promise<string> {
            const match =
                /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
            const ext = match ? MIME_EXTENSION[match[1]!] : undefined;
            if (!match || !ext) {
                throw new Error('unsupported sync artwork');
            }
            const name = `sync-artwork-${CryptoJS.MD5(dataUrl)
                .toString()
                .slice(0, 16)}.${ext}`;
            const path = `${CachesDirectoryPath}/${name}`;
            await writeFile(path, match[2]!, 'base64');
            return `file://${path}`;
        },
    };
}
