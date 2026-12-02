/**
 * 老曲目 _src 救回：插件取源失败时，用插件自己的详情/搜索重建曲目再取链。
 * _src 的值由插件 search 产出（qq 的 mid/mediaMid、酷我的 rid…），外部猜不出来。
 */
import { withTimeout } from '@/infra/timer';

import type { Plugin } from '@/core/plugin';
import type { MusicItem } from '@/types';

const SEARCH_TIMEOUT_MS = 8000;

export type ItemWithSrc = MusicItem & {
    _src?: Record<string, unknown>;
};

function srcOf(item: unknown): Record<string, unknown> | undefined {
    const src = (item as ItemWithSrc | null)?._src;
    return src && typeof src === 'object' && Object.keys(src).length > 0
        ? src
        : undefined;
}

/** 去平台前缀后比较 id（qq_123 → 123） */
function bareId(id: unknown, channel: string): string {
    const value = String(id ?? '');
    return channel && value.startsWith(`${channel}_`)
        ? value.slice(channel.length + 1)
        : value;
}

function norm(value: unknown): string {
    return String(value ?? '')
        .toLowerCase()
        .replace(/[^0-9a-z\u4e00-\u9fa5]/g, '');
}

/** 同名不同版本要时长接近才认（≤3s） */
function nearDuration(a: MusicItem, b: MusicItem): boolean {
    return !a.duration || !b.duration || Math.abs(a.duration - b.duration) <= 3;
}

/** plugin 详情/搜索的补丁覆盖到原曲目：只补私有取源字段，不改标题歌手身份 */
function mergeRecovered(item: MusicItem, recovered: ItemWithSrc): ItemWithSrc {
    const src = srcOf(recovered);
    return { ...item, ...(src ? { _src: src } : {}) };
}

/** 详情优先（与歌名歌手无关），失败再搜索认同一首 */
export async function recoverItemSrc(
    plugin: Plugin,
    item: MusicItem,
    deadline: number,
): Promise<ItemWithSrc | null> {
    if (plugin.supportedMethods.has('getMusicInfo')) {
        try {
            const info = (await plugin.methods.getMusicInfo(
                item,
            )) as ItemWithSrc | null;
            if (srcOf(info)) {
                return mergeRecovered(item, info!);
            }
        } catch {
            // 详情不可用，退搜索
        }
    }
    if (!plugin.supportedMethods.has('search')) {
        return null;
    }
    const keyword = [item.title, item.artist].filter(Boolean).join(' ');
    const remaining = deadline - Date.now();
    if (!keyword || !item.id || remaining <= 0) {
        return null;
    }
    try {
        const result = await withTimeout(
            plugin.methods.search(keyword, 1, 'music'),
            Math.min(SEARCH_TIMEOUT_MS, remaining),
        );
        const channel = plugin.platform;
        const list = result?.data ?? [];
        const hit =
            list.find(
                candidate =>
                    bareId(candidate.id, channel) === bareId(item.id, channel),
            ) ??
            list.find(
                candidate =>
                    candidate.title === item.title &&
                    candidate.artist === item.artist,
            ) ??
            list.find(
                candidate =>
                    norm(candidate.title) === norm(item.title) &&
                    nearDuration(candidate, item),
            );
        return hit && srcOf(hit) ? mergeRecovered(item, hit) : null;
    } catch {
        return null;
    }
}
