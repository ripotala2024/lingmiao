/**
 * 功能开关：集中管理「暂时下线、代码保留」的特性。
 *
 * happy agent 自 2026-10-22 起暂时下线。入口门控全部读 `HAPPY_ENABLED`：
 * 新任务 agent 选择器（`new-task/AgentPermSelector.tsx`）、应用设置 Happy
 * 面板导航（`AppSettingsDialog.tsx`）、右栏 Happy 会话面板
 * （`RightToolbar.tsx` + `ProjectPage.tsx`）。
 *
 * 恢复清单（只有两处，已实测两态测试全绿，无需改动任何测试）：
 * 1. 本文件 `HAPPY_ENABLED` 改为 `true`
 * 2. `src-tauri/src/lingmiao_init.rs::NPM_PACKAGES` 放回被注释的 `"happy"`
 *
 * 后端 happy 命令、`pty.rs` / `session.rs` 的 happy 分支、happy 专属组件与
 * 测试均保留不动——开关关闭时前端无调用方，这些路径自然不可达；存量 happy
 * 任务的 resume / 浏览器打开照旧可用。
 */
export const HAPPY_ENABLED: boolean = false;

/**
 * CloudCLI 设置面板入口。当前**启用**——批次 1 就要能用，不是下线态。
 *
 * 开关存在的理由与 happy 不同：它不是为了下线，而是为了在后续批次（Node 环境、
 * 安装管理、webview 入口、远程列表）出问题时能一键摘掉整个面板入口，而不必回滚
 * 已合入的代码。门控点只有 `AppSettingsDialog.tsx::visibleNavItems`。
 */
export const CLOUDCLI_ENABLED: boolean = true;

/**
 * Legacy APP maintenance surfaces are retired from the desktop navigation.
 * Harness Doctor owns hooks, skills, plugin synchronization and environment initialization.
 */
export const LEGACY_APP_MAINTENANCE_ENABLED: boolean = false;
