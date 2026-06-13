# Nezha UI 默认行为微调 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 停用 nezha 通知/更新检查、设置页隐藏社区与感谢、ClaudeCode 一键应用灵妙配置时强制写入 effectLevel=max + model 默认值并支持 1M 上下文开关。

**Architecture:** 三块互相独立。块1/块2 为纯前端改动（断开通知数据源与渲染、移除导航项）；块3 横跨前后端：后端 `app_settings` 新增布尔字段、`lingmiao_apply` 改为强制默认值，前端在 ClaudeCode 配置页顶部加开关。

**Tech Stack:** React 19 + TypeScript（前端）· Tauri 2 + Rust（后端，编译用 `cargo +stable`）· serde_json · Vitest · cargo test

**检索约定：** 代码检索优先 ace-cli，定义/引用导航用 LSP，文本兜底用 grep。

---

## File Structure

- `src/components/SidebarFooterActions.tsx` — 移除铃铛渲染与 import（块1）
- `src/hooks/useNotifications.tsx` — 断开自动拉取与轮询（块1）
- `src/components/AppSettingsDialog.tsx` — 移除 community/thanks 导航项及关联 import 与 dead branch（块2）
- `src-tauri/src/app_settings.rs` — AppSettings 新增 `claude_long_context_1m` 字段（块3）
- `src/components/app-settings/types.ts` — AppSettings 接口补字段（块3）
- `src/components/app-settings/AgentPathSection.tsx`、`ShortcutsPanel.tsx` — emptySettings/initial state 补字段（块3）
- `src-tauri/src/lingmiao_apply.rs` — merge 逻辑改强制默认值 + 读开关决定 model（块3）
- `src/components/app-settings/AgentConfigPanel.tsx` — 顶部新增 1M 开关（块3）

---

## 块 1 — 停用通知与更新检查

### Task 1: 断开通知自动拉取与轮询

**Files:**
- Modify: `src/hooks/useNotifications.tsx:43-51`

- [ ] **Step 1: 改写 useEffect，移除自动拉取与轮询**

把 `NotificationsProvider` 中的 `useEffect`（第 43-51 行）整体替换为空 effect（不再调用 `fetchNotifications`、不再 `setInterval`）。直接删除该 `useEffect` 块即可：

删除以下整段：

```tsx
  useEffect(() => {
    fetchNotifications();
    // Long-running desktop app: poll periodically so users who never restart
    // still receive new notifications. The backend throttles actual remote
    // fetches to once per hour, so this only triggers a network hit every 6h.
    const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000;
    const interval = setInterval(fetchNotifications, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [fetchNotifications]);
```

> `result` 将恒为 `null`，前端不再触发后端 `get_notifications`，后端也就不再发起 `notifications.json` 远程请求。`fetchNotifications`/`markRead`/`markAllRead` 保留导出不动。

- [ ] **Step 2: 移除不再使用的 useEffect import（若适用）**

检查第 1 行 import：`useNotifications.tsx` 仍在其它处使用 `useEffect`？用 grep 确认：

Run: `grep -n "useEffect" src/hooks/useNotifications.tsx`
Expected: 删除后应无其它 `useEffect` 调用 → 从第 1 行 `import { createContext, useCallback, useContext, useEffect, useMemo, useState }` 移除 `useEffect`。若仍有其它用法则保留。

- [ ] **Step 3: 类型检查**

Run: `pnpm build`
Expected: tsc 通过，无未使用变量报错（`useEffect` 已按需移除）。

- [ ] **Step 4: Commit**

```bash
git add src/hooks/useNotifications.tsx
git commit -m "feat(notification): 停用通知自动拉取与轮询（不再发起远程更新检查）"
```

### Task 2: 移除左下角铃铛渲染

**Files:**
- Modify: `src/components/SidebarFooterActions.tsx:6,58`

- [ ] **Step 1: 移除 NotificationBell 渲染**

删除第 58 行 `<NotificationBell />`。

- [ ] **Step 2: 移除 NotificationBell import**

删除第 6 行 `import { NotificationBell } from "./NotificationBell";`。

- [ ] **Step 3: 类型检查与 lint**

Run: `pnpm build && pnpm lint`
Expected: 通过，无未使用 import 报错。

- [ ] **Step 4: Commit**

```bash
git add src/components/SidebarFooterActions.tsx
git commit -m "feat(notification): 移除左下角通知铃铛"
```

---

## 块 2 — 设置页隐藏「社区」与「感谢」

### Task 3: 移除 community/thanks 导航项

**Files:**
- Modify: `src/components/AppSettingsDialog.tsx`

- [ ] **Step 1: 从 NAV_ITEMS 移除 community 项**

删除第 67-73 行整段：

```tsx
  {
    key: "community",
    labelKey: "appSettings.community",
    section: "community",
    logo: wechatLogo,
    url: WECHAT_GROUP_URL,
  },
```

- [ ] **Step 2: 从 NAV_ITEMS 移除 thanks 项**

删除第 75-82 行整段：

```tsx
  {
    key: "thanks",
    labelKey: "appSettings.thanks",
    section: "about",
    icon: Heart,
    iconColor: "#ef4444",
    iconFill: "#ef4444",
  },
```

> `community` 是独立 section，移除后因 `SECTION_ORDER` 映射时 `group.items.length > 0` 过滤自动整体消失；`thanks` 属 `about` section，移除后 `about` 仅剩「关于」。

- [ ] **Step 3: 清理 thanks 渲染分支**

在渲染区（约第 257-258 行）删除 `activeNav === "thanks"` 分支：

```tsx
          ) : activeNav === "thanks" ? (
            <ThanksPanel key="thanks" />
```

> `community` 项带 `url`，点击走 `openUrl` 不切换 `activeNav`，无对应渲染分支，无需清理。

- [ ] **Step 4: 清理不再使用的 import 与常量**

删除以下不再被引用的项（删除后用 grep 复核确无残留引用）：
- 第 27 行 `import { ThanksPanel } from "./app-settings/ThanksPanel";`
- 第 23 行 `import wechatLogo from "../assets/wechat.png";`
- 第 25 行 `const WECHAT_GROUP_URL = "https://github.com/hanshuaikang/nezha/issues/66";`
- 第 14 行 lucide import 中的 `Heart`（若 AppSettingsDialog 内无其它使用）

Run: `grep -nE "ThanksPanel|wechatLogo|WECHAT_GROUP_URL|Heart" src/components/AppSettingsDialog.tsx`
Expected: 无输出（全部已移除）。

> `types.ts` 的 `NavKey`/`NavSection` 联合成员 `"thanks"`/`"community"` 保留不动（移除非必需且牵动类型）。

- [ ] **Step 5: 类型检查与 lint**

Run: `pnpm build && pnpm lint`
Expected: 通过，无未使用 import/变量报错。

- [ ] **Step 6: Commit**

```bash
git add src/components/AppSettingsDialog.tsx
git commit -m "feat(settings): 设置页隐藏社区与感谢导航项"
```

---

## 块 3 — ClaudeCode 默认值 + 1M 上下文开关

### Task 4: 后端 AppSettings 新增 claude_long_context_1m 字段

**Files:**
- Modify: `src-tauri/src/app_settings.rs:41-62,306-313,322-327`

- [ ] **Step 1: 结构体新增字段**

在 `AppSettings`（第 41-51 行）末尾、`terminal_shift_enter_newline` 之后新增：

```rust
    #[serde(default)]
    pub claude_long_context_1m: bool,
```

> `#[serde(default)]` 布尔缺省为 `false`，旧 settings.json 缺字段时反序列化为 false，向后兼容无迁移风险。

- [ ] **Step 2: Default 实现补字段**

在 `impl Default for AppSettings`（第 53-62 行）的 `Self { ... }` 内补：

```rust
            claude_long_context_1m: false,
```

- [ ] **Step 3: normalize_settings 补字段**

`normalize_settings`（第 306-313 行）返回的 `AppSettings { ... }` 内补：

```rust
        claude_long_context_1m: settings.claude_long_context_1m,
```

- [ ] **Step 4: load_settings_unlocked 首次创建分支补字段**

`load_settings_unlocked`（第 322-327 行）首次创建时构造的 `AppSettings { ... }` 内补：

```rust
            claude_long_context_1m: false,
```

- [ ] **Step 5: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译通过（无「missing field」错误）。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/app_settings.rs
git commit -m "feat(app-settings): AppSettings 新增 claude_long_context_1m 字段"
```

### Task 5: 后端 merge 逻辑改为强制 effectLevel + model 默认值

**Files:**
- Modify: `src-tauri/src/lingmiao_apply.rs:27-58,60-66,68-115,166-210`
- Test: `src-tauri/src/lingmiao_apply.rs`（同文件 `#[cfg(test)]`）

- [ ] **Step 1: 更新单测断言（先写失败测试）**

把现有 `test_merge_removes_permissions_keeps_rest`（第 171-203 行）中调用与断言更新为新签名+effectLevel，并替换 `test_strip_model_suffix`：

```rust
    #[test]
    fn test_merge_removes_permissions_keeps_rest() {
        let existing = json!({
            "permissions": {"allow": ["Read"]},
            "env": {"USER_CUSTOM": "keep", "ANTHROPIC_BASE_URL": "old", "ANTHROPIC_AUTH_TOKEN": "stale"},
            "model": "sonnet",
            "hooks": {"SessionStart": []}
        });
        let mut lm = serde_json::Map::new();
        lm.insert("ANTHROPIC_BASE_URL".into(), json!("https://api.nexus.lingmiaoai.com"));
        lm.insert("ANTHROPIC_API_KEY".into(), json!("KEY123"));

        let out = merge_claude_settings(existing, &lm, "opus");
        assert!(out.get("permissions").is_none());
        assert!(out["hooks"].is_object());
        assert_eq!(out["env"]["USER_CUSTOM"], "keep");
        assert_eq!(out["env"]["ANTHROPIC_BASE_URL"], "https://api.nexus.lingmiaoai.com");
        assert_eq!(out["env"]["ANTHROPIC_API_KEY"], "KEY123");
        assert!(out["env"].get("ANTHROPIC_AUTH_TOKEN").is_none());
        // model 覆盖为传入值
        assert_eq!(out["model"], "opus");
        // effectLevel 强制写入 max
        assert_eq!(out["effectLevel"], "max");
    }

    #[test]
    fn test_merge_model_1m() {
        let out = merge_claude_settings(json!({}), &serde_json::Map::new(), "opus[1m]");
        assert_eq!(out["model"], "opus[1m]");
        assert_eq!(out["effectLevel"], "max");
    }
```

删除原 `test_strip_model_suffix`（第 205-209 行）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test --lib lingmiao_apply 2>&1 | tail -25`
Expected: FAIL —— `out["effectLevel"]` 不存在（当前 merge 未写）；或 `test_strip_model_suffix` 编译/找不到。

- [ ] **Step 3: 新增常量**

在文件顶部 `use` 之后（约第 2 行后）新增：

```rust
const DEFAULT_MODEL: &str = "opus";
const MODEL_1M: &str = "opus[1m]";
const DEFAULT_EFFECT_LEVEL: &str = "max";
```

- [ ] **Step 4: merge_claude_settings 写入 effectLevel**

在 `merge_claude_settings`（第 51-52 行 model 覆盖处之后、移除 permissions 之前）新增 effectLevel 强制写入。把：

```rust
    // model 覆盖
    obj.insert("model".to_string(), Value::String(model.to_string()));
```

替换为：

```rust
    // model 覆盖
    obj.insert("model".to_string(), Value::String(model.to_string()));

    // effectLevel 强制写入默认值（无视渠道/用户原值）
    obj.insert(
        "effectLevel".to_string(),
        Value::String(DEFAULT_EFFECT_LEVEL.to_string()),
    );
```

- [ ] **Step 5: apply_lingmiao_claude_config 改为按开关决定 model**

把 `apply_lingmiao_claude_config`（第 68-115 行）`spawn_blocking` 内读取渠道 model 的逻辑替换。删除：

```rust
        let model = config
            .get("model")
            .and_then(|m| m.as_str())
            .map(strip_model_suffix)
            .unwrap_or_default();
```

替换为读取 app_settings 开关决定 model：

```rust
        // model 固定默认值，不依赖渠道返回；1M 开关决定是否带 [1m] 后缀
        let long_ctx = crate::app_settings::load_settings_internal().claude_long_context_1m;
        let model = if long_ctx { MODEL_1M } else { DEFAULT_MODEL }.to_string();
```

> `config` 变量若因此变为「仅取 env 不取 model」而触发未使用警告，保留 env 读取即可（`config.get("env")` 仍在用，无警告）。

- [ ] **Step 6: 删除 strip_model_suffix 函数**

删除第 60-66 行整个 `strip_model_suffix` 函数（已无调用方）。

Run: `grep -rn "strip_model_suffix" src-tauri/src`
Expected: 无输出（确认无残留引用）。

- [ ] **Step 7: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test --lib lingmiao_apply 2>&1 | tail -25`
Expected: PASS（`test_merge_removes_permissions_keeps_rest`、`test_merge_model_1m` 均通过）。

- [ ] **Step 8: 全量编译**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译通过，无警告致命错误。

- [ ] **Step 9: Commit**

```bash
git add src-tauri/src/lingmiao_apply.rs
git commit -m "feat(lingmiao): 一键应用强制 effectLevel=max 与 model 默认值，按 1M 开关决定后缀"
```

### Task 6: 前端 AppSettings 类型与字面量补字段

**Files:**
- Modify: `src/components/app-settings/types.ts:38-43`
- Modify: `src/components/app-settings/AgentPathSection.tsx:71-76`
- Modify: `src/components/app-settings/ShortcutsPanel.tsx:101-106`

- [ ] **Step 1: types.ts 接口补字段**

`AppSettings` 接口（第 38-43 行）末尾新增：

```ts
  claude_long_context_1m: boolean;
```

- [ ] **Step 2: AgentPathSection emptySettings 补字段**

`AgentPathSection.tsx` 的 `emptySettings`（第 71-76 行）内补：

```ts
    claude_long_context_1m: false,
```

- [ ] **Step 3: ShortcutsPanel 初始 state 补字段**

`ShortcutsPanel.tsx` 的 `useState<AppSettings>({ ... })`（第 101-106 行）内补：

```ts
    claude_long_context_1m: false,
```

> `ShortcutsPanel` 的 `normalizeSettings` 用 `...loaded` 透传，自动携带新字段，无需改。

- [ ] **Step 4: 类型检查**

Run: `pnpm build`
Expected: tsc 通过（所有 `AppSettings` 字面量已补全字段，无「missing property」错误）。

- [ ] **Step 5: Commit**

```bash
git add src/components/app-settings/types.ts src/components/app-settings/AgentPathSection.tsx src/components/app-settings/ShortcutsPanel.tsx
git commit -m "feat(app-settings): 前端 AppSettings 类型补 claude_long_context_1m 字段"
```

### Task 7: AgentConfigPanel 顶部新增 1M 上下文开关

**Files:**
- Modify: `src/components/app-settings/AgentConfigPanel.tsx`

> 复用项目既有 toggle 模式（`s.settingToggle` / `s.settingToggleLabel` / `s.settingToggleTrack` / `s.settingToggleKnob`，见 `GeneralPanel.tsx:156-182`），不引入新原语。仅 `agentKey === "claude"` 时渲染。

- [ ] **Step 1: 引入 AppSettings 类型与新增 state**

在文件顶部 import 区，把 `import type { AgentKey } from "./types";`（第 8 行）改为：

```ts
import type { AgentKey, AppSettings } from "./types";
```

在组件 state 区（`applying` 之后，约第 67 行后）新增：

```tsx
  const [longContext1m, setLongContext1m] = useState(false);
```

- [ ] **Step 2: 挂载时加载开关初值（仅 claude）**

在已有「Load file」的 `useEffect` 之后新增一个 effect：

```tsx
  // 仅 ClaudeCode 面板：加载 1M 上下文开关初值
  useEffect(() => {
    if (agentKey !== "claude") return;
    invoke<AppSettings>("load_app_settings")
      .then((settings) => setLongContext1m(settings.claude_long_context_1m))
      .catch(() => {});
  }, [agentKey]);
```

- [ ] **Step 3: 新增持久化切换函数**

在 `applyLingmiao` 函数之后新增：

```tsx
  async function toggleLongContext1m() {
    const next = !longContext1m;
    setLongContext1m(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, claude_long_context_1m: next },
      });
    } catch (e) {
      setLongContext1m(!next); // 回滚
      showToast(`保存失败: ${e}`, "error");
    }
  }
```

> 仅记忆状态，实际 model 写入随「一键应用灵妙配置」生效。

- [ ] **Step 4: 渲染开关（仅 claude，非编辑态）**

在非编辑态区块（`{!editing && (` 内，`AgentPathSection` 之后、分隔线 `<div style={{ height: 1, ... }}/>` 之前，约第 193-194 行之间）插入：

```tsx
            {agentKey === "claude" && (
              <button
                type="button"
                role="switch"
                aria-checked={longContext1m}
                aria-label="1M 上下文"
                onClick={toggleLongContext1m}
                style={{ ...s.settingToggle, marginBottom: 12 }}
              >
                <span style={s.settingToggleLabel}>1M 上下文（model 写为 opus[1m]）</span>
                <span
                  style={{
                    ...s.settingToggleTrack,
                    background: longContext1m ? "var(--primary-action-bg)" : "var(--border-medium)",
                  }}
                >
                  <span
                    style={{
                      ...s.settingToggleKnob,
                      transform: longContext1m ? "translateX(16px)" : "translateX(0)",
                    }}
                  />
                </span>
              </button>
            )}
```

- [ ] **Step 5: 类型检查与 lint**

Run: `pnpm build && pnpm lint`
Expected: 通过，无未使用变量/类型报错。

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/AgentConfigPanel.tsx
git commit -m "feat(app-settings): ClaudeCode 配置页新增 1M 上下文开关"
```

### Task 8: 集成验证

**Files:** 无（验证步骤）

- [ ] **Step 1: 后端全量测试**

Run: `cd src-tauri && cargo +stable test --lib 2>&1 | tail -25`
Expected: 全部通过。

- [ ] **Step 2: 前端构建与 lint**

Run: `pnpm build && pnpm lint`
Expected: 全部通过。

- [ ] **Step 3: 前端单测（若存在相关用例）**

Run: `pnpm test 2>&1 | tail -20`
Expected: 通过或无相关用例（不回归）。

- [ ] **Step 4: 手动验证清单（启动 `pnpm tauri dev`）**

确认以下行为：
- 左下角无通知铃铛；DevTools Network 无 `notifications.json` 请求、无 `get_notifications` 调用。
- 应用设置导航无「社区」「感谢」，其余分区正常。
- ClaudeCode 配置页顶部出现「1M 上下文」开关，默认关闭；切换后重开面板状态保持。
- 开关关 → 一键应用灵妙配置 → `~/.claude/settings.json` 中 `model: "opus"`、`effectLevel: "max"`。
- 开关开 → 一键应用 → `model: "opus[1m]"`、`effectLevel: "max"`。

- [ ] **Step 5: 更新 CHANGELOG（若项目维护）**

检查 `CHANGELOG.md` 是否存在；存在则追加本次三项行为变更条目。

Run: `test -f CHANGELOG.md && echo exists || echo none`

- [ ] **Step 6: 最终 commit（如有 CHANGELOG 改动）**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): 记录通知停用/设置页瘦身/ClaudeCode 默认值变更"
```
