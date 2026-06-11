# 移除官版 claude-hud（HUD 已随 aib 自带）设计文档

- **日期**：2026-06-11
- **作者**：sirius / chb
- **关联前序**：与 `2026-06-10-memory-aib-self-hosted-design.md`（claude-mem 自带化）同形
- **影响范围**：`src-tauri/src/lingmiao_init.rs`

---

## 1. 背景

claude-hud 已和 claude-mem 一样合并进 aib 插件，无需再作为独立插件分发。lingmiao 桌面端在初始化/同步市场时仍会：

- 把 `jarrodwatts/claude-hud` 注册为 `claude-hud` 市场源
- 默认安装 `claude-hud@claude-hud`

这导致：

1. 新机器装上一份多余的官版 claude-hud
2. 老机器残留 claude-hud 插件 + 市场源 + 插件缓存目录

需要在初始化时同时完成：**停止安装 + 自动清理已有残留**。

策略已在 claude-mem 改造（commits `f30f369` + `ad2ee00`）里跑通，本设计完全对称复用。

---

## 2. 目标 / 非目标

**目标**

- 不再默认安装 `claude-hud@claude-hud`
- 不再注册 `claude-hud` 市场源
- 已装机器在下一次"市场同步"时自动卸载插件、移除市场、清插件缓存
- 失败可见：清理结果通过 `lingmiao-market-progress` 事件 emit 到 UI，用户能看到具体原因
- 失败不阻塞：清理失败不计入整体 sync 成败

**非目标**

- 不触碰任何 claude-hud 用户数据/配置目录（对称 claude-mem 的"绝不动 `~/.claude-mem/`"原则）
- 不为存量未启用插件的机器补做额外迁移（默认进 sync 流即可清理）
- 不抽象通用 legacy uninstaller（短期重复换长期对称稳定，后续如果再有第三个 legacy 再考虑抽象）

---

## 3. 改动点（全部在 `src-tauri/src/lingmiao_init.rs`）

### 3.1 删除常量条目

```diff
 pub const MARKETPLACES: &[(&str, &str)] = &[
     ...
     (
         "openai-codex",
         "https://github.com/openai/codex-plugin-cc.git",
     ),
-    ("claude-hud", "jarrodwatts/claude-hud"),
 ];

 pub const INSTALL_PLUGINS: &[&str] = &[
     ...
     "codex@openai-codex",
-    "claude-hud@claude-hud",
 ];
```

### 3.2 在 `sync_marketplaces_inner` 内追加清理调用

在已有 claude-mem 清理块之后紧挨着加一块。位置：约第 335-345 行。

```rust
// 清理过时官版 claude-mem（记忆已随 aib 自带）。不计入成败统计，仅 emit 告知。
{
    let (ok, detail) = uninstall_legacy_claude_mem();
    emit(app, "lingmiao-market-progress", "清理过时插件 claude-mem@thedotmack", ok, &detail);
}
// 清理过时官版 claude-hud（HUD 已随 aib 自带）。不计入成败统计，仅 emit 告知。
{
    let (ok, detail) = uninstall_legacy_claude_hud();
    emit(app, "lingmiao-market-progress", "清理过时插件 claude-hud@claude-hud", ok, &detail);
}
```

### 3.3 新增 `uninstall_legacy_claude_hud`

紧贴在 `uninstall_legacy_claude_mem` 后面。完全对称：

```rust
/// 卸载官版 claude-hud@claude-hud：uninstall 插件 + remove 市场 + 删插件缓存。
/// 绝不触碰用户配置目录。返回 (ok, detail)。
fn uninstall_legacy_claude_hud() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    // 1) 卸载插件
    let un = run_shell("claude plugin uninstall claude-hud@claude-hud");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    // 2) 移除市场源
    let rm = run_shell("claude plugin marketplace remove claude-hud");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    // 3) 删插件缓存目录
    if let Some(root) = plugin_cache_root() {
        let dir = root.join("claude-hud").join("claude-hud");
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

注：缓存路径段 `claude-hud/claude-hud` —— 第一段是市场源 id（owner 段），第二段是插件名；与 claude-mem 的 `thedotmack/claude-mem` 同形，差异只在两段值不同。

### 3.4 已有现有测试不动

- `is_valid_plugin_name("claude-hud@claude-hud")` 字符串校验测试 → 保留
- `inject_git_token("jarrodwatts/claude-hud", "TOK")` token 注入测试 → 保留
- `legacy_cleanup_satisfied` 既有测试已覆盖共享判定逻辑 → 不再加新单测（与 claude-mem 一致）

---

## 4. 行为说明

### 4.1 触发时机

`sync_marketplaces_inner` 是用户在 UI 触发"市场同步"或应用启动时初始化执行的入口。每次执行清理一次，幂等（已删的视为成功）。

### 4.2 emit 进度

| 字段 | 值 |
|---|---|
| 事件名 | `lingmiao-market-progress` |
| 标题 | `清理过时插件 claude-hud@claude-hud` |
| ok | `uninstall_legacy_claude_hud()` 返回的布尔 |
| detail | 三步结果，用 `；` 分隔 |

典型 detail：

- 已装机：`插件已卸载/本就未装；市场已移除/本就不存在；插件缓存已清除`
- 干净机：`插件已卸载/本就未装；市场已移除/本就不存在；无残留缓存`
- claude CLI 不在 PATH：`卸载失败：sh: claude: command not found；移除市场失败：sh: claude: command not found；插件缓存已清除`（如本地缓存仍存在）

### 4.3 失败处理

- 不抛错、不重试、不阻塞 sync 后续步骤
- 用户在 UI 看到 ok=false 后可手动执行命令补救，或下一次 sync 自动重跑

---

## 5. 风险与回滚

**风险**

- 用户依赖 `claude-hud@claude-hud` 但还未切换到 aib 自带 HUD：影响有限，aib 自带版本应保持兼容；如不兼容，用户可手动 `claude plugin marketplace add jarrodwatts/claude-hud` + `claude plugin install claude-hud@claude-hud` 恢复
- `claude` CLI 在 Windows 走 `cmd /C`，命令字符串不含特殊字符，沿用既有 `run_shell` 路径，复用 claude-mem 验证过的兼容性

**回滚**

- 一次 commit 内完成，单 commit revert 即可恢复"默认安装 claude-hud"
- 已被卸载的用户回滚后下次 sync 会重新装回，等价于无操作

---

## 6. 测试与验证

**自动化（沿用现有覆盖）**

- `cargo +stable test`：`test_legacy_cleanup_satisfied_reuses_disable_rule` 覆盖共享判定
- `cargo +stable build`：保证 `lingmiao_init.rs` 通过 strict lint
- `pnpm lint` / `pnpm build`：前端无影响，但作为基线烟测

**手工**

1. 已装 claude-hud 环境同步 → UI 进度显示 ok=true、缓存被清
2. 干净环境同步 → UI 进度显示 ok=true、无残留
3. `~/.claude/plugins/cache/claude-hud/` 在情形 1 后应消失，情形 2 中本就不存在

---

## 7. 上线计划

单 commit，message 形如：

```
chore(init): 同步时移除 claude-hud@claude-hud 安装并自动清理残留

- MARKETPLACES/INSTALL_PLUGINS 删除 claude-hud 条目
- 新增 uninstall_legacy_claude_hud（对称 claude-mem 卸载流程）
- sync_marketplaces_inner 追加调用，emit 进度告知 UI
```

后续由 superpowers-writing-plans 接力出实施计划，本设计文档为输入。
