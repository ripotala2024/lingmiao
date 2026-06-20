# 插件市场单目标更新与清缓存 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在插件市场面板里按单个市场或单个插件「更新」（安全）或「硬重置」（删缓存子树重拉），不再只能全局同步。

**Architecture:** 后端新增两个单一职责 Tauri 命令（`lingmiao_marketplace_refresh` 替换旧 `lingmiao_marketplace_update`、`lingmiao_plugin_refresh`），底层共用一个递归孤儿缓存清扫叶函数 `sweep_orphans_under`；前端在市场行与插件行各加「更新」+「硬重置」按钮，复用现有 busy/logs/refresh/toast 机制。

**Tech Stack:** Rust + Tauri 2（`src-tauri/src/lingmiao_init.rs`、`lib.rs`）、React 19 + TS（`src/components/app-settings/`）、Vitest、cargo test。

## Global Constraints

- Rust 测试/编译命令必须加 `+stable`：`cargo +stable test`、`cargo +stable build`（默认 nightly 会因 pathfinder_simd 报错）。
- 所有跑 CLI / fs 的后端逻辑经 `tokio::task::spawn_blocking` 包裹，绝不阻塞 Tauri 异步运行时。
- CLI 输出回传前一律 `mask_token(detail, &token)` 脱敏。
- 市场名 / 插件名先过 `is_valid_plugin_name` 白名单；市场名再过 `marketplace_url_for(name)` 确认已知。
- `remove_dir_all` 删缓存：目标不存在视为成功（已是期望态），路径必须限定在 `plugin_cache_root()`（`~/.claude/plugins/cache`）子树内。
- 缓存树固定层级：`cache/{市场}/{插件}/{版本}/`；插件 id 形如 `aib@lingmiaoai` → 插件 `aib`、市场 `lingmiaoai`。
- 前端样式只用现有 `s.lingmiaoBtn` / `s.pluginRow`，不写行内 style；新文案走 `i18n.tsx` 的 `appSettings.lingmiao.*` 中英双块。
- 不引入新依赖；不做单插件版本选择器、不做单行进度事件流（YAGNI）。

## File Structure

- `src-tauri/src/lingmiao_init.rs` — 新增 `parse_plugin_id`、`sweep_orphans_under`；改 `find_orphan_version_dirs` 为递归；新增 `lingmiao_marketplace_refresh` / `lingmiao_plugin_refresh`，删 `lingmiao_marketplace_update`。
- `src-tauri/src/lib.rs:273` — invoke_handler 注册改名 + 新增。
- `src/types.ts` — 无新类型（复用 `LingmiaoCmdResult`），仅 `PluginRow` 新增 prop（在组件内）。
- `src/components/app-settings/lingmiao-market/PluginRow.tsx` — 加 `onRefresh` prop + 两个按钮。
- `src/components/app-settings/LingmiaoMarketplacePanel.tsx` — 加 `marketRefresh`/`pluginRefresh` 回调，替换市场行按钮，透传 `onRefresh`。
- `src/i18n.tsx` — 新增 `appSettings.lingmiao.*` 键。
- `src/test/marketplace-panel.test.tsx` — 扩展断言新按钮与 invoke 参数。

---

## Task 1: 纯函数 parse_plugin_id

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（在 `is_valid_plugin_name` 附近，约 635 行后新增函数）
- Test: `src-tauri/src/lingmiao_init.rs` 的 `#[cfg(test)] mod tests`（1216 行）

**Interfaces:**
- Produces: `pub(crate) fn parse_plugin_id(id: &str) -> Option<(&str, &str)>` — 返回 `(plugin, market)`，无 `@` 或任一段空返回 `None`。

- [ ] **Step 1: 写失败测试**（加到 `mod tests` 内，紧跟 `test_plugin_name_validation` 之后）

```rust
    #[test]
    fn test_parse_plugin_id() {
        use super::parse_plugin_id;
        assert_eq!(parse_plugin_id("aib@lingmiaoai"), Some(("aib", "lingmiaoai")));
        assert_eq!(parse_plugin_id("codex@openai-codex"), Some(("codex", "openai-codex")));
        assert_eq!(parse_plugin_id("noatsign"), None);
        assert_eq!(parse_plugin_id("@lingmiaoai"), None); // 插件段空
        assert_eq!(parse_plugin_id("aib@"), None);        // 市场段空
        assert_eq!(parse_plugin_id("a@b@c"), None);       // 多个 @ 视为非法
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test parse_plugin_id`
Expected: FAIL — `cannot find function parse_plugin_id`

- [ ] **Step 3: 写最小实现**（加在 `is_valid_plugin_name` 函数之后）

```rust
/// 拆分插件 id "aib@lingmiaoai" -> Some(("aib","lingmiaoai"))。
/// 恰好一个 `@` 且两段非空才合法；否则 None（驱动 cache/{market}/{plugin}/ 路径）。
pub(crate) fn parse_plugin_id(id: &str) -> Option<(&str, &str)> {
    let mut parts = id.split('@');
    let plugin = parts.next()?;
    let market = parts.next()?;
    if plugin.is_empty() || market.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((plugin, market))
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test parse_plugin_id`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(market): 新增 parse_plugin_id 纯函数拆分插件 id"
```

---

## Task 2: 缓存清扫重构（递归 + 任意根）

将固定三层遍历改为从任意根递归找 `.orphaned_at` 目录，并把清扫函数重命名为 `sweep_orphans_under(dir)`，供全局 / 市场 / 插件三处复用。锁行为：**只删带 `.orphaned_at` 标记的目录，保留激活版本，限定在传入根的子树内**。

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（`find_orphan_version_dirs` 约 558-589 行、`sweep_orphan_versions` 约 593-609 行、全局调用点约 376 行）
- Test: `src-tauri/src/lingmiao_init.rs` 的 `mod tests`

**Interfaces:**
- Consumes: `parse_plugin_id`（Task 1，本任务不直接用，留给 Task 4）。
- Produces:
  - `fn find_orphan_dirs(root: &Path) -> Vec<PathBuf>` — 从 root 递归收集所有含 `.orphaned_at` 标记的目录，排序去重。
  - `fn sweep_orphans_under(root: &Path) -> (usize, Vec<String>)` — 删上述目录，返回 `(成功数, 失败标签列表)`。

- [ ] **Step 1: 写失败测试**（加到 `mod tests` 内）

```rust
    #[test]
    fn test_sweep_orphans_under_scoped() {
        use std::fs;
        let tmp = std::env::temp_dir().join(format!("nezha_sweep_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        // cache/m1/p1/v_old/.orphaned_at（孤儿）, cache/m1/p1/v_active（激活、无标记）
        let old = tmp.join("m1").join("p1").join("v_old");
        let active = tmp.join("m1").join("p1").join("v_active");
        let other = tmp.join("m2").join("p2").join("v_old");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&active).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(old.join(".orphaned_at"), b"1").unwrap();
        fs::write(other.join(".orphaned_at"), b"1").unwrap();

        // 作用域限定到 m1/p1：只删 v_old，不碰 v_active 与 m2
        let (removed, failed) = super::sweep_orphans_under(&tmp.join("m1").join("p1"));
        assert_eq!(removed, 1);
        assert!(failed.is_empty());
        assert!(!old.exists());
        assert!(active.exists());
        assert!(other.exists()); // 作用域外未受影响

        // 全局根：清掉剩余 m2 的孤儿
        let (removed2, _) = super::sweep_orphans_under(&tmp);
        assert_eq!(removed2, 1);
        assert!(!other.exists());

        let _ = fs::remove_dir_all(&tmp);
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test sweep_orphans_under_scoped`
Expected: FAIL — `cannot find function sweep_orphans_under`

- [ ] **Step 3: 替换 find_orphan_version_dirs 为递归 find_orphan_dirs**

把现有 `find_orphan_version_dirs`（约 558-589 行，固定三层 read_dir）整体替换为递归版：

```rust
/// 从 root 递归收集所有含 `.orphaned_at` 标记文件的目录。
/// `.orphaned_at` 由 claude CLI 在版本被取代时打上，删除安全（激活版本无此标记）。
/// 返回路径已排序，保证确定性（便于测试与日志稳定）。
fn find_orphan_dirs(root: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    collect_orphan_dirs(root, &mut out);
    out.sort();
    out
}

/// 递归助手：当前目录含 `.orphaned_at` 则收录（不再深入），否则继续下钻子目录。
fn collect_orphan_dirs(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    if dir.join(".orphaned_at").is_file() {
        out.push(dir.to_path_buf());
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_orphan_dirs(&p, out);
        }
    }
}
```

> 说明：命中标记后 `return` 不再下钻，避免把已删目标的子目录重复收录；递归深度受缓存树自然层级限制（市场/插件/版本），无需 walkdir 依赖。

- [ ] **Step 4: 重命名 sweep_orphan_versions → sweep_orphans_under**

把现有 `sweep_orphan_versions`（约 593-609 行）替换为：

```rust
/// 删除 root 子树下所有孤儿目录，返回 (删除成功数, 失败标签列表)。
/// 仅删 claude 标记 .orphaned_at 的目录，不碰激活版本。
fn sweep_orphans_under(root: &std::path::Path) -> (usize, Vec<String>) {
    let mut removed = 0usize;
    let mut failed = Vec::new();
    for dir in find_orphan_dirs(root) {
        let label = dir
            .strip_prefix(root)
            .unwrap_or(&dir)
            .to_string_lossy()
            .to_string();
        match std::fs::remove_dir_all(&dir) {
            Ok(_) => removed += 1,
            Err(e) => failed.push(format!("{label}: {e}")),
        }
    }
    (removed, failed)
}
```

- [ ] **Step 5: 改全局调用点**

`sync_marketplaces_inner` 内（约 376 行）`let (removed, failed) = sweep_orphan_versions(&cache_root);` 改为：

```rust
            let (removed, failed) = sweep_orphans_under(&cache_root);
```

- [ ] **Step 6: 运行测试 + 全量编译确认通过**

Run: `cd src-tauri && cargo +stable test sweep_orphans_under_scoped && cargo +stable build`
Expected: PASS，且无 `unused function` / 旧名残留告警

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "refactor(market): 缓存清扫改递归+任意根 sweep_orphans_under"
```

---

## Task 3: lingmiao_marketplace_refresh 命令（替换旧 update）

锁行为：`hard=false` 走非破坏刷新（`marketplace add` 幂等 + `marketplace update {name}`，**不卸插件**）+ 清扫该市场缓存；`hard=true` 走 `remove`+`add` 重拉 + 整删 `cache/{name}/`。

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（删除 `lingmiao_marketplace_update` 约 888-910 行，新增 `lingmiao_marketplace_refresh`）
- Modify: `src-tauri/src/lib.rs:273`

**Interfaces:**
- Consumes: `marketplace_url_for`、`inject_git_token`、`mask_token`、`marketplace_add_ok`、`is_valid_plugin_name`、`run_shell`、`plugin_cache_root`、`sweep_orphans_under`（Task 2）、`CmdResult`。
- Produces: `pub async fn lingmiao_marketplace_refresh(name: String, hard: bool) -> Result<CmdResult, String>`。

- [ ] **Step 1: 删除旧命令并写新命令**

把 `lingmiao_marketplace_update`（约 888-910 行，含其文档注释）整体替换为：

```rust
/// 单市场刷新。hard=false：marketplace add（幂等）+ update {name}，不卸插件，再清该市场孤儿缓存。
/// hard=true：remove + add 重新 clone，并整删 cache/{name}/ 子树（会卸载该市场插件，随后由同步/使用重装）。
/// 市场名走白名单 + marketplace_url_for 校验，输出 mask_token 脱敏。
#[tauri::command]
pub async fn lingmiao_marketplace_refresh(name: String, hard: bool) -> Result<CmdResult, String> {
    if !is_valid_plugin_name(&name) {
        return Err("市场名非法".to_string());
    }
    let url = marketplace_url_for(&name).ok_or_else(|| format!("未知市场: {name}"))?;
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        let real_url = inject_git_token(url, &token);
        let res = if hard {
            let _ = run_shell(&format!("claude plugin marketplace remove {name}"));
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            if let Some(root) = plugin_cache_root() {
                let dir = root.join(&name);
                if dir.exists() {
                    let _ = std::fs::remove_dir_all(&dir);
                }
            }
            CmdResult {
                ok: marketplace_add_ok(&add),
                stdout: mask_token(&add.stdout, &token),
                stderr: mask_token(&add.stderr, &token),
            }
        } else {
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            if !marketplace_add_ok(&add) {
                CmdResult { ok: false, stdout: String::new(), stderr: mask_token(&add.stderr, &token) }
            } else {
                let upd = run_shell(&format!("claude plugin marketplace update {name}"));
                if let Some(root) = plugin_cache_root() {
                    let _ = sweep_orphans_under(&root.join(&name));
                }
                CmdResult {
                    ok: upd.ok,
                    stdout: mask_token(&upd.stdout, &token),
                    stderr: mask_token(&upd.stderr, &token),
                }
            }
        };
        res
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 2: 改 lib.rs 注册**

`src-tauri/src/lib.rs:273` 把 `lingmiao_init::lingmiao_marketplace_update,` 改为：

```rust
            lingmiao_init::lingmiao_marketplace_refresh,
```

- [ ] **Step 3: 编译确认通过**

Run: `cd src-tauri && cargo +stable build`
Expected: PASS（旧命令已无引用；前端调用点在 Task 5 改）

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(market): lingmiao_marketplace_refresh 替换旧 update，支持 hard 清缓存"
```

---

## Task 4: lingmiao_plugin_refresh 命令

锁行为：`hard=false` → `claude plugin update {plugin}` + 清扫 `cache/{market}/{plugin}/` 孤儿；`hard=true` → `uninstall` + 整删 `cache/{market}/{plugin}/` + `install`。

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（在 `lingmiao_plugin_action` 约 659 行后新增）
- Modify: `src-tauri/src/lib.rs`（invoke_handler，紧随 Task 3 的注册行后）

**Interfaces:**
- Consumes: `is_valid_plugin_name`、`parse_plugin_id`（Task 1）、`run_shell`、`plugin_cache_root`、`sweep_orphans_under`（Task 2）、`mask_token`、`CmdResult`。
- Produces: `pub async fn lingmiao_plugin_refresh(plugin: String, hard: bool) -> Result<CmdResult, String>`。

- [ ] **Step 1: 写命令**（加在 `lingmiao_plugin_action` 之后）

```rust
/// 单插件刷新。hard=false：claude plugin update {plugin}，再清该插件孤儿缓存。
/// hard=true：uninstall + 整删 cache/{market}/{plugin}/ + install。
/// 插件名走白名单 + parse_plugin_id 校验，输出 mask_token 脱敏。
#[tauri::command]
pub async fn lingmiao_plugin_refresh(plugin: String, hard: bool) -> Result<CmdResult, String> {
    if !is_valid_plugin_name(&plugin) {
        return Err("插件名非法".to_string());
    }
    let (p, market) = parse_plugin_id(&plugin)
        .map(|(p, m)| (p.to_string(), m.to_string()))
        .ok_or_else(|| format!("插件 id 缺少市场段: {plugin}"))?;
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        let cache_dir = plugin_cache_root().map(|r| r.join(&market).join(&p));
        let r = if hard {
            let _ = run_shell(&format!("claude plugin uninstall {plugin}"));
            if let Some(dir) = &cache_dir {
                if dir.exists() {
                    let _ = std::fs::remove_dir_all(dir);
                }
            }
            run_shell(&format!("claude plugin install {plugin}"))
        } else {
            let upd = run_shell(&format!("claude plugin update {plugin}"));
            if let Some(dir) = &cache_dir {
                let _ = sweep_orphans_under(dir);
            }
            upd
        };
        CmdResult {
            ok: r.ok,
            stdout: mask_token(&r.stdout, &token),
            stderr: mask_token(&r.stderr, &token),
        }
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 2: 改 lib.rs 注册**

在 Task 3 新增的 `lingmiao_init::lingmiao_marketplace_refresh,` 之后加一行：

```rust
            lingmiao_init::lingmiao_plugin_refresh,
```

- [ ] **Step 3: 编译确认通过**

Run: `cd src-tauri && cargo +stable build`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(market): lingmiao_plugin_refresh 单插件更新+清缓存"
```

---

## Task 5: PluginRow 加「更新 / 硬重置」按钮

锁行为：仅对 `installed` 插件显示两个新按钮；「更新」直接 `onRefresh(name,false)`；「硬重置」先 `window.confirm` 再 `onRefresh(name,true)`。

> **偏离 spec §5.3 说明**：`LingmiaoMarketplacePanel` / `PluginRow` 现状全程硬编码中文（"重新添加""市场""插件"），未走 i18n。按 Global Constraint「跟随既有模式」，新按钮文案同样硬编码中文，**不**新增 `appSettings.lingmiao.*` 键。

**Files:**
- Modify: `src/components/app-settings/lingmiao-market/PluginRow.tsx`

**Interfaces:**
- Consumes: `lingmiao_plugin_refresh`（Task 4，经 panel 的 `onRefresh` 间接调用）。
- Produces: `PluginRow` 新增 prop `onRefresh: (name: string, hard: boolean) => void`。

- [ ] **Step 1: 改 props 类型与签名**

`PluginRowInner` 的参数对象加 `onRefresh`：

```tsx
function PluginRowInner({
  plugin,
  busy,
  onAction,
  onRefresh,
}: {
  plugin: PluginInfo;
  busy: boolean;
  onAction: (name: string, action: "install" | "enable" | "disable") => void;
  onRefresh: (name: string, hard: boolean) => void;
}) {
```

- [ ] **Step 2: 在状态徽标后、安装/启用/禁用按钮前插入两个按钮**

在 `<span ...>{badge.text}</span>` 之后、`{!plugin.installed ? (` 之前插入：

```tsx
      {plugin.installed ? (
        <>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onRefresh(plugin.name, false)}>
            更新
          </button>
          <button
            style={s.lingmiaoBtn}
            disabled={busy}
            onClick={() => {
              if (window.confirm(`硬重置「${plugin.name}」会卸载该插件、删除其缓存目录再重装。确定继续？`)) {
                onRefresh(plugin.name, true);
              }
            }}
          >
            硬重置
          </button>
        </>
      ) : null}
```

- [ ] **Step 3: lint 确认无语法错**

Run: `pnpm lint`
Expected: 无语法/lint 错。注意：此刻 `pnpm build` 会因 `LingmiaoMarketplacePanel` 尚未传 `onRefresh` 而类型报错——属预期，Task 6 接线后消失；本步只跑 lint。

- [ ] **Step 4: Commit**

```bash
git add src/components/app-settings/lingmiao-market/PluginRow.tsx
git commit -m "feat(market): PluginRow 加更新/硬重置按钮"
```

---

## Task 6: LingmiaoMarketplacePanel 接线

锁行为：新增 `marketRefresh`/`pluginRefresh` 两回调，复用现有 `busy`/`logs`/`refresh()`/`showToast`；市场行「重新添加」换成「更新」(safe) +「硬重置」(confirm)；插件行透传 `onRefresh={pluginRefresh}`。全局「更新全部 + 同步」+ `forceRefresh` 保持不变。

**Files:**
- Modify: `src/components/app-settings/LingmiaoMarketplacePanel.tsx`

**Interfaces:**
- Consumes: `lingmiao_marketplace_refresh`(Task 3)、`lingmiao_plugin_refresh`(Task 4)、`PluginRow.onRefresh`(Task 5)。

- [ ] **Step 1: 替换 updateMarket 为 marketRefresh**

把 `updateMarket`（约 70-91 行）整体替换为：

```tsx
  const marketRefresh = useCallback(
    async (name: string, hard: boolean) => {
      if (hard && !window.confirm(`硬重置市场「${name}」会先移除再添加并删除其缓存，期间该市场下已安装插件会被卸载。确定继续？`)) {
        return;
      }
      setBusy(true);
      const verb = hard ? "硬重置市场" : "更新市场";
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_marketplace_refresh", { name, hard });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${verb} ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        showToast(r.ok ? `${verb} ${name} 成功` : `${verb} ${name} 失败: ${r.stderr.slice(0, 120)}`, r.ok ? "success" : "error");
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${verb} ${name}: ${String(e)}`]);
        showToast(`${verb} ${name} 失败: ${String(e)}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [refresh, showToast],
  );

  const pluginRefresh = useCallback(
    async (name: string, hard: boolean) => {
      setBusy(true);
      const verb = hard ? "硬重置插件" : "更新插件";
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_plugin_refresh", { plugin: name, hard });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${verb} ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        showToast(r.ok ? `${verb} ${name} 成功` : `${verb} ${name} 失败: ${r.stderr.slice(0, 120)}`, r.ok ? "success" : "error");
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${verb} ${name}: ${String(e)}`]);
        showToast(`${verb} ${name} 失败: ${String(e)}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [refresh, showToast],
  );
```

> `pluginRefresh` 不在此做 confirm —— 硬重置确认由 `PluginRow`（Task 5）按钮内 `window.confirm` 负责；市场硬重置确认在 `marketRefresh` 内（因市场行按钮直接调回调）。

- [ ] **Step 2: 替换市场行按钮**

市场行（约 169-176 行）的单个「重新添加」按钮替换为：

```tsx
      {data?.marketplaces.map((m) => (
        <div key={m.name} style={s.pluginRow}>
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{m.name}</span>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => marketRefresh(m.name, false)}>
            更新
          </button>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => marketRefresh(m.name, true)}>
            硬重置
          </button>
        </div>
      ))}
```

- [ ] **Step 3: 透传 onRefresh 给 PluginRow**

插件行（约 179-181 行）：

```tsx
      {data?.plugins.map((p) => (
        <PluginRow key={p.name} plugin={p} busy={busy} onAction={onAction} onRefresh={pluginRefresh} />
      ))}
```

- [ ] **Step 4: 编译确认通过**

Run: `pnpm build`
Expected: PASS（前后端命令名/参数对齐：`lingmiao_marketplace_refresh {name,hard}`、`lingmiao_plugin_refresh {plugin,hard}`）

- [ ] **Step 5: Commit**

```bash
git add src/components/app-settings/LingmiaoMarketplacePanel.tsx
git commit -m "feat(market): 面板接线单市场/单插件更新+硬重置"
```

---

## Task 7: 前端测试

扩展 `marketplace-panel.test.tsx`，断言新按钮渲染并以正确命令/参数 invoke，硬重置走 confirm。

**Files:**
- Modify: `src/test/marketplace-panel.test.tsx`

- [ ] **Step 1: 写测试**（加到现有 `describe` 内，文件已 mock `invoke`/`listen`/`Toast`，沿用现有 `invokeMock`）

```tsx
  it("市场行更新调 lingmiao_marketplace_refresh hard=false", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    const updateBtns = screen.getAllByText("更新");
    await userEvent.click(updateBtns[0]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("lingmiao_marketplace_refresh", { name: "lingmiaoai", hard: false }),
    );
  });

  it("插件硬重置经 confirm 后调 lingmiao_plugin_refresh hard=true", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("aib@lingmiaoai")).toBeTruthy());
    // 已安装插件 aib 行才有硬重置按钮
    const resetBtns = screen.getAllByText("硬重置");
    await userEvent.click(resetBtns[resetBtns.length - 1]); // 最后一个属插件行
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("lingmiao_plugin_refresh", { plugin: "aib@lingmiaoai", hard: true }),
    );
    confirmSpy.mockRestore();
  });
```

> 现有 mock 的 `lingmiao_plugin_status` 返回 `aib@lingmiaoai`(installed) 与 `codex@openai-codex`(未安装)；故「硬重置」按钮数 = 市场行数 + 已安装插件行数，插件行的硬重置取 `resetBtns` 末位（市场 lingmiaoai 在前）。`invokeMock` 默认对未知命令返回 `null`，refresh 调用安全。

- [ ] **Step 2: 运行测试确认通过**

Run: `pnpm test -- marketplace-panel`
Expected: PASS（含原有 2 条 + 新增 2 条）

- [ ] **Step 3: Commit**

```bash
git add src/test/marketplace-panel.test.tsx
git commit -m "test(market): 单市场/单插件更新与硬重置按钮测试"
```

---

## Task 8: 全量回归与验证

**Files:** 无（仅校验）

- [ ] **Step 1: Rust 全量测试**

Run: `cd src-tauri && cargo +stable test`
Expected: PASS（含 `parse_plugin_id`、`sweep_orphans_under_scoped` 及原有用例）

- [ ] **Step 2: 前端测试 + 构建**

Run: `pnpm test && pnpm build && pnpm lint`
Expected: 全 PASS，无类型错、无 lint 错

- [ ] **Step 3: 确认无旧命令残留**

Run: `rg "lingmiao_marketplace_update" src src-tauri || echo "clean"`
Expected: 输出 `clean`（旧命令名已全部替换）

- [ ] **Step 4: 调用 superpowers-verification-before-completion 子技能**

执行完成前的统一验证清单（确认所有任务的测试通过、无遗留 placeholder、行为符合 spec §3 行为矩阵）。

- [ ] **Step 5: 更新 CHANGELOG（行为变更）**

按 Global Constraint，在 `CHANGELOG.md` 顶部加一条：

```markdown
- 插件市场支持按单个市场 / 单个插件「更新」(安全) 与「硬重置」(删缓存重拉)；修复旧「重新添加」无谓卸载插件的问题。
```

- [ ] **Step 6: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs(market): CHANGELOG 记录单目标更新与清缓存"
```

---

## 验收标准（对照 spec §3 行为矩阵）

- 市场「更新」不卸插件，调 `marketplace update`；市场「硬重置」remove+add 并删 `cache/{name}/`，前置 confirm。
- 插件「更新」调 `plugin update` 并清该插件孤儿缓存；插件「硬重置」uninstall+删 `cache/{market}/{plugin}/`+install，前置 confirm。
- 全局「更新全部 + 同步」+ forceRefresh 行为不变，复用同一 `sweep_orphans_under`。
- 旧 `lingmiao_marketplace_update` 已彻底移除；前后端命令名/参数一致。
