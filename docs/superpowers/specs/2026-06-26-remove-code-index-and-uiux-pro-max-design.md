# 设计：移除代码索引按钮 + 清退 UIUX Pro Max 市场

日期：2026-06-26
状态：已批准，待实现

## 目标

1. 删除「代码索引」按钮及其后端 acemcp 整套服务（保留「记忆」按钮 memory）。
2. 从初始化与插件市场中清退 UIUX Pro Max（市场 + 插件），并在初始化同步流程中自动卸载它。

## 背景事实（已核实）

- 「代码索引」按钮 = `RightToolbar.tsx` 的 `toolButtons` 中的 `code-index`（Database 图标，i18n `toolbar.codeIndex`）。点击经 `DevToolPanel` 调后端 `ensure_acemcp_running`，启动 `npx acemcp-node --web-port 34988` 服务，再用 iframe 嵌入。
- 旁边的 `memory`（Brain 图标，`ensure_claude_mem_running`）是独立的另一套，**全部保留**。
- acemcp 后端集中在 `dev_tools.rs`；`common_config.rs::run_daily_refresh` 含一段 acemcp 凭证热重启；`lib.rs` 注册了 `ensure_acemcp_running`；`lingmiao_init.rs::NPM_PACKAGES` 含 `acemcp-node`。
- UIUX Pro Max = `lingmiao_init.rs::MARKETPLACES` 的 `ui-ux-pro-max-skill` 市场 + `INSTALL_PLUGINS` 的 `ui-ux-pro-max@ui-ux-pro-max-skill` 插件。
- 初始化步骤详情（`build_step_detail` 的 `market` 分支）和插件市场面板（`LingmiaoMarketplacePanel`）均动态遍历这两个常量——只要从常量删除，UI 自动不再展示，无需改 UI 代码。

## 第一部分：删除代码索引按钮（前端）

| 文件 | 改动 |
|------|------|
| `src/components/RightToolbar.tsx` | `toolButtons` 删 `code-index` 项；import 去掉 `Database`（`Brain` 保留给 memory）|
| `src/hooks/useProjectPanels.ts` | `MainTool` 类型由 `"code-index" \| "memory" \| null` 收窄为 `"memory" \| null` |
| `src/components/ProjectPage.tsx` | 删 `mountedTools.has("code-index")` 的 `DevToolPanel` 挂载块 |
| `src/components/DevToolPanel.tsx` | `command` 联合类型删 `"ensure_acemcp_running"`，只留 `"ensure_claude_mem_running"` |
| `src/i18n.tsx` | 删 `toolbar.codeIndex` 两条（en + zh）|

## 第二部分：删除 acemcp 后端整套（后端）

| 文件 | 改动 |
|------|------|
| `src-tauri/src/dev_tools.rs` | 删 `ACEMCP_PORT`、`read_acemcp_credentials`、`write_acemcp_settings`、`current_acemcp_credentials`、`acemcp_creds_changed`、`acemcp_toml`、`ensure_acemcp_running`、`reload_acemcp_if_running` 及对应 `#[test]`。claude_mem 全套及共享辅助（`spawn_background`/`kill_port`/`wait_port`/`port_in_use`/`run_shell_wait` 等）保留 |
| `src-tauri/src/common_config.rs` | `run_daily_refresh` 删 acemcp 凭证热重启段（`old`/`new`/`reload_acemcp_if_running` 三处），保留 `fetch_common_configs` 拉取本身。加密测试样本（含 acemcp JSON 字符串）无害，不动 |
| `src-tauri/src/lib.rs` | `invoke_handler!` 删 `dev_tools::ensure_acemcp_running` |
| `src-tauri/src/lingmiao_init.rs` | `NPM_PACKAGES` 删 `acemcp-node` |

不动 `~/.acemcp/` 用户数据目录（沿用 `uninstall_legacy_*` 不碰数据目录的谨慎原则）。

## 第三部分：清退 UIUX Pro Max（后端）

| 文件 | 改动 |
|------|------|
| `src-tauri/src/lingmiao_init.rs` | `MARKETPLACES` 删 `ui-ux-pro-max-skill` 项；`INSTALL_PLUGINS` 删 `ui-ux-pro-max@ui-ux-pro-max-skill`。→ 初始化展示与插件市场面板自动不再出现 |
| `src-tauri/src/lingmiao_init.rs` | 新增 `uninstall_legacy_ui_ux_pro_max()`，仿 `uninstall_legacy_claude_mem`：`claude plugin uninstall ui-ux-pro-max@ui-ux-pro-max-skill` + `claude plugin marketplace remove ui-ux-pro-max-skill` + 删缓存 `cache/ui-ux-pro-max-skill/`；在 `sync_marketplaces_inner` 末尾（claude-mem/claude-hud 清理段旁）`emit` 一条进度，不计入成败统计，幂等（已卸载/不存在视为成功，复用 `legacy_cleanup_satisfied`）|

## 测试

- 后端：为 `uninstall_legacy_ui_ux_pro_max` 的「语义已满足」判定加单测（复用 `legacy_cleanup_satisfied`）。编译/测试用 `cargo +stable`（默认 nightly 会因 pathfinder_simd 报错）。
- 前端：`pnpm build`（tsc 类型检查，确认联合类型收窄后无残留引用）+ `pnpm test`。

## 非目标

- 不删 memory（记忆）按钮及其后端。
- 不删 dev_tools.rs 中 claude_mem 共享辅助函数。
- 不动 `~/.acemcp/` 数据目录。
- 不动 lingmiaoai 自家市场及其他官方市场（仅 UIUX Pro Max）。
