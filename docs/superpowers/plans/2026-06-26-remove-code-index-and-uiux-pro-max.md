# 移除代码索引按钮 + 清退 UIUX Pro Max 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除「代码索引」按钮及其 acemcp 后端整套（含 acemcp-node npm 包），保留「记忆」按钮；从初始化与插件市场清退 UIUX Pro Max 并在同步流程中自动卸载。

**Architecture:** 前端按 RightToolbar → useProjectPanels → ProjectPage → DevToolPanel 链条收窄 `code-index`；后端从 dev_tools.rs 摘除 acemcp 函数族、common_config.rs 去掉凭证热重启、lib.rs 取消命令注册、lingmiao_init.rs 删常量项并新增清退函数。先删后端常量/命令、再同步前端引用，避免编译断裂。

**Tech Stack:** React 19 + TypeScript + Vite（前端）· Tauri 2 + Rust（后端）· cargo +stable · pnpm

## Global Constraints

- Rust 编译/测试必须用 `cargo +stable`（默认 nightly 会因 pathfinder_simd 报错）。
- 保留 `memory`（记忆）按钮及其 `ensure_claude_mem_running` 后端与 claude_mem 共享辅助函数。
- 不动 `~/.acemcp/` 用户数据目录；不动 lingmiaoai 自家市场及其他官方市场。
- 仅清退 UIUX Pro Max（市场 `ui-ux-pro-max-skill` + 插件 `ui-ux-pro-max@ui-ux-pro-max-skill`）。
- 前端不引入新库；样式沿用 `src/styles/`。

## 文件结构

本计划修改 7 个文件，无新建源文件：
- 前端 5 文件：`RightToolbar.tsx`、`useProjectPanels.ts`、`ProjectPage.tsx`、`DevToolPanel.tsx`、`i18n.tsx`
- 后端 3 文件：`dev_tools.rs`、`common_config.rs`、`lib.rs`、`lingmiao_init.rs`（注：lingmiao_init.rs 承担第二部分 npm 包删除 + 第三部分清退，故后端实为 4 文件）

任务顺序：先后端删除（Task 1-4）使代码不再引用 acemcp，再前端收窄（Task 5），最后第三部分清退 UIUX Pro Max（Task 6）。每个 Task 结束可独立编译/测试。

---

### Task 1: 后端 — 删除 dev_tools.rs 的 acemcp 函数族

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`

**Interfaces:**
- Consumes: 无
- Produces: 删除 `current_acemcp_credentials`、`reload_acemcp_if_running`（供 Task 2 同步移除调用方）；保留 `ensure_claude_mem_running`、`spawn_background`、`kill_port`、`wait_port`、`port_in_use`、`run_shell_wait` 等。

- [ ] **Step 1: 删除常量 ACEMCP_PORT**

删除 `src-tauri/src/dev_tools.rs:4`：

```rust
const ACEMCP_PORT: u16 = 34988;
```

- [ ] **Step 2: 删除 acemcp 凭证读写与判定函数**

删除以下完整函数（含其上方文档注释）：`read_acemcp_credentials`（46-65 行附近）、`write_acemcp_settings`（67-73）、`current_acemcp_credentials`（含 `pub(crate)` 与注释，75-79）、`acemcp_creds_changed`（81-84）、`acemcp_toml`（86-110，整段含 TEXT_EXTENSIONS/EXCLUDE_PATTERNS 常量与 format!）。

注意：`acemcp_toml` 下方紧跟的 `use std::process::{Command, Stdio};`（112 行）必须**保留**（claude_mem 的 `spawn_background`/`kill_port` 依赖它）。

- [ ] **Step 3: 删除 ensure_acemcp_running 命令**

删除整个 `#[tauri::command] pub async fn ensure_acemcp_running()`（173-202 行附近，含 `#[tauri::command]` 属性行）。

- [ ] **Step 4: 删除 reload_acemcp_if_running 函数**

删除整个 `pub(crate) fn reload_acemcp_if_running(...)`（含 204-207 行的文档注释到函数结束 225 行附近）。

- [ ] **Step 5: 删除 acemcp 单元测试**

删除测试块中的 `test_acemcp_creds_changed`（含 `#[test]` 属性，347-356 行附近）：

```rust
    #[test]
    fn test_acemcp_creds_changed() {
        let a = ("https://a".to_string(), "tok1".to_string());
        let b = ("https://a".to_string(), "tok2".to_string());
        let c = ("https://a".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &b)); // token 变
        assert!(!acemcp_creds_changed(&a, &c)); // 完全相同
        let d = ("https://x".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &d)); // baseUrl 变
    }
```

保留 `test_kill_port_cmd`、`test_port_fallback_default`、`test_port_from_settings_json`、`test_locate_worker_cli_*` 等。

- [ ] **Step 6: 编译验证（预期此时 common_config.rs/lib.rs 仍引用 acemcp 会报错，仅看 dev_tools 自身无语法错误）**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | head -30`
Expected: 报错集中在 `common_config.rs`（`current_acemcp_credentials`/`reload_acemcp_if_running` 未找到）和 `lib.rs`（`ensure_acemcp_running` 未找到）；dev_tools.rs 自身无 "cannot find" 报错。这是预期的中间态，由 Task 2-3 修复。

---

### Task 2: 后端 — common_config.rs 去掉 acemcp 凭证热重启

**Files:**
- Modify: `src-tauri/src/common_config.rs:262-276`

**Interfaces:**
- Consumes: 无（移除对 dev_tools acemcp 函数的调用）
- Produces: `run_daily_refresh` 保留拉取 `fetch_common_configs` 行为，不再做 acemcp 热重启。

- [ ] **Step 1: 删除热重启段**

将 `run_daily_refresh` 中以下片段（262-276 行）：

```rust
    // 刷新前基线
    let old = crate::dev_tools::current_acemcp_credentials();

    if let Err(e) = fetch_common_configs(serial).await {
        eprintln!("[daily-refresh] 拉取 common_configs 失败: {e}");
        return; // 保留旧配置
    }

    // 刷新后新凭证
    let new = crate::dev_tools::current_acemcp_credentials();
    match crate::dev_tools::reload_acemcp_if_running(&old, &new.0, &new.1) {
        Ok(true) => eprintln!("[daily-refresh] acemcp 凭证已更新并重启"),
        Ok(false) => {}
        Err(e) => eprintln!("[daily-refresh] acemcp 重启失败: {e}"),
    }
```

替换为（仅保留拉取本身）：

```rust
    if let Err(e) = fetch_common_configs(serial).await {
        eprintln!("[daily-refresh] 拉取 common_configs 失败: {e}");
        return; // 保留旧配置
    }
```

- [ ] **Step 2: 更新 run_daily_refresh 上方文档注释**

将 241-242 行注释：

```rust
/// 每日首次启动时调用：当日未刷新则拉取 common_configs，
/// 若 acemcp 凭证变化且进程在跑则热重启。全程失败仅记日志，不向上抛断启动。
```

改为：

```rust
/// 每日首次启动时调用：当日未刷新则拉取 common_configs。
/// 全程失败仅记日志，不向上抛断启动。
```

注意：测试块中 `test_encrypt_round_trip_random_iv` 的 acemcp JSON 字符串是加密样本，**保留不动**。

---

### Task 3: 后端 — lib.rs 取消 ensure_acemcp_running 注册

**Files:**
- Modify: `src-tauri/src/lib.rs:295`

**Interfaces:**
- Consumes: 无
- Produces: `invoke_handler!` 不再含 `ensure_acemcp_running`；`ensure_claude_mem_running` 保留。

- [ ] **Step 1: 删除注册行**

删除 `src-tauri/src/lib.rs:295`：

```rust
            dev_tools::ensure_acemcp_running,
```

保留下一行 `dev_tools::ensure_claude_mem_running,`。

- [ ] **Step 2: 后端整体编译验证**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -20`
Expected: 编译成功，无 "cannot find function/value `acemcp`" 类错误。可能出现 acemcp 相关辅助函数 `dead_code` 警告——若有，说明仍有遗漏未删，回到 Task 1 清理。

- [ ] **Step 3: 后端测试验证**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -20`
Expected: 全部通过；不再出现 `test_acemcp_creds_changed`。

- [ ] **Step 4: 提交后端 acemcp 删除（第一部分后端）**

```bash
git add src-tauri/src/dev_tools.rs src-tauri/src/common_config.rs src-tauri/src/lib.rs
git commit -m "refactor(backend): 移除代码索引 acemcp 服务整套"
```

---

### Task 4: 后端 — lingmiao_init.rs 删除 acemcp-node npm 包

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:45-50`

**Interfaces:**
- Consumes: 无
- Produces: `NPM_PACKAGES` 不再含 `acemcp-node`。

- [ ] **Step 1: 从 NPM_PACKAGES 删除 acemcp-node**

将 `src-tauri/src/lingmiao_init.rs` 的 `NPM_PACKAGES`：

```rust
pub const NPM_PACKAGES: &[&str] = &[
    // 注：@anthropic-ai/claude-code 不再走 npm，改由 lingmiao_init_claude 走官方原生安装脚本
    "@openai/codex",
    "happy",
    "acemcp-node",
];
```

改为：

```rust
pub const NPM_PACKAGES: &[&str] = &[
    // 注：@anthropic-ai/claude-code 不再走 npm，改由 lingmiao_init_claude 走官方原生安装脚本
    "@openai/codex",
    "happy",
];
```

- [ ] **Step 2: 编译验证**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -10`
Expected: 编译成功（NPM_PACKAGES 仅被 `resolve_npm_cmd`/`build_step_detail` 遍历，元素减少不影响类型）。

---

### Task 5: 前端 — 删除代码索引按钮及挂载链

**Files:**
- Modify: `src/components/RightToolbar.tsx`
- Modify: `src/hooks/useProjectPanels.ts:5`
- Modify: `src/components/ProjectPage.tsx:545-553`
- Modify: `src/components/DevToolPanel.tsx:12`
- Modify: `src/i18n.tsx:543,1091`

**Interfaces:**
- Consumes: 后端已无 `ensure_acemcp_running`（Task 3）
- Produces: `MainTool` 收窄为 `"memory" | null`；`DevToolPanel.command` 收窄为 `"ensure_claude_mem_running"`。

- [ ] **Step 1: RightToolbar.tsx 删 code-index 工具项**

将 `toolButtons` 数组：

```tsx
  ] = [
    { key: "code-index", icon: <Database size={17} />, title: t("toolbar.codeIndex") },
    { key: "memory", icon: <Brain size={17} />, title: t("toolbar.memory") },
  ];
```

改为：

```tsx
  ] = [
    { key: "memory", icon: <Brain size={17} />, title: t("toolbar.memory") },
  ];
```

- [ ] **Step 2: RightToolbar.tsx import 去掉 Database**

将第 3 行：

```tsx
import { Folder, Search, GitBranch, History, Settings, Terminal, Database, Brain, Smartphone } from "lucide-react";
```

改为（移除 `Database`，保留 `Brain`）：

```tsx
import { Folder, Search, GitBranch, History, Settings, Terminal, Brain, Smartphone } from "lucide-react";
```

- [ ] **Step 3: useProjectPanels.ts 收窄 MainTool 类型**

将第 5 行：

```ts
type MainTool = "code-index" | "memory" | null;
```

改为：

```ts
type MainTool = "memory" | null;
```

- [ ] **Step 4: ProjectPage.tsx 删 code-index 面板挂载块**

删除 545-553 行整块：

```tsx
              {mountedTools.has("code-index") && (
                <ErrorBoundary label="代码索引">
                  <DevToolPanel
                    command="ensure_acemcp_running"
                    title={t("toolbar.codeIndex")}
                    visible={mainTool === "code-index"}
                  />
                </ErrorBoundary>
              )}
```

保留紧随其后的 `mountedTools.has("memory")` 块不变。

- [ ] **Step 5: DevToolPanel.tsx 收窄 command 联合类型**

将第 12 行：

```tsx
  command: "ensure_acemcp_running" | "ensure_claude_mem_running";
```

改为：

```tsx
  command: "ensure_claude_mem_running";
```

- [ ] **Step 6: i18n.tsx 删 toolbar.codeIndex 两条**

删除第 543 行（en）：

```tsx
    "toolbar.codeIndex": "Code Index",
```

删除第 1091 行（zh）：

```tsx
    "toolbar.codeIndex": "代码索引",
```

- [ ] **Step 7: 前端类型检查 + 测试**

Run: `pnpm build`
Expected: tsc 通过，无残留 `code-index`/`ensure_acemcp_running`/`toolbar.codeIndex` 引用报错。

Run: `pnpm test`
Expected: 全部通过（含 `marketplace-panel.test.tsx` 等）。

- [ ] **Step 8: 提交前端删除（第一部分前端）**

```bash
git add src/components/RightToolbar.tsx src/hooks/useProjectPanels.ts src/components/ProjectPage.tsx src/components/DevToolPanel.tsx src/i18n.tsx
git commit -m "refactor(frontend): 移除代码索引按钮及挂载链"
```

---

### Task 6: 后端 — 清退 UIUX Pro Max（常量删除 + 自动卸载）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（MARKETPLACES、INSTALL_PLUGINS、sync_marketplaces_inner、tests）

**Interfaces:**
- Consumes: 现有 `run_shell(&str) -> CmdResult`、`legacy_cleanup_satisfied(&str) -> bool`、`plugin_cache_root() -> Option<PathBuf>`、`emit(...)`
- Produces: 新增 `fn uninstall_legacy_ui_ux_pro_max() -> (bool, String)`。

- [ ] **Step 1: 从 MARKETPLACES 删除 ui-ux-pro-max-skill**

删除 `MARKETPLACES` 中以下项（23-26 行）：

```rust
    (
        "ui-ux-pro-max-skill",
        "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git",
    ),
```

- [ ] **Step 2: 从 INSTALL_PLUGINS 删除 ui-ux-pro-max**

删除 `INSTALL_PLUGINS` 中第 39 行：

```rust
    "ui-ux-pro-max@ui-ux-pro-max-skill",
```

- [ ] **Step 3: 新增 uninstall_legacy_ui_ux_pro_max 函数**

在 `uninstall_legacy_claude_hud` 函数之后（约 549 行后）新增（仿其结构）：

```rust
/// 清退 UIUX Pro Max：uninstall 插件 + remove 市场 + 删插件缓存。返回 (ok, detail)。
fn uninstall_legacy_ui_ux_pro_max() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    let un = run_shell("claude plugin uninstall ui-ux-pro-max@ui-ux-pro-max-skill");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    let rm = run_shell("claude plugin marketplace remove ui-ux-pro-max-skill");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    if let Some(root) = plugin_cache_root() {
        let dir = root.join("ui-ux-pro-max-skill");
        if dir.exists() {
            match std::fs::remove_dir_all(&dir) {
                Ok(_) => notes.push("插件缓存已清除".into()),
                Err(e) => {
                    ok = false;
                    notes.push(format!("清缓存失败：{e}"));
                }
            }
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}
```

> 说明：缓存按 `cache/<market>/<plugin>` 组织（参考 claude-mem 用 `thedotmack/claude-mem`）。此处删整个市场目录 `ui-ux-pro-max-skill/`，因市场已移除、其下插件缓存应一并清理。实现时若发现实际缓存路径不同，以 `~/.claude/plugins/cache` 下实际目录名为准修正 join。

- [ ] **Step 4: 在 sync_marketplaces_inner 接入清退**

在 `sync_marketplaces_inner` 末尾、claude-hud 清理段之后、`emit(..., "完成", ...)` 之前，新增一段（仿 claude-mem/claude-hud 写法，不计入成败统计）：

```rust
    // 清退 UIUX Pro Max（已并入 aib 体系，不再随官方市场分发）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_ui_ux_pro_max();
        emit(
            app,
            "lingmiao-market-progress",
            "清退 UIUX Pro Max",
            ok,
            &detail,
        );
    }
```

- [ ] **Step 5: 为语义判定加单元测试**

在 `lingmiao_init.rs` 测试块中新增（验证清退函数依赖的「已满足」判定，复用 `legacy_cleanup_satisfied`）：

```rust
    #[test]
    fn test_ui_ux_pro_max_cleanup_satisfied() {
        // 插件/市场本就不存在时，stderr 命中关键词即视为清退成功
        assert!(super::legacy_cleanup_satisfied("plugin not found"));
        assert!(super::legacy_cleanup_satisfied("marketplace does not exist"));
        // 真实失败（如网络错误）不应被误判为成功
        assert!(!super::legacy_cleanup_satisfied("network timeout"));
    }
```

- [ ] **Step 6: 编译 + 测试**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -20`
Expected: 编译成功，`test_ui_ux_pro_max_cleanup_satisfied` 通过，无 `dead_code` 警告（`uninstall_legacy_ui_ux_pro_max` 已被 sync 流程调用）。

- [ ] **Step 7: 提交第三部分**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): 清退 UIUX Pro Max 市场与插件并自动卸载"
```

---

### Task 7: 收尾 — 全量验证与 CHANGELOG

**Files:**
- Modify: `CHANGELOG.md`（若存在）

- [ ] **Step 1: 全仓残留扫描**

Run: `rg -n "acemcp|code-index|codeIndex|ensure_acemcp|ui-ux-pro-max" src/ src-tauri/src/`
Expected: 仅 `common_config.rs` 测试块的加密样本字符串命中 acemcp（保留项），其余无命中。若出现其他命中，回到对应 Task 清理。

- [ ] **Step 2: 后端最终编译+测试**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -15`
Expected: 全绿。

- [ ] **Step 3: 前端最终构建+测试**

Run: `pnpm build && pnpm test`
Expected: 全绿。

- [ ] **Step 4: 更新 CHANGELOG（若项目有 CHANGELOG.md）**

在未发布段落追加：

```markdown
### Removed
- 移除「代码索引」按钮及 acemcp 后端服务（acemcp-node npm 包一并下线）；记忆功能保留。
- 清退 UIUX Pro Max 市场与插件（已并入 AIB 体系），初始化时自动卸载。
```

若无 CHANGELOG.md，跳过此步。

- [ ] **Step 5: 提交收尾**

```bash
git add -A
git commit -m "docs: 更新 CHANGELOG 记录代码索引/UIUX Pro Max 下线"
```

---

## Self-Review 结论

- **Spec 覆盖**：第一部分前端(Task 5)+后端(Task 1-4)；第二部分 acemcp 全删(Task 1-3)+npm 包(Task 4)；第三部分清退(Task 6)。全覆盖。
- **占位符**：无 TBD/TODO；所有代码步骤含完整代码块。
- **类型一致**：`MainTool` 收窄、`DevToolPanel.command` 收窄、`uninstall_legacy_ui_ux_pro_max` 签名前后一致。
- **行为锁定**：清退函数代码块为契约（卸载插件+移除市场+删缓存+幂等），缓存路径在 Step 3 标注「以实际目录名为准」留出实现校正空间。

