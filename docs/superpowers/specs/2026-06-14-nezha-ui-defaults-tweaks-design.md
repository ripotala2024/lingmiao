# Nezha UI 默认行为微调 — 设计文档

- 日期：2026-06-14
- 范围：三块互相独立的小改动（通知停用、设置页瘦身、ClaudeCode 默认值）
- Tier：1（< 1 天小修）

## 背景与目标

灵妙定制版 nezha 需要三项默认行为调整：

1. 彻底停用左下角通知按钮，并且不再发起任何版本/更新检查类的远程拉取。
2. 设置页隐藏「社区（交流群）」与「感谢」两个导航入口。
3. ClaudeCode 配置页一键应用灵妙配置时，写入 `~/.claude/settings.json` 的
   `effectLevel` 默认 `max`、`model` 默认 `opus`；并新增一个「1M 上下文」开关，
   默认关闭，开启后 `model` 写为 `opus[1m]`。

经探查确认：nezha **没有**独立的版本更新检查模块。唯一的远程网络拉取是
`notification.rs` 拉取 `https://nezha.hanshutx.com/notifications.json`，并按
`min_app_version` / `max_app_version` 过滤通知——这同时承担了「版本相关公告」职责。
因此「关闭通知按钮 + 不做更新检查」本质是停用同一套通知系统。

`effectLevel` 不是 Claude Code 原生字段，仓库内无既有定义。按用户字面要求，作为
`settings.json` 顶层字段（与 `model` 平级）写入，值 `"max"`。

## 块 1 — 彻底停用通知与更新检查

**目标：** 左下角不再出现铃铛；前端永不调用 `get_notifications`；从而不发起任何
`notifications.json` 远程拉取。

**改动点：**

- `src/components/SidebarFooterActions.tsx`
  - 移除第 58 行 `<NotificationBell />` 的渲染。
  - 移除对应 `import { NotificationBell }`。
- `src/hooks/useNotifications.tsx`
  - `NotificationsProvider` 的 `useEffect` 不再调用 `fetchNotifications()`，
    移除 `setInterval` 的 6 小时轮询。
  - 结果：`result` 恒为 `null`，前端不再触发后端 `get_notifications`，
    后端也就不会发起 `notifications.json` 远程请求。
  - `fetchNotifications` / `markRead` / `markAllRead` 函数保留（仍导出，
    避免破坏 `NotificationBell` 组件对 hook 的类型依赖），仅断开自动触发。

**保留不动：**

- `NotificationBell.tsx` 组件文件保留（不删除，降低改动面，组件已不再被渲染）。
- 后端 `notification.rs` 全部命令与逻辑保留（不再被前端触发即可）。

**约束：** 纯前端改动，不动后端、不动存储 schema。

**验证：** 启动后左下角无铃铛；DevTools/网络层确认无 `get_notifications` 调用、
无 `notifications.json` 请求。

## 块 2 — 设置页隐藏「社区」与「感谢」

**目标：** 应用设置弹窗导航中不再出现「社区（交流群）」和「感谢」。

**改动点：**

- `src/components/AppSettingsDialog.tsx`
  - 从 `NAV_ITEMS` 数组移除 `key: "community"` 项（第 67-73 行附近）。
  - 从 `NAV_ITEMS` 数组移除 `key: "thanks"` 项（第 75-82 行附近）。
  - `community` 是独立 section，移除后因 `group.items.length > 0` 过滤
    自动整体消失；`thanks` 属 `about` section，移除后该组仅剩「关于」。
  - 清理已不可达的渲染分支：`activeNav === "thanks"` 与
    `activeNav === "community"` 相关代码。
  - 清理因此不再使用的 import：`ThanksPanel`、`wechatLogo`、
    `WECHAT_GROUP_URL` 常量、`Heart` 图标（若无其它引用）。

**保留不动：**

- `src/components/app-settings/ThanksPanel.tsx` 与 `thanks-data.ts` 文件保留
  （仅摘除导航入口）。
- `types.ts` 中 `NavKey` / `NavSection` 的 `"thanks"` / `"community"` 联合成员
  可保留（移除非必需，且移除会牵动类型；保留更稳妥），但导航数据里不再出现。

**约束：** 纯前端改动。

**验证：** 打开应用设置，确认导航无「社区」「感谢」；其余分区正常。

## 块 3 — ClaudeCode 默认值 + 1M 上下文开关

**目标：** 一键应用灵妙配置时强制写入 `effectLevel=max`、`model` 默认 `opus`；
新增「1M 上下文」开关（默认关），开启时 `model=opus[1m]`。

### 3.1 后端：app_settings 新增开关字段

- `src-tauri/src/app_settings.rs`
  - `AppSettings` 结构体新增字段：
    ```rust
    #[serde(default)]
    pub claude_long_context_1m: bool,  // 默认 false
    ```
  - `Default for AppSettings` 同步补 `claude_long_context_1m: false`。
- `src/components/app-settings/types.ts`
  - `AppSettings` 接口新增 `claude_long_context_1m: boolean;`。
  - `AgentPathSection.tsx` 等处的 `emptySettings` 字面量同步补该字段。

> schema 演进：新增 `#[serde(default)]` 布尔字段向后兼容，旧 `settings.json`
> 缺该字段时反序列化为 `false`，无迁移风险。

### 3.2 后端：merge 逻辑改为强制默认值

- `src-tauri/src/lingmiao_apply.rs`
  - 新增常量：
    ```rust
    const DEFAULT_MODEL: &str = "opus";
    const MODEL_1M: &str = "opus[1m]";
    const DEFAULT_EFFECT_LEVEL: &str = "max";
    ```
  - `merge_claude_settings` 签名改为接收最终 `model: &str`（由调用方按开关决定）
    并新增写入 `effectLevel`：
    - 顶层强制 `obj.insert("effectLevel", "max")`（无视渠道/用户原值）。
    - 顶层强制 `obj.insert("model", <model>)`（无视渠道返回）。
    - 其余逻辑不变（env 字段级 merge、移除 permissions、清 AUTH_TOKEN）。
  - `apply_lingmiao_claude_config`：
    - 不再从渠道 `config.model` 读取 model，也不再调用 `strip_model_suffix`。
    - 读取 `app_settings` 的 `claude_long_context_1m`：
      `let model = if long_ctx { MODEL_1M } else { DEFAULT_MODEL };`
    - 把 `model` 传入 `merge_claude_settings`。
  - `strip_model_suffix`：若无其它调用方则删除（含其单测）。

> 读取 app_settings 的方式复用现有 `app_settings::load`（同步读取函数），
> 在 `spawn_blocking` 内调用，不阻塞主线程。具体函数名以 app_settings.rs
> 现有内部加载实现为准。

### 3.3 前端：AgentConfigPanel 顶部开关

- `src/components/app-settings/AgentConfigPanel.tsx`
  - 仅当 `agentKey === "claude"` 时，在非编辑态顶部（「一键应用灵妙配置」按钮附近）
    渲染一个开关（Radix Switch 或现有 toggle 样式），label「1M 上下文（opus[1m]）」。
  - 挂载时 `invoke<AppSettings>("load_app_settings")` 读取
    `claude_long_context_1m` 初始化开关。
  - 切换时 `invoke<AppSettings>("save_app_settings", { settings: { ...current, claude_long_context_1m: next } })`
    持久化；不立即重写 settings.json。
  - 仅记忆状态，实际写入随「一键应用灵妙配置」一起生效（与用户确认一致）。

> UI 原语优先用已安装的 Radix；图标用 lucide-react。样式走 `src/styles/`。

### 3.4 单测更新

- `lingmiao_apply.rs` 测试：
  - `merge_claude_settings` 断言写入 `effectLevel == "max"`。
  - 传 `"opus"` 时 `model == "opus"`；传 `"opus[1m]"` 时 `model == "opus[1m]"`。
  - 移除 `test_strip_model_suffix`（若函数删除）。

**验证：**

- `cargo +stable test`（lingmiao_apply 单测）通过。
- 开关关闭时应用灵妙配置 → settings.json `model: "opus"`、`effectLevel: "max"`。
- 开关开启时应用 → `model: "opus[1m]"`、`effectLevel: "max"`。
- `pnpm build`（tsc + vite）通过；`pnpm lint` 通过。

## 不做的事（YAGNI）

- 不删除 `NotificationBell.tsx` / `ThanksPanel.tsx` 等文件，仅断开入口。
- 不为 `effectLevel` 增加可配置 UI（固定 max）。
- 不动 Codex 配置逻辑。
- 不引入新依赖。

## 风险

- `effectLevel` 顶层字段假设：若 Claude Code 实际不识别该顶层字段，仅是冗余
  无副作用字段，不影响其它配置；如需改放 `env` 内可后续微调。
- model 强制覆盖会忽略灵妙渠道返回的 model 名——这是用户明确要求的固定默认值策略。
