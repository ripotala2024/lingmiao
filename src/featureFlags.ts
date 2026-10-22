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
