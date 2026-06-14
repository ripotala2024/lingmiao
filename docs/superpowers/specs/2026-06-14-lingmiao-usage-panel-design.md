# 灵妙用量面板：主区内嵌官方页 + 左下真实余量弹层

- 日期：2026-06-14
- 作者：chb（与 Claude 协作）
- 状态：Design — 待 plan

## 1. 背景与目标

### 1.1 现状

- 左下角 `UsagePopover` 通过 `useUsageSnapshot` 拉数据，数据来源是 **Anthropic OAuth 接口** + **本地 Codex CLI 解析**，跟"灵妙中转平台"账号体系无关；用户实际充值与消费都在 `https://api.nexus.lingmiaoai.com`，左下数字与真实余量经常对不上。
- 该平台已有完整网页 `https://api.nexus.lingmiaoai.com/zh-CN/my-usage`，能完整展示用量、明细、图表，但要求登录态。
- 项目已有"代码索引"/"记忆管理"两个内嵌网页面板的范式：`RightToolbar` 主区按钮 + `mainTool` 槽位 + `display:none` 保活。
- API_KEY 已在"灵妙设置"中持久化到 `~/.lingmiao/lingmiao.json`。

### 1.2 用户原话

> "左下角的用量按钮，我想改为打开 https://api.nexus.lingmiaoai.com/zh-CN/my-usage 这个页面，但是它需要带入灵妙设置里的 API_KEY 才能正确显示当前用户的用量信息，这是一个页面，我想像代码索引那样，在主编辑区打开这个页面。"

### 1.3 设计目标

1. 主编辑区新增"我的用量"工具图标，点开内嵌官方 my-usage 页，**自动带入登录态**（不让用户手填）。
2. 左下小弹层升级为调用 `/api/v1/me/quota` 显示真实灵妙余量（替换原来不准的 Anthropic/Codex 数据来源）。
3. 沿用现有 `mainTool` 保活机制，在不同主区工具间切换不重载 iframe。
4. cookie 注入失败时自动降级到"用户首次手动登录一次"模式，不阻塞主流程。

### 1.4 非目标（明确排除）

- 不自建用量明细表格 / 图表 / 导出（继续依赖官方页）。
- 不替换 `RunningView` 的任务运行时角标（那是按任务展示 Anthropic/Codex 官方余量，与灵妙账户是不同维度）。
- 不做用量预警 / 推送通知 / 多账户切换。
- cookie 不持久化到磁盘（仅活在内存，重启重登一次即可）。

## 2. 实地探查结论（已通过 curl 实测）

| 项 | 事实 |
|----|------|
| `GET /zh-CN/my-usage` 未登录 | 307 → `/zh-CN/login?from=%2Fmy-usage` |
| 目标页 frame 限制头 | 无 X-Frame-Options，无 CSP frame-ancestors。可被 iframe 嵌入。 |
| 登录接口 | `POST /api/auth/login`，body `{"key": "<API_KEY>"}` |
| 登录响应 | 200，body `{"ok":true,"user":{...},"redirectTo":"/my-usage"}` |
| 登录 Set-Cookie | `auth-token=sid_xxx; Path=/; Expires=<7 天后>; Max-Age=604800; Secure; HttpOnly; SameSite=lax` |
| CORS（Tauri webview origin） | preflight 204 但**无 ACAO/ACAC 头**；带 Origin 的 POST → 403。**前端 fetch 直连不可行**，必须经后端。 |
| 真实用量 API | `GET /api/v1/me/quota`、`GET /api/v1/me/metadata`（cookie 鉴权）|
| `/api/v1/me/quota` 字段 | `keyLimit/Current * (5h/Daily/Weekly/Monthly/Total) Usd`、`keyCurrentConcurrentSessions`，及对应 `userLimit/Current`、`userRpmLimit`。`null` = 无限。 |
| `/api/v1/me/metadata` 字段 | `keyName`、`keyProviderGroup`、`userName`、`currencyCode`（实测 `"CNY"`，但 quota 字段名都叫 `*Usd`）、`dailyResetMode`/`dailyResetTime`、`*IsEnabled`、`*ExpiresAt`。 |

**货币显示决定**：忠实于字段名，按 `$` 显示数值，不做汇率换算。等平台改字段名/给汇率字段时再调。

## 3. 总体架构

两条独立通路，共享一份后端 cookie 缓存：

```
左下小弹层 (UsagePopover)            主区内嵌网页 (LingmiaoUsagePanel)
─────────────────                ───────────────────────────────
点开 → invoke(read_lingmiao_usage_   点击图标 → setMainTool("my-usage")
       snapshot)                          ↓
       ↓                            invoke(ensure_lingmiao_usage_session)
       后端共享 SESSION cookie       后端共享 SESSION cookie
       /api/v1/me/quota             把 cookie 注入主 webview
       /api/v1/me/metadata          ↓
       ↓                            iframe.src = /zh-CN/my-usage
       LingmiaoUsageSnapshot        （保活：display:none 切换）
       ↓                            ↓
       渲染 4 个余量行卡片          官方页全功能
```

### 3.1 文件改动清单

**新建**
- `src-tauri/src/lingmiao_usage.rs` — HTTP 客户端、SESSION 单例、3 个 Tauri 命令
- `src/components/LingmiaoUsagePanel.tsx` — 主区内嵌 iframe 面板

**修改**
- `src-tauri/src/lib.rs` — 注册新命令
- `src/components/UsagePopover.tsx` — 重写，调新命令而非旧 `useUsageSnapshot`
- `src/hooks/useProjectPanels.ts` — `MainTool` 加 `"my-usage"`
- `src/components/RightToolbar.tsx` — 加第三个 mainTool 按钮
- `src/components/ProjectPage.tsx` — 挂载 `LingmiaoUsagePanel` 到保活槽，监听 `OPEN_LINGMIAO_USAGE_PANEL` 事件
- `src/types.ts` — 新增 `LingmiaoQuota` / `LingmiaoUsageMetadata` / `LingmiaoUsageSnapshot` / `EnsureSessionResult`
- `src/i18n.tsx` — 新增 zh/en 文案
- `src/styles/common.ts` — 新增 popover 卡片样式（沿用 `usage*` 前缀）
- `src/platform.ts` — 拆分 `ENABLE_AGENT_USAGE_INSIGHTS` / `ENABLE_LINGMIAO_USAGE`

**不动**
- `src/hooks/useUsageSnapshot.ts` — `RunningView` 仍在用
- `src-tauri/src/usage.rs` — Anthropic OAuth + Codex CLI 那套继续给 RunningView 用
- `src-tauri/src/common_config.rs` — API_KEY 持久化沿用

## 4. 后端设计 (`lingmiao_usage.rs`)

### 4.1 共享状态

```rust
const NEXUS_BASE: &str = "https://api.nexus.lingmiaoai.com";
const LOGIN_PATH: &str = "/api/auth/login";
const QUOTA_PATH: &str = "/api/v1/me/quota";
const METADATA_PATH: &str = "/api/v1/me/metadata";
const HTTP_TIMEOUT_SECS: u64 = 10;
const LOGIN_COOLDOWN_SECS: u64 = 5;
const COOKIE_REFRESH_BUFFER_SECS: i64 = 60;

struct CookieEntry {
    raw: String,                  // "auth-token=sid_xxx"
    expires_at: DateTime<Utc>,
    api_key_hash: u64,
}

static SESSION: Lazy<AsyncMutex<Option<CookieEntry>>> = Lazy::new(...);
static LAST_LOGIN_FAIL: Lazy<PlMutex<Option<Instant>>> = Lazy::new(...);
static HTTP_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build().unwrap()
});
```

### 4.2 内部辅助

```rust
async fn read_api_key() -> Result<(String, u64), String>;
fn parse_auth_cookie(headers: &HeaderMap) -> Result<(String, DateTime<Utc>), String>;
async fn login(api_key: &str, hash: u64) -> Result<CookieEntry, String>;
async fn get_or_refresh_cookie() -> Result<String, String>;
async fn force_refresh_cookie() -> Result<String, String>;
async fn call_authed_get<T: DeserializeOwned>(path: &str) -> Result<T, String>;
```

**关键约束（防违反 AGENTS.md 锁规则）**：`get_or_refresh_cookie` 不在持锁期间做 HTTP。流程：

```
1. lock SESSION，检查 entry 是否新鲜
   - 新鲜 → clone raw 后释放锁，直接返回
2. 不新鲜 → 释放锁
3. 检查 LAST_LOGIN_FAIL 冷却（5 秒内拒绝）
4. 调 login() 做 HTTP（无锁）
5. 重新 lock SESSION，写入新 entry，clone raw 返回
```

### 4.3 数据类型

```rust
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LingmiaoQuotaRaw {
    pub key_limit_5h_usd: Option<f64>,
    pub key_limit_daily_usd: Option<f64>,
    pub key_limit_weekly_usd: Option<f64>,
    pub key_limit_monthly_usd: Option<f64>,
    pub key_limit_total_usd: Option<f64>,
    pub key_limit_concurrent_sessions: Option<i64>,
    pub user_limit_5h_usd: Option<f64>,
    pub user_limit_daily_usd: Option<f64>,
    pub user_limit_weekly_usd: Option<f64>,
    pub user_limit_monthly_usd: Option<f64>,
    pub user_limit_total_usd: Option<f64>,
    pub user_limit_concurrent_sessions: Option<i64>,
    pub user_rpm_limit: Option<i64>,

    pub key_current_5h_usd: f64,
    pub key_current_daily_usd: f64,
    pub key_current_weekly_usd: f64,
    pub key_current_monthly_usd: f64,
    pub key_current_total_usd: f64,
    pub key_current_concurrent_sessions: i64,
    pub user_current_5h_usd: f64,
    pub user_current_daily_usd: f64,
    pub user_current_weekly_usd: f64,
    pub user_current_monthly_usd: f64,
    pub user_current_total_usd: f64,
    pub user_current_concurrent_sessions: i64,

    pub user_expires_at: Option<String>,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LingmiaoUsageMetadata { /* 见 §2 字段表 */ }

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LingmiaoUsageSnapshot {
    pub quota: LingmiaoQuotaRaw,
    pub metadata: LingmiaoUsageMetadata,
    pub fetched_at: i64,  // unix seconds
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EnsureSessionResult {
    pub injected: bool,
    pub fallback_reason: Option<String>,
    pub iframe_url: String,
}
```

### 4.4 Tauri 命令

```rust
#[tauri::command]
pub async fn read_lingmiao_usage_snapshot()
    -> Result<LingmiaoUsageSnapshot, String>;

#[tauri::command]
pub async fn ensure_lingmiao_usage_session(app: AppHandle)
    -> Result<EnsureSessionResult, String>;

#[tauri::command]
pub async fn refresh_lingmiao_usage_session(app: AppHandle)
    -> Result<EnsureSessionResult, String>;
```

### 4.5 cookie 注入到 webview

`ensure_lingmiao_usage_session` 内部：

```rust
let cookie_str = get_or_refresh_cookie().await?;  // "auth-token=sid_xxx"
let webview = app.get_webview_window("main").ok_or("no main webview")?;

match inject_cookie_to_webview(&webview, &cookie_str, expires_at) {
    Ok(_) => Ok(EnsureSessionResult {
        injected: true,
        fallback_reason: None,
        iframe_url: format!("{NEXUS_BASE}/zh-CN/my-usage"),
    }),
    Err(e) => Ok(EnsureSessionResult {
        injected: false,
        fallback_reason: Some(e),
        iframe_url: format!("{NEXUS_BASE}/zh-CN/login?from=%2Fmy-usage"),
    }),
}
```

`inject_cookie_to_webview` 是**唯一需要 spike 验证的代码**。Tauri 2 webview 的 cookie 写入 API 形式（`set_cookie` / `add_cookie` / `cookies_for_url + set`）必须实测一次确定。spike 失败 → 实现成永远 `Err`，前端自动降级。

### 4.6 命令注册

`src-tauri/src/lib.rs`：
```rust
mod lingmiao_usage;
// invoke_handler! 列表追加 3 个命令
```

## 5. 前端设计

### 5.1 类型 (`src/types.ts`)

新增 `LingmiaoQuota`、`LingmiaoUsageMetadata`、`LingmiaoUsageSnapshot`、`EnsureSessionResult`，字段名与后端 § 4.3 的 `LingmiaoQuotaRaw` / `LingmiaoUsageMetadata` / `LingmiaoUsageSnapshot` / `EnsureSessionResult` 严格对应（serde camelCase ↔ TS camelCase）。`LingmiaoQuota` 仅去掉 Rust 端 `LingmiaoQuotaRaw` 上的 `#[serde(flatten)] extra` 字段，其它字段一一映射。

### 5.2 `UsagePopover` 重写

旧 `useUsageSnapshot` 不动（`RunningView` 仍在用），`UsagePopover` 自起新逻辑：

- 打开时调 `invoke<LingmiaoUsageSnapshot>("read_lingmiao_usage_snapshot")`，30 秒缓存（`Date.now()/1000 - snapshot.fetchedAt < 30` 跳过重发）。
- 三态 UI：loading / error / data。
- 数据态展示：5h、Daily、Weekly、Monthly、Total、Concurrent，外加重置时间与"查看完整页面 →"。
- 数字格式化：`< 1` 4 位小数；`>= 1` 2 位 + 千分位；`null` limit 显示"无限"。
- 错误态：根据后端字符串区分 KEY_INVALID/KEY_REQUIRED/网络错误，给"打开灵妙设置"或"重试"按钮。
- "查看完整页面 →" 触发 `window.dispatchEvent(new Event(OPEN_LINGMIAO_USAGE_PANEL))`，由 `ProjectPage` 监听并切到主区面板。

### 5.3 `LingmiaoUsagePanel` 新建

仿 `DevToolPanel.tsx` 结构。差异：
- 首次挂载调 `ensure_lingmiao_usage_session`，根据 `injected` 决定 iframe.src
- 顶部 header：标题 + 状态徽章（降级时显示"降级模式"黄色 Badge）
- 降级时：黄色 Banner 提示原因 + "复制 API Key" 按钮（**待你最终决定要不要做**，详见 §5.4）
- iframe `onLoad` 兜底：尝试访问 `iframe.contentWindow.location.href`，若发现含 `/login` 调 `refresh_lingmiao_usage_session`。跨源访问抛 SecurityError 是正常状态，catch 后空操作。

### 5.4 降级 Banner 的复制按钮策略（已决定：方案 B）

**决定**：**不实现** `get_lingmiao_api_key_for_copy` 后端命令，避免 API Key 经前端 IPC 流通增加内存暴露面。

降级 Banner 文案改为：

> 自动登录失败：{reason}。请到「灵妙设置」复制 API Key，再粘贴到下方登录框。
>
> [打开灵妙设置]

按钮触发 `window.dispatchEvent(new Event(OPEN_APP_SETTINGS_EVENT))`（沿用 `SidebarFooterActions` 现有事件常量），打开"灵妙设置"对话框，用户在已有的"显示/隐藏"按钮辅助下手动复制粘贴。

> 此决定锁死，plan 阶段不再讨论 A/B 选择。

### 5.5 主区按钮接入

```ts
// useProjectPanels.ts
type MainTool = "code-index" | "memory" | "my-usage" | null;

// RightToolbar.tsx
const toolButtons = [
  { key: "code-index", icon: <Database size={17} />, title: t("toolbar.codeIndex") },
  { key: "memory",     icon: <Brain size={17} />,    title: t("toolbar.memory") },
  { key: "my-usage",   icon: <Activity size={17} />, title: t("toolbar.myUsage") },
];

// ProjectPage.tsx
{mountedTools.has("my-usage") && (
  <ErrorBoundary label="我的用量">
    <LingmiaoUsagePanel visible={mainTool === "my-usage"} />
  </ErrorBoundary>
)}

useEffect(() => {
  const open = () => handleToggleMainTool("my-usage");
  window.addEventListener(OPEN_LINGMIAO_USAGE_PANEL, open);
  return () => window.removeEventListener(OPEN_LINGMIAO_USAGE_PANEL, open);
}, [handleToggleMainTool]);
```

### 5.6 i18n 新增

```
toolbar.myUsage         → "我的用量" / "My Usage"
usage.lingmiaoTitle     → "灵妙用量" / "Lingmiao Usage"
usage.window5h          → "5 小时" / "5h"
usage.windowDaily       → "当日" / "Today"
usage.windowWeekly      → "当周" / "This Week"
usage.windowMonthly     → "当月" / "This Month"
usage.windowTotal       → "累计" / "Total"
usage.concurrent        → "并发会话" / "Concurrent"
usage.unlimited         → "无限" / "Unlimited"
usage.viewFullPage      → "查看完整页面 →" / "Open Full Page →"
usage.openSettings      → "打开灵妙设置" / "Open Lingmiao Settings"
usage.fallbackBanner    → "自动登录失败：{reason}" / "Auto-login failed: {reason}"
usage.copyApiKey        → "复制 API Key" / "Copy API Key"  // 仅方案 A 用
usage.resetAt           → "重置时间 {time} ({mode})" / "Resets at {time} ({mode})"
```

老 key（`usage.fiveHour`、`usage.sevenDay`、`usage.left`、`usage.noWindows` 等）保留。

### 5.7 Windows 平台开关

`src/platform.ts`：
```ts
// 给 RunningView 旧角标继续用，依赖 Anthropic CLI / Codex
export const ENABLE_AGENT_USAGE_INSIGHTS = APP_PLATFORM !== "windows";
// 给新版灵妙弹层 + 主区面板用，纯 HTTP，全平台启用
export const ENABLE_LINGMIAO_USAGE = true;
```

`SidebarFooterActions` 改用 `ENABLE_LINGMIAO_USAGE`，`RunningView` 改用 `ENABLE_AGENT_USAGE_INSIGHTS`。

## 6. 错误与边界

### 6.1 错误分类

| 来源 | 后端返回字符串 | 前端表现 |
|------|---------------|---------|
| `lingmiao.json` 不存在 / api_key 空 | `"请先在灵妙设置中填入 API Key"` | 错误态 + "打开灵妙设置"按钮 |
| login 401 KEY_INVALID | `"API Key 无效或已过期"` | 同上 |
| login 5xx / 网络失败 | `"无法连接到灵妙服务器: <reqwest 原文>"` | 错误态 + "重试" |
| 登录后 quota 仍 401 | `"会话已失效，请重新打开"` | 错误态 + "重试" |
| 5 秒登录冷却命中 | `"登录请求过于频繁，请稍后重试"` | 错误态 + 倒计时 |
| cookie 注入失败 | `injected=false, fallbackReason=...` | popover 不受影响；panel 显示降级 Banner |
| iframe 加载失败 | onError 触发 | iframe 旁"页面加载失败 + 重试" |

### 6.2 关键边界

- **文件读取并发**：`read_api_key` 不与 `save_lingmiao_credentials` 共享锁。极端情况下读旧 key 最多导致一次 KEY_INVALID，可接受。
- **cookie 单飞**：`SESSION` 是 `tokio::sync::Mutex`，多并发命令排队但只登一次。
- **持锁不做 I/O**：double-checked 模式（详见 §4.2）。
- **401 重试只一次**：`call_authed_get` 收 401/403 → 清 SESSION → 重登 → 重发；仍失败则透传错误。
- **iframe 跨源 contentWindow**：访问 `.location.href` 会抛 SecurityError，catch 后视为"已在目标域，登录态正常"。
- **保活机制**：`mountedTools.add("my-usage")` 在用户首次点按钮才发生。冷启动不挂 iframe。

### 6.3 AGENTS.md 防劣化对齐

- HTTP 用 reqwest async，无需 spawn_blocking ✓
- 文件读取 tokio::fs，不阻塞主线程 ✓
- 持锁期间不做 I/O ✓
- Tauri 命令异步且小作用域锁 ✓

## 7. 测试计划

### 7.1 Rust 单测（`#[cfg(test)] in lingmiao_usage.rs`）

- `parse_auth_cookie_basic`：从 mock Set-Cookie 头提取 `auth-token` 与 `Expires`
- `parse_auth_cookie_no_auth_token`：缺 `auth-token` 返回 Err
- `parse_auth_cookie_malformed_expires`：Expires 非法时降级"24 小时后"
- `cookie_entry_is_fresh`：`expires_at - 60s > now` 边界
- `cookie_entry_api_key_changed`：哈希不一致返回"需要重登"

不写 Rust 集成测试（依赖真接口）。

### 7.2 前端单测（Vitest）

- `usage-popover.test.tsx`：三态渲染 + 30 秒缓存（mock invoke）
- `lingmiao-usage-panel.test.tsx`：injected=true / injected=false 两条路径
- `usage-format.test.ts`：数字格式化（< 1 / ≥ 1 / null）

### 7.3 手工验证

- [ ] 冷启动 → 30s 内 popover 不重发
- [ ] 删除 api_key → 提示"请填入 API Key"
- [ ] 错误 key → 提示 "API Key 无效或已过期"
- [ ] 断网 → 提示 + 重试
- [ ] 主区 cookie 注入成功 → 直进 my-usage（不闪登录页）
- [ ] 主区 cookie 注入失败 → Banner + login 页 + 复制按钮（如做了 §5.4 方案 A）
- [ ] popover "查看完整页面 →" → popover 关闭 + 主区切到 my-usage
- [ ] 切走再切回 → iframe 不重载
- [ ] Windows：popover 出现，旧 RunningView 角标不出现

## 8. 实施顺序（plan 阶段细化）

强制第一步：**cookie 注入 spike**（30 行最小验证）。

- spike 通过 → 走主路径
- spike 失败 → `inject_cookie_to_webview` 永远 `Err`，主区 panel 走降级；popover 独立可上线

popover 不依赖 spike，可优先合入。

## 9. 风险与回滚

| 风险 | 影响 | 缓解 |
|------|------|------|
| Tauri 2 不允许跨域 HttpOnly cookie 注入 | 主区面板无法自动登录 | 降级到首次手动登录，webview 自带 cookie 持久化 |
| 平台改字段名 | 字段反序列化失败 | `LingmiaoQuotaRaw` 用 `#[serde(flatten)] extra`，非核心字段用 Option |
| 平台改登录协议 | 全部失效 | 后端返回错误字符串透传到前端，让用户走主区降级模式手动登录 |
| 货币实际不是 USD | 数值显示单位错 | 等用户报告，加汇率字段 |

回滚方案：保留原 `UsagePopover` 文件备份（git 历史即可），新文件可独立删除回退。
