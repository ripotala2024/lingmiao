/**
 * 功能开关：集中管理「暂时下线、代码保留」的特性。
 *
 * happy agent 自 2026-10-22 起暂时下线。入口门控全部读 `HAPPY_ENABLED`：
 * 新任务 agent 选择器（`new-task/AgentPermSelector.tsx`）、应用设置 Happy
 * 面板导航（`AppSettingsDialog.tsx`）、右栏 Happy 会话面板
 * （`RightToolbar.tsx` + `ProjectPage.tsx`）。
 *
 * 恢复清单：本文件 `HAPPY_ENABLED` 改为 `true`，并由 Harness/运行时重新提供 Happy
 * 安装能力。后端 happy 命令、`pty.rs` / `session.rs` 的 happy 分支以及存量任务
 * 兼容字段暂时保留，避免历史任务数据无法恢复；当前 APP 不提供 Happy 设置、登录、
 * 会话网页或新建任务入口。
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

