/**
 * WebDAV 自动备份调度：开关开启后，应用运行期间定期把全量数据静默备份到 WebDAV。
 *
 * 复刻 pluginManager.autoUpdate 的既有范式——固定间隔 + 记账 + 先记账再做 + 全程静默。
 * core 间不运行时互 import：config 与备份动作由调用方（app 层组合根）注入，本模块零运行时依赖；
 * 也不起定时器，节奏由 app 层（冷启 / 回前台）调 runAutoBackupIfDue 给。
 * 上次时间落在 config('webdav.autoBackupAt')：`webdav.*` 已被备份白名单整体排除，天然不进备份文件。
 * 局限（RN 无后台任务）：应用完全退出或长时间后台时不备份，回到前台才补一次。
 */
import type { IConfig } from '@/core/config';

/** 自动备份最小间隔：一天。与插件自动更新同档，后台上传不宜更密 */
const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 在途标记：冷启与回前台可能并发触发，只放行一份 */
let running = false;

/** 注入依赖：读配置的 config + 触发一次全量 WebDAV 备份的动作（避免 core 模块间运行时互 import） */
export interface AutoBackupDeps {
    config: IConfig;
    backup: () => Promise<unknown>;
}

/**
 * 到期则静默备份到 WebDAV；以下任一不满足即跳过：开关关 / 已有在途 / 未配地址 / 距上次未满间隔。
 * 先记账再做（失败也等下个周期，避免坏凭据下反复触发）。承诺永不抛，供 fire-and-forget。
 */
export async function runAutoBackupIfDue({
    config,
    backup,
}: AutoBackupDeps): Promise<void> {
    if (!config.get('webdav.autoBackup')) {
        return;
    }
    if (running) {
        return;
    }
    // 未配服务器地址时无处可传，静默跳过（凭据快照在备份动作内取，这里只看地址）
    if (!config.get('webdav.url')) {
        return;
    }
    const now = Date.now();
    const last = config.get('webdav.autoBackupAt') ?? 0;
    if (Math.abs(now - last) < AUTO_BACKUP_INTERVAL_MS) {
        return;
    }
    config.set('webdav.autoBackupAt', now);
    running = true;
    try {
        await backup();
    } catch {
        // 静默：后台自动备份失败不打扰用户，下个周期自然重试
    } finally {
        running = false;
    }
}
