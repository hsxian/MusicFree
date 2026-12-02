import { useQuery } from '@tanstack/react-query';

import { player } from '@/core/player';

export const streamingCacheSizeQueryKey = [
    'settings',
    'streamingCacheSize',
] as const;

/** 设置页读取音乐缓存总占用（流式 + 整曲离线）；每次重新进入页面都刷新 */
export function useStreamingCacheSize() {
    return useQuery({
        queryKey: streamingCacheSizeQueryKey,
        queryFn: async () => {
            const [streaming, offline] = await Promise.all([
                player.getStreamingCacheSize(),
                player.getOfflineCacheSize(),
            ]);
            return streaming + offline;
        },
        staleTime: 0,
    });
}
