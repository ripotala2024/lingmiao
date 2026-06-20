# 插件市场单目标更新与清缓存设计

- 日期：2026-06-21
- 状态：设计已确认，待写实施计划
- 范围：在插件市场面板新增「按单个市场 / 单个插件」更新并清除其缓存的能力，每行提供「更新」（安全）与「硬重置」（删目录重拉）两个动作。

---

## 1. 背景与目标

插件市场面板（`LingmiaoMarketplacePanel.tsx` + 后端 `lingmiao_init.rs`）当前只有：

- 全局「更新全部 + 同步」按钮，配一个「清除缓存重新拉取」勾选框（`forceRefresh`）。
- 每个市场一个「重新添加」按钮 —— 实际执行 `marketplace remove` + `add`，**会卸载该市场下所有已安装插件**。
- 每个插件的 安装 / 启用 / 禁用 按钮。

缺口：用户想"只更新某一个市场或插件，并清掉它的缓存"时无能为力 —— 全局同步太重，单市场按钮过度破坏（无谓卸插件），单插件根本没有"更新"动作。

目标：把更新与清缓存的粒度下放到单个市场、单个插件，并区分"安全更新"与"硬重置"两档破坏性。

### 现有可复用元素

后端（`lingmiao_init.rs`，直接复用）：

- `plugin_cache_root()` → `~/.claude/plugins/cache`。
- `find_orphan_version_dirs(cache_root)` / `sweep_orphan_versions(cache_root)` —— 扫描 `cache/{市场}/{插件}/{版本}/`，删带 `.orphaned_at` 标记的过期版本目录，保留激活版本。
- `marketplace_url_for(name)` —— 市场名回查 add URL。
- `inject_git_token` / `mask_token` —— URL 注入 token + 日志脱敏。
- `is_valid_plugin_name` —— 字符白名单，防 flag 注入。
- `run_shell` / `CmdResult` / `spawn_blocking` 异步包裹范式。

前端（直接复用）：

- `onAction(plugin, action)` 的 busy / logs / `refresh()` / `showToast` 机制。
- 现有 `window.confirm` 二次确认范式（见 `updateMarket` / `syncAll`）。

### claude CLI 接口（已实测确认）

- `claude plugin marketplace update [name]` —— **存在且可非交互调用**，按市场名刷新，不卸插件。全局同步的非 force 路径（`sync_marketplaces_inner` 第 364 行附近）早已在用它。
- `claude plugin marketplace add <url>` / `remove <name>`。
- `claude plugin update <plugin>` / `install` / `uninstall`。

> **顺带修复的 bug**：`lingmiao_marketplace_update`（第 888 行）注释称"claude CLI 无非交互 marketplace update"，于是用破坏性的 `remove`+`add`。但 CLI `update [name]` 确实存在、全局同步也在用 —— 该注释与现状矛盾，导致"重新添加"按钮无谓卸载插件。本设计的市场安全路径改用 `update`，旧破坏行为降级为 `hard=true` 路径。

---

## 2. 关键设计决策

### 2.1 缓存模型 —— 同一棵树的不同深度子树

缓存树固定三层：`~/.claude/plugins/cache/{市场}/{插件}/{版本}/`。插件 id `aib@lingmiaoai` 拆为 插件=`aib`、市场=`lingmiaoai`，对应子树 `cache/lingmiaoai/aib/`。

因此：

- "清单个市场缓存" = 作用于 `cache/{market}/` 子树。
- "清单个插件缓存" = 作用于 `cache/{market}/{plugin}/` 子树。
- "全局清缓存" = 作用于 `cache/` 根。

三者只是同一遍历逻辑的不同根目录。

### 2.2 命令结构 —— 方案 A：两个定向命令 + 清扫重构

新增两个单一职责 Tauri 命令：

- `lingmiao_marketplace_refresh(name: String, hard: bool) -> CmdResult`
- `lingmiao_plugin_refresh(plugin: String, hard: bool) -> CmdResult`

现有 `lingmiao_marketplace_update` 被 `lingmiao_marketplace_refresh` **替换**（旧的 `remove`+`add` 行为成为新的 `hard=true` 路径）。更新唯一调用点（`LingmiaoMarketplacePanel` 的 `updateMarket`）与对应测试。

否决方案 B（单个通用 `lingmiao_cache_refresh(kind,name,hard)`）：市场与插件两条流程除清扫外几乎不共享（不同 CLI 调用、不同缓存深度、不同确认语义），合成一个命令只会变成大分支，难读难测。命令-per-操作 更贴合现有 `lingmiao_*` 风格。

### 2.3 安全 vs 硬重置 —— 两档破坏性

「更新」是日常动作，必须无损（不卸插件、不删激活版本）。「硬重置」用于"卡在旧版本 / 缓存损坏"，删整个子树重拉，代价是该目标下次使用前要重新拉取。两者破坏性差一个量级，故：安全走主按钮直接执行，硬重置走次要按钮 + 二次确认。

### 2.4 清扫逻辑 DRY —— 一个叶函数三处调用

把"遍历子树删孤儿版本"抽成 `sweep_orphans_under(dir) -> (removed, failed)`，全局 / 市场 / 插件以不同根目录调用。今天的 `sweep_orphan_versions(cache_root)` 改为转调 `sweep_orphans_under(cache_root)`，全局 force 同步行为不变。

`find_orphan_version_dirs` 当前硬编码"市场/插件/版本"三层遍历。改为从任意根递归找含 `.orphaned_at` 的目录（深度不定），使其能作用于 `cache/{market}/` 或 `cache/{market}/{plugin}/` 子树。递归限定在缓存子树内、仅删带标记目录，安全性不变。

---

## 3. 行为矩阵（核心逻辑）

| 目标 | hard | 步骤 | 是否卸插件 |
|------|------|------|-----------|
| 市场 | false（安全） | `marketplace add {url}`（幂等确保存在）→ `marketplace update {name}` → 清扫 `cache/{name}/` 孤儿版本 | 否 |
| 市场 | true（硬重置） | `marketplace remove {name}` → `add {url}` → 删整个 `cache/{name}/` 子树 | 是（重拉后由同步/使用重装） |
| 插件 | false（安全） | `claude plugin update {plugin}` → 清扫 `cache/{market}/{plugin}/` 孤儿版本 | 否 |
| 插件 | true（硬重置） | `claude plugin uninstall {plugin}` → 删 `cache/{market}/{plugin}/` → `claude plugin install {plugin}` | 短暂卸载后立即重装 |

通用约束：

- 所有 CLI 调用经 `spawn_blocking` + login shell PATH，结果 `mask_token` 脱敏后回传。
- 市场名 / 插件名先过 `is_valid_plugin_name` 白名单；市场名再过 `marketplace_url_for` 确认已知。
- hard 删目录用 `std::fs::remove_dir_all`，目标不存在视为成功（已是期望态）。
- 返回 `CmdResult { ok, stdout, stderr }`，由前端记一行日志 + toast。

---

## 4. 后端改动（`lingmiao_init.rs`）

### 4.1 纯函数 `parse_plugin_id`

```rust
/// "aib@lingmiaoai" -> Some(("aib", "lingmiaoai"))；无 @ 或任一段空 -> None
pub(crate) fn parse_plugin_id(id: &str) -> Option<(&str, &str)>
```

驱动插件缓存路径 `cache/{market}/{plugin}/`。带单测。

### 4.2 清扫重构

- `find_orphan_version_dirs` 改为从任意根递归找含 `.orphaned_at` 的目录（替换原固定三层逻辑）。
- `sweep_orphan_versions(cache_root)` 重命名为 `sweep_orphans_under(dir)`，签名不变；全局 force 同步的唯一调用点（`sync_marketplaces_inner` 第 376 行附近）改调新名。市场 / 插件路径以各自子树根调用同一函数。

### 4.3 `lingmiao_marketplace_refresh(name, hard)`

替换 `lingmiao_marketplace_update`。校验市场名 → 取 URL → 注入 token → 按 hard 走 §3 市场两路 → 清扫/删 `cache/{name}/` → 返回脱敏 `CmdResult`。

### 4.4 `lingmiao_plugin_refresh(plugin, hard)`

校验插件名 → `parse_plugin_id` 拆出 `(plugin, market)`（拆不出报错）→ 按 hard 走 §3 插件两路 → 清扫/删 `cache/{market}/{plugin}/` → 返回脱敏 `CmdResult`。

### 4.5 注册

`lib.rs` invoke_handler：移除 `lingmiao_marketplace_update`，加 `lingmiao_marketplace_refresh`、`lingmiao_plugin_refresh`。

---

## 5. 前端改动

### 5.1 `PluginRow.tsx`

在现有 安装/启用/禁用 旁新增两个按钮（仅对 `installed` 的插件显示）：

- 更新 → `onRefresh(plugin.name, false)`。
- 硬重置 → `window.confirm` 后 `onRefresh(plugin.name, true)`。

新增 `onRefresh(name, hard)` prop。

### 5.2 `LingmiaoMarketplacePanel.tsx`

- 市场行：把单个「重新添加」换成 更新（`marketRefresh(name,false)`）+ 硬重置（确认 → `marketRefresh(name,true)`，即旧 `remove`+`add` 行为）。
- 新增 `marketRefresh` / `pluginRefresh` 两个回调，复用现有 `onAction` 的 busy / logs / `refresh()` / `showToast` 范式，各记一行日志。
- 全局「更新全部 + 同步」+ `forceRefresh` 勾选框**保持不变**。
- 透传 `onRefresh={pluginRefresh}` 给 `PluginRow`。

### 5.3 i18n / 样式

- `i18n.tsx` 中英双块加 `appSettings.lingmiao.*` 新键：更新 / 硬重置 / 市场与插件各自的硬重置确认语 / 各动作 toast。
- 复用现有 `s.lingmiaoBtn` / `s.pluginRow` 样式，不加行内 style。

---

## 6. 测试

- 后端 cargo 单测：
  - `parse_plugin_id`：合法 `a@b` / 无 `@` / 空段。
  - `sweep_orphans_under`：临时目录树 —— 删带 `.orphaned_at` 的目录、保留激活版本、scoping 到子树（市场/插件根）正确、根不存在返回空。
- 前端 vitest（扩展 `marketplace-panel.test.tsx`，mock invoke）：
  - 市场行 更新 / 硬重置 按钮渲染，分别以 `hard:false` / `hard:true` invoke `lingmiao_marketplace_refresh`。
  - 插件行 更新 / 硬重置 以正确参数 invoke `lingmiao_plugin_refresh`。
  - 硬重置走二次确认（mock `window.confirm`）。
- 全量回归：`cargo +stable test`、`pnpm test`、`pnpm build`。

---

## 7. 风险与边界

- 单行动作不发进度事件流（不同于全局同步的 `lingmiao-market-progress`）：它们快，一行日志 + toast 足够。这是有意取舍，非缺陷。
- 硬重置市场会卸载该市场插件 —— 与旧「重新添加」一致，二次确认沿用现有提示。
- 安全更新依赖 `claude plugin marketplace update [name]` 非交互可用（已确认）；若某 CLI 版本回归为交互式，安全路径会卡住 —— 届时降级提示用户用硬重置。
- 递归清扫只删带 `.orphaned_at` 标记的目录，不碰激活版本；硬重置才整删子树。两者都限定在 `cache/` 子树内。
- 明确不做（YAGNI）：单插件版本选择器、单行进度流、除复用清扫外的全局同步流程改动。
