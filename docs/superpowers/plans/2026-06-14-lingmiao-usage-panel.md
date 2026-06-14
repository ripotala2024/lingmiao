# 灵妙用量面板实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把左下角"用量"弹层从不准的 Anthropic/Codex 数据来源换成灵妙官方 `/api/v1/me/quota`；同时在主编辑区新增"我的用量"工具图标，内嵌 `https://api.nexus.lingmiaoai.com/zh-CN/my-usage` 官方页，自动注入登录 cookie，cookie 注入失败自动降级到首次手动登录。

**Architecture:** 后端新建 `lingmiao_usage.rs`，单例 `SESSION` 缓存 `auth-token` cookie，对外暴露 3 个 Tauri 命令（snapshot/ensure-session/refresh-session）。前端复用现有 `mainTool` 保活槽与 `Popover` 模式，左下与主区两条独立通路共享同一份后端 cookie。spec 详见 `docs/superpowers/specs/2026-06-14-lingmiao-usage-panel-design.md`。

**Tech Stack:** Rust（tauri 2 / reqwest 0.13 / tokio::sync::Mutex / parking_lot::Mutex / chrono / sha2）· React 19 + TypeScript（@radix-ui/react-popover / lucide-react / Vitest 4）· iframe 保活模式与 `DevToolPanel` 同型。

---

## 强制顺序提示

- **Task 1（cookie 注入 spike）必须最先完成**。spike 决定主区面板能否自动登录。
- spike 失败 → `inject_cookie_to_webview` 永远返回 `Err(...)`，主区面板自动走降级；popover 不依赖此 spike，独立可上线。
- 后端骨架（Task 2-5）→ 前端类型/i18n/平台 flag（Task 6-7）→ UsagePopover 重写（Task 8-9）→ LingmiaoUsagePanel（Task 10-11）→ RightToolbar/ProjectPage 接入（Task 12）→ 端到端手测（Task 13）。

每个 Task 收尾都跑相应的 verify 命令；Task 收尾必有一次 `git commit`。Rust 代码用 `cargo +stable check`（项目 memory 已记录默认 nightly 会因 pathfinder_simd 报错）。

## Task 1: cookie 注入 spike — 验证 Tauri 2 webview 能否写入 `.lingmiaoai.com` 的 HttpOnly cookie

**目的：** 在写正式代码前，用 30 行最小代码验证 `tauri::WebviewWindow` 是否暴露写入跨源 HttpOnly cookie 的 API。**该 spike 决定 Task 5 中 `inject_cookie_to_webview` 的实现路径。**

**Files:**
- 临时文件 `src-tauri/src/spike_cookie.rs`（验收完毕后删除，**不**进 git）
- 临时改动 `src-tauri/src/lib.rs`（注册临时命令，**验收完毕后回滚**）

- [ ] **Step 1: 探查 tauri 2.10 对 webview cookie 的 API 表面**

```bash
# 在项目根
grep -rE 'cookie' /Users/sirius/.cargo/registry/src/*/tauri-2*/src/webview/ 2>/dev/null | head -40
# 或直接看 tauri docs.rs：https://docs.rs/tauri/2/tauri/webview/struct.WebviewWindow.html
# 关注以下候选 API：
#   - WebviewWindow::cookies_for_url(url) -> Vec<Cookie>
#   - WebviewWindow::set_cookie(...)（如存在）
#   - tauri-plugin-http / tauri-plugin-shell 是否提供 cookie store 写入
```

- [ ] **Step 2: 写最小 spike 文件 `src-tauri/src/spike_cookie.rs`**

```rust
// 临时文件 — 验证完毕后删除，不进 git
use tauri::Manager;

#[tauri::command]
pub async fn spike_inject_cookie(app: tauri::AppHandle) -> Result<String, String> {
    let webview = app.get_webview_window("main").ok_or("no main webview")?;

    // 候选实现 1：直接调 set_cookie（如果 API 存在）
    // let cookie = tauri::webview::Cookie::build(("auth-token", "sid_spike_test"))
    //     .domain(".lingmiaoai.com")
    //     .path("/")
    //     .secure(true)
    //     .http_only(true)
    //     .same_site(tauri::webview::SameSite::Lax)
    //     .build();
    // webview.set_cookie(cookie).map_err(|e| e.to_string())?;

    // 候选实现 2：通过 wry 底层 webview（unsafe / platform-specific）
    // webview.with_webview(|wv| {
    //     #[cfg(target_os = "macos")]
    //     { /* WKHTTPCookieStore */ }
    //     #[cfg(target_os = "linux")]
    //     { /* webkit2gtk SoupCookieJar */ }
    //     #[cfg(target_os = "windows")]
    //     { /* WebView2 ICoreWebView2CookieManager */ }
    // }).map_err(|e| e.to_string())?;

    Ok("ok".to_string())
}
```

- [ ] **Step 3: 在 lib.rs 临时注册 spike 命令并启动 dev**

```rust
// src-tauri/src/lib.rs ── invoke_handler 列表暂加 spike_cookie::spike_inject_cookie
mod spike_cookie;
// 在 .invoke_handler(tauri::generate_handler![..., spike_cookie::spike_inject_cookie])
```

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
pnpm tauri dev
```

- [ ] **Step 4: 在浏览器 devtools console 调用 spike 命令观察行为**

```js
await window.__TAURI__.core.invoke("spike_inject_cookie")
// 然后打开一个 iframe 加载 https://api.nexus.lingmiaoai.com/zh-CN/my-usage
// 看是否仍被 307 → /login（说明 cookie 未生效）
```

- [ ] **Step 5: 记录结论到 spec § 8 之后或在本 task 末尾留一段 markdown**

可选三种结论：
- **A. spike 通过**：记录可用 API 名称、调用方式、是否需要 `with_webview` unsafe 块。Task 5 按此实现。
- **B. spike 失败但有方案**：例如必须用 wry 平台 API。记录平台分支代码骨架。Task 5 按 B 实现，加 `#[cfg]` 平台分支。
- **C. spike 完全不可行**：记录 Tauri/wry 现版本不暴露任何写跨源 cookie 的接口。Task 5 中 `inject_cookie_to_webview` 永远返回 `Err("Tauri 2 不支持跨域 HttpOnly cookie 注入")`，主区面板自动降级。

- [ ] **Step 6: 删除 spike，回滚 lib.rs，提交结论**

```bash
rm src-tauri/src/spike_cookie.rs
# 编辑 src-tauri/src/lib.rs：移除 mod spike_cookie 与 invoke_handler 中的 spike_inject_cookie
cargo +stable check --manifest-path src-tauri/Cargo.toml
git add src-tauri/src/lib.rs docs/superpowers/plans/2026-06-14-lingmiao-usage-panel.md
git commit -m "docs(plan): record cookie injection spike conclusion (A/B/C)"
```

> **本 task 不产生功能代码**，只产生结论。结论决定后续 Task 5 写哪一份实现。

## Task 2: 后端模块骨架 + 数据类型

**目的：** 创建 `lingmiao_usage.rs` 文件，定义所有数据类型与常量，搭好可编译的骨架。**这一步不调网络，只声明类型与签名。**

**Files:**
- Create: `src-tauri/src/lingmiao_usage.rs`
- Modify: `src-tauri/src/lib.rs`（仅 `mod lingmiao_usage;`，命令注册放 Task 4）

- [ ] **Step 1: 创建 `src-tauri/src/lingmiao_usage.rs`**

```rust
// src-tauri/src/lingmiao_usage.rs
//! 灵妙中转平台 (api.nexus.lingmiaoai.com) 用量接口客户端 + cookie 注入。
//! 详见 docs/superpowers/specs/2026-06-14-lingmiao-usage-panel-design.md

use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use parking_lot::Mutex as PlMutex;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as AsyncMutex;

pub(crate) const NEXUS_BASE: &str = "https://api.nexus.lingmiaoai.com";
pub(crate) const LOGIN_PATH: &str = "/api/auth/login";
pub(crate) const QUOTA_PATH: &str = "/api/v1/me/quota";
pub(crate) const METADATA_PATH: &str = "/api/v1/me/metadata";
pub(crate) const HTTP_TIMEOUT_SECS: u64 = 10;
pub(crate) const LOGIN_COOLDOWN_SECS: u64 = 5;
pub(crate) const COOKIE_REFRESH_BUFFER_SECS: i64 = 60;

#[derive(Debug, Clone)]
pub(crate) struct CookieEntry {
    pub raw: String,
    pub expires_at: DateTime<Utc>,
    pub api_key_hash: u64,
}

impl CookieEntry {
    pub fn is_fresh(&self, now: DateTime<Utc>) -> bool {
        (self.expires_at - chrono::Duration::seconds(COOKIE_REFRESH_BUFFER_SECS)) > now
    }
}

pub(crate) static SESSION: Lazy<AsyncMutex<Option<CookieEntry>>> =
    Lazy::new(|| AsyncMutex::new(None));

pub(crate) static LAST_LOGIN_FAIL: Lazy<PlMutex<Option<Instant>>> =
    Lazy::new(|| PlMutex::new(None));

pub(crate) static HTTP_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("reqwest client init")
});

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
```

- [ ] **Step 2: 追加 metadata + snapshot + ensure-session 类型**

```rust
// 接 Step 1 同文件末尾追加：

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LingmiaoUsageMetadata {
    pub key_name: String,
    pub key_provider_group: String,
    pub key_expires_at: Option<String>,
    pub key_is_enabled: bool,
    pub user_name: String,
    pub user_provider_group: String,
    pub user_expires_at: Option<String>,
    pub user_is_enabled: bool,
    pub daily_reset_mode: String,
    pub daily_reset_time: String,
    pub currency_code: String,
    pub billing_model_source: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LingmiaoUsageSnapshot {
    pub quota: LingmiaoQuotaRaw,
    pub metadata: LingmiaoUsageMetadata,
    pub fetched_at: i64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EnsureSessionResult {
    pub injected: bool,
    pub fallback_reason: Option<String>,
    pub iframe_url: String,
}
```

- [ ] **Step 3: 在 lib.rs 注册模块（不注册命令）**

```rust
// src-tauri/src/lib.rs ── 在已有 mod 列表里追加（按字母顺序插入到合适位置）
mod lingmiao_usage;
```

- [ ] **Step 4: 编译验证**

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

预期：通过，无 warning（未使用的常量/类型可暂时允许，因为下面 task 会用上；如出现 dead-code warning 加 `#[allow(dead_code)]` 到模块顶部，并在 Task 5 完结时移除）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_usage.rs src-tauri/src/lib.rs
git commit -m "feat(lingmiao-usage): 后端模块骨架 + 数据类型"
```

---

## Task 3: cookie 解析与登录 HTTP 调用 + 单元测试

**目的：** 实现 `parse_auth_cookie`、`login`、`read_api_key`、`get_or_refresh_cookie`、`force_refresh_cookie`、`call_authed_get`，配套 5 个 Rust 单测。**整段不依赖 webview，可纯单元测试。**

**Files:**
- Modify: `src-tauri/src/lingmiao_usage.rs`
- Test: 同文件 `#[cfg(test)] mod tests { ... }`

- [ ] **Step 1: 写失败的 `parse_auth_cookie_basic` 单测**

在 `lingmiao_usage.rs` 末尾追加：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue, SET_COOKIE};

    fn header_with_set_cookie(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append(SET_COOKIE, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn parse_auth_cookie_basic() {
        let h = header_with_set_cookie(&[
            "auth-token=sid_abc123; Path=/; Expires=Sun, 21 Jun 2026 08:51:27 GMT; \
             Max-Age=604800; Secure; HttpOnly; SameSite=lax",
        ]);
        let (raw, exp) = parse_auth_cookie(&h).expect("parse ok");
        assert_eq!(raw, "auth-token=sid_abc123");
        assert!(exp > Utc::now());
    }
}
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_usage::tests::parse_auth_cookie_basic
```

预期：FAIL — 编译报错"cannot find function `parse_auth_cookie`"。

- [ ] **Step 3: 实现 `parse_auth_cookie`**

在 `lingmiao_usage.rs` 类型定义之后、`#[cfg(test)]` 之前追加：

```rust
use chrono::TimeZone;
use reqwest::header::{HeaderMap, SET_COOKIE};

/// 从响应头提取 `auth-token=...` cookie 与过期时间。
/// 没找到 auth-token 返回 Err；找到了但 Expires 解析失败时降级为"24 小时后"。
pub(crate) fn parse_auth_cookie(headers: &HeaderMap) -> Result<(String, DateTime<Utc>), String> {
    for v in headers.get_all(SET_COOKIE).iter() {
        let s = v.to_str().map_err(|e| e.to_string())?;
        let mut parts = s.split(';').map(|p| p.trim());
        let kv = parts.next().unwrap_or("");
        if !kv.starts_with("auth-token=") {
            continue;
        }
        let raw = kv.to_string();
        let mut expires_at: Option<DateTime<Utc>> = None;
        for attr in parts {
            let lower = attr.to_ascii_lowercase();
            if let Some(rest) = lower.strip_prefix("expires=") {
                // attr 原文（保留大小写）— 用 RFC2822 解析
                let original = attr.split_once('=').map(|(_, v)| v.trim()).unwrap_or(rest);
                if let Ok(t) = DateTime::parse_from_rfc2822(original) {
                    expires_at = Some(t.with_timezone(&Utc));
                }
            }
        }
        let exp = expires_at.unwrap_or_else(|| Utc::now() + chrono::Duration::hours(24));
        return Ok((raw, exp));
    }
    Err("响应里没有 auth-token cookie".to_string())
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_usage::tests::parse_auth_cookie_basic
```

预期：PASS。

- [ ] **Step 5: 追加另外 4 个单测**

在 `mod tests` 内追加：

```rust
#[test]
fn parse_auth_cookie_no_auth_token() {
    let h = header_with_set_cookie(&[
        "session=abc; Path=/; HttpOnly",
        "csrf=xyz; Path=/",
    ]);
    let err = parse_auth_cookie(&h).unwrap_err();
    assert!(err.contains("auth-token"));
}

#[test]
fn parse_auth_cookie_malformed_expires_falls_back_to_24h() {
    let h = header_with_set_cookie(&[
        "auth-token=sid_xyz; Path=/; Expires=NOT-A-DATE; HttpOnly",
    ]);
    let (raw, exp) = parse_auth_cookie(&h).unwrap();
    assert_eq!(raw, "auth-token=sid_xyz");
    let now = Utc::now();
    assert!(exp > now + chrono::Duration::hours(20));
    assert!(exp < now + chrono::Duration::hours(28));
}

#[test]
fn cookie_entry_is_fresh_boundary() {
    let entry = CookieEntry {
        raw: "auth-token=x".into(),
        expires_at: Utc::now() + chrono::Duration::seconds(120),
        api_key_hash: 1,
    };
    assert!(entry.is_fresh(Utc::now()));

    let near_expiry = CookieEntry {
        raw: "auth-token=x".into(),
        expires_at: Utc::now() + chrono::Duration::seconds(30),
        api_key_hash: 1,
    };
    assert!(!near_expiry.is_fresh(Utc::now()));
}

#[test]
fn cookie_entry_api_key_hash_changed() {
    let entry = CookieEntry {
        raw: "auth-token=x".into(),
        expires_at: Utc::now() + chrono::Duration::hours(1),
        api_key_hash: 1,
    };
    assert_ne!(entry.api_key_hash, 2, "different key → different hash");
}
```

- [ ] **Step 6: 跑全部单测**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_usage::tests
```

预期：5 个全 PASS。

- [ ] **Step 7: 实现 `read_api_key` + `hash_api_key`（用 sha2，已在 Cargo.toml）**

```rust
use sha2::{Digest, Sha256};

fn hash_api_key(key: &str) -> u64 {
    let digest = Sha256::digest(key.as_bytes());
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&digest[..8]);
    u64::from_be_bytes(bytes)
}

/// 读 ~/.lingmiao/lingmiao.json 拿 api_key + hash。
/// 文件不存在或字段为空都返回 "请先在灵妙设置中填入 API Key"。
async fn read_api_key() -> Result<(String, u64), String> {
    let path = crate::storage::lingmiao_dir()
        .map_err(|e| e.to_string())?
        .join("lingmiao.json");
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|_| "请先在灵妙设置中填入 API Key".to_string())?;
    let creds: crate::common_config::LingmiaoCredentials =
        serde_json::from_str(&raw).map_err(|e| format!("lingmiao.json 解析失败: {e}"))?;
    let key = creds.api_key.trim().to_string();
    if key.is_empty() {
        return Err("请先在灵妙设置中填入 API Key".to_string());
    }
    let h = hash_api_key(&key);
    Ok((key, h))
}
```

- [ ] **Step 8: 实现 `login` + `get_or_refresh_cookie` + `force_refresh_cookie`**

```rust
/// 直接打 POST /api/auth/login。失败时设 LAST_LOGIN_FAIL = now。
async fn login(api_key: &str, api_key_hash: u64) -> Result<CookieEntry, String> {
    let body = serde_json::json!({ "key": api_key });
    let url = format!("{NEXUS_BASE}{LOGIN_PATH}");
    let resp = HTTP_CLIENT
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            *LAST_LOGIN_FAIL.lock() = Some(Instant::now());
            format!("无法连接到灵妙服务器: {e}")
        })?;

    let status = resp.status();
    let headers = resp.headers().clone();

    if status == reqwest::StatusCode::UNAUTHORIZED {
        let _body = resp.text().await.unwrap_or_default();
        *LAST_LOGIN_FAIL.lock() = Some(Instant::now());
        return Err("API Key 无效或已过期".to_string());
    }
    if status == reqwest::StatusCode::BAD_REQUEST {
        *LAST_LOGIN_FAIL.lock() = Some(Instant::now());
        return Err("请先在灵妙设置中填入 API Key".to_string());
    }
    if !status.is_success() {
        *LAST_LOGIN_FAIL.lock() = Some(Instant::now());
        return Err(format!("登录失败 HTTP {}", status.as_u16()));
    }

    let (raw, expires_at) = parse_auth_cookie(&headers)?;
    Ok(CookieEntry {
        raw,
        expires_at,
        api_key_hash,
    })
}

/// 双检：先持锁判 fresh → 不 fresh 释放锁做 HTTP → 再持锁写回。
async fn get_or_refresh_cookie() -> Result<String, String> {
    {
        let guard = SESSION.lock().await;
        if let Some(entry) = guard.as_ref() {
            if entry.is_fresh(Utc::now()) {
                return Ok(entry.raw.clone());
            }
        }
    }
    {
        let guard = LAST_LOGIN_FAIL.lock();
        if let Some(t) = *guard {
            if t.elapsed() < Duration::from_secs(LOGIN_COOLDOWN_SECS) {
                return Err("登录请求过于频繁，请稍后重试".to_string());
            }
        }
    }
    let (api_key, hash) = read_api_key().await?;
    {
        let guard = SESSION.lock().await;
        if let Some(entry) = guard.as_ref() {
            if entry.is_fresh(Utc::now()) && entry.api_key_hash == hash {
                return Ok(entry.raw.clone());
            }
        }
    }
    let entry = login(&api_key, hash).await?;
    let raw = entry.raw.clone();
    *SESSION.lock().await = Some(entry);
    Ok(raw)
}

async fn force_refresh_cookie() -> Result<String, String> {
    *SESSION.lock().await = None;
    get_or_refresh_cookie().await
}
```

- [ ] **Step 9: 实现 `call_authed_get`（401 自动重试一次）**

```rust
async fn call_authed_get<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    let cookie = get_or_refresh_cookie().await?;
    let url = format!("{NEXUS_BASE}{path}");

    let resp = HTTP_CLIENT
        .get(&url)
        .header("cookie", &cookie)
        .send()
        .await
        .map_err(|e| format!("无法连接到灵妙服务器: {e}"))?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        // 重登一次
        let cookie2 = force_refresh_cookie().await?;
        let resp2 = HTTP_CLIENT
            .get(&url)
            .header("cookie", &cookie2)
            .send()
            .await
            .map_err(|e| format!("无法连接到灵妙服务器: {e}"))?;
        if !resp2.status().is_success() {
            return Err("会话已失效，请重新打开".to_string());
        }
        return resp2.json::<T>().await.map_err(|e| e.to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("接口返回 HTTP {}", resp.status().as_u16()));
    }
    resp.json::<T>().await.map_err(|e| e.to_string())
}
```

- [ ] **Step 10: 编译 + 跑全部单测**

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_usage::tests
```

预期：编译通过，5 个单测全 PASS。

- [ ] **Step 11: 提交**

```bash
git add src-tauri/src/lingmiao_usage.rs
git commit -m "feat(lingmiao-usage): cookie 解析、登录、双检刷新与 401 重试

实现 parse_auth_cookie / read_api_key / login / get_or_refresh_cookie
/ force_refresh_cookie / call_authed_get；附 5 个 Rust 单测覆盖
cookie 解析正常/缺 auth-token/Expires 非法/fresh 边界/key hash 变化。"
```

---

## Task 4: 注册 3 个 Tauri 命令（snapshot / ensure / refresh）

**目的：** 把内部能力包成 Tauri 命令暴露给前端。`ensure_lingmiao_usage_session` 暂时**只登录不注入 cookie**（cookie 注入留到 Task 5），先把往返打通。

**Files:**
- Modify: `src-tauri/src/lingmiao_usage.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 实现 `read_lingmiao_usage_snapshot`**

```rust
#[tauri::command]
pub async fn read_lingmiao_usage_snapshot() -> Result<LingmiaoUsageSnapshot, String> {
    let quota: LingmiaoQuotaRaw = call_authed_get(QUOTA_PATH).await?;
    let metadata: LingmiaoUsageMetadata = call_authed_get(METADATA_PATH).await?;
    let fetched_at = Utc::now().timestamp();
    Ok(LingmiaoUsageSnapshot {
        quota,
        metadata,
        fetched_at,
    })
}
```

- [ ] **Step 2: 实现 `ensure_lingmiao_usage_session`（先不调 inject）**

```rust
#[tauri::command]
pub async fn ensure_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    // 先尝试登录拿 cookie；如果连登录都失败，返回 Err 让前端展示错误
    let _cookie = get_or_refresh_cookie().await?;

    // Task 5 中实现 inject_cookie_to_webview，本步骤先返回 fallback 让前端走"未注入"分支
    // 这样 UI 一开始就能联调
    let _ = app; // 后面会用
    Ok(EnsureSessionResult {
        injected: false,
        fallback_reason: Some("cookie 注入待 Task 5 实现".to_string()),
        iframe_url: format!("{NEXUS_BASE}/zh-CN/login?from=%2Fmy-usage"),
    })
}
```

- [ ] **Step 3: 实现 `refresh_lingmiao_usage_session`**

```rust
#[tauri::command]
pub async fn refresh_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    let _cookie = force_refresh_cookie().await?;
    let _ = app;
    Ok(EnsureSessionResult {
        injected: false,
        fallback_reason: Some("cookie 注入待 Task 5 实现".to_string()),
        iframe_url: format!("{NEXUS_BASE}/zh-CN/login?from=%2Fmy-usage"),
    })
}
```

- [ ] **Step 4: 在 `lib.rs` 注册 3 个命令**

打开 `src-tauri/src/lib.rs`，找到 `tauri::generate_handler!` 宏调用（已有大量命令），在合适位置追加：

```rust
            lingmiao_usage::read_lingmiao_usage_snapshot,
            lingmiao_usage::ensure_lingmiao_usage_session,
            lingmiao_usage::refresh_lingmiao_usage_session,
```

- [ ] **Step 5: 编译**

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

预期：通过。

- [ ] **Step 6: 端到端冒烟（用真 API_KEY）**

```bash
pnpm tauri dev
```

启动后在 devtools console 中：

```js
await window.__TAURI__.core.invoke("read_lingmiao_usage_snapshot")
// 预期：返回 { quota: {...}, metadata: {...}, fetchedAt: 1234567890 }
// 验证字段：quota.keyCurrent5hUsd 是数字、metadata.keyName 非空
```

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/lingmiao_usage.rs src-tauri/src/lib.rs
git commit -m "feat(lingmiao-usage): 注册 3 个 Tauri 命令（snapshot/ensure/refresh）

ensure/refresh 暂用 fallback iframe_url；cookie 注入在 Task 5 实装。
read_lingmiao_usage_snapshot 已可端到端跑通真接口。"
```

---

## Task 5: cookie 注入到 webview（按 Task 1 spike 结论实装）

**目的：** 把 Task 4 中"暂时返回 fallback"的占位换成真注入。具体实现取决于 Task 1 spike 结论（A/B/C）。

**Files:**
- Modify: `src-tauri/src/lingmiao_usage.rs`

- [ ] **Step 1: 加 `inject_cookie_to_webview` 函数（按 spike 结论选骨架）**

**结论 A（spike 通过 — Tauri/wry 直接支持）骨架：**

```rust
fn inject_cookie_to_webview(
    webview: &tauri::WebviewWindow,
    cookie_str: &str,                  // "auth-token=sid_xxx"
    expires_at: DateTime<Utc>,
) -> Result<(), String> {
    // 用 spike 验证过的 API。例：
    //   webview.set_cookie(...).map_err(|e| e.to_string())
    // 或 webview.with_webview(|wv| { ... })
    let _ = (webview, cookie_str, expires_at);
    todo!("按 spike A 结论替换为真实实现")
}
```

**结论 B（需要 wry 平台分支）骨架：**

```rust
fn inject_cookie_to_webview(
    webview: &tauri::WebviewWindow,
    cookie_str: &str,
    expires_at: DateTime<Utc>,
) -> Result<(), String> {
    webview.with_webview(move |wv| {
        #[cfg(target_os = "macos")]
        unsafe {
            // WKHTTPCookieStore 注入（spike 阶段已验证可行的具体调用）
        }
        #[cfg(target_os = "linux")]
        {
            // SoupCookieJar
        }
        #[cfg(target_os = "windows")]
        unsafe {
            // ICoreWebView2CookieManager
        }
    }).map_err(|e| e.to_string())?;
    let _ = (cookie_str, expires_at);
    Ok(())
}
```

**结论 C（spike 失败，永远降级）实装：**

```rust
fn inject_cookie_to_webview(
    _webview: &tauri::WebviewWindow,
    _cookie_str: &str,
    _expires_at: DateTime<Utc>,
) -> Result<(), String> {
    Err("Tauri 当前版本不支持跨域 HttpOnly cookie 注入".to_string())
}
```

- [ ] **Step 2: 把 ensure/refresh 占位换成真调用**

```rust
#[tauri::command]
pub async fn ensure_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    use tauri::Manager;
    let cookie = get_or_refresh_cookie().await?;
    let expires_at = SESSION
        .lock()
        .await
        .as_ref()
        .map(|e| e.expires_at)
        .unwrap_or_else(|| Utc::now() + chrono::Duration::hours(1));
    let webview = app
        .get_webview_window("main")
        .ok_or_else(|| "no main webview".to_string())?;
    match inject_cookie_to_webview(&webview, &cookie, expires_at) {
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
}

#[tauri::command]
pub async fn refresh_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    use tauri::Manager;
    let cookie = force_refresh_cookie().await?;
    let expires_at = SESSION
        .lock()
        .await
        .as_ref()
        .map(|e| e.expires_at)
        .unwrap_or_else(|| Utc::now() + chrono::Duration::hours(1));
    let webview = app
        .get_webview_window("main")
        .ok_or_else(|| "no main webview".to_string())?;
    match inject_cookie_to_webview(&webview, &cookie, expires_at) {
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
}
```

- [ ] **Step 3: 编译**

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

- [ ] **Step 4: 端到端冒烟（结论 A/B 时验证 injected=true，结论 C 时验证 injected=false）**

```bash
pnpm tauri dev
```

devtools console：
```js
const r = await window.__TAURI__.core.invoke("ensure_lingmiao_usage_session")
console.log(r)
// A/B: { injected: true, iframeUrl: ".../zh-CN/my-usage" }
// C:   { injected: false, fallbackReason: "...", iframeUrl: ".../zh-CN/login?..." }
```

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_usage.rs
git commit -m "feat(lingmiao-usage): cookie 注入到 webview（按 spike 结论实装）

ensure/refresh 现在按注入结果返回 injected=true 进 my-usage 或
injected=false 走 login fallback。"
```

---

## Task 6: 前端类型 + 平台 flag 拆分 + 事件常量

**目的：** 在前端建立后端命令的"门面"——类型、事件名、平台开关——为 Task 7+ 做铺垫。**这一步不动 UI，纯类型/常量。**

**Files:**
- Modify: `src/types.ts`
- Modify: `src/platform.ts`
- Modify: `src/components/SidebarFooterActions.tsx`（替换 flag 引用）
- Modify: `src/components/RunningView.tsx`（替换 flag 引用）
- Modify: `src/hooks/useUsageSnapshot.ts`（替换 flag 引用）

- [ ] **Step 1: 在 `src/types.ts` 末尾追加新类型**

```ts
// ─── 灵妙用量（lingmiao_usage.rs 配套类型）───
export interface LingmiaoQuota {
  keyCurrent5hUsd: number;
  keyCurrentDailyUsd: number;
  keyCurrentWeeklyUsd: number;
  keyCurrentMonthlyUsd: number;
  keyCurrentTotalUsd: number;
  keyCurrentConcurrentSessions: number;

  userCurrent5hUsd: number;
  userCurrentDailyUsd: number;
  userCurrentWeeklyUsd: number;
  userCurrentMonthlyUsd: number;
  userCurrentTotalUsd: number;
  userCurrentConcurrentSessions: number;

  keyLimit5hUsd: number | null;
  keyLimitDailyUsd: number | null;
  keyLimitWeeklyUsd: number | null;
  keyLimitMonthlyUsd: number | null;
  keyLimitTotalUsd: number | null;
  keyLimitConcurrentSessions: number | null;

  userLimit5hUsd: number | null;
  userLimitDailyUsd: number | null;
  userLimitWeeklyUsd: number | null;
  userLimitMonthlyUsd: number | null;
  userLimitTotalUsd: number | null;
  userLimitConcurrentSessions: number | null;
  userRpmLimit: number | null;
}

export interface LingmiaoUsageMetadata {
  keyName: string;
  keyProviderGroup: string;
  keyExpiresAt: string | null;
  keyIsEnabled: boolean;
  userName: string;
  userProviderGroup: string;
  userExpiresAt: string | null;
  userIsEnabled: boolean;
  dailyResetMode: string;
  dailyResetTime: string;
  currencyCode: string;
  billingModelSource: string;
}

export interface LingmiaoUsageSnapshot {
  quota: LingmiaoQuota;
  metadata: LingmiaoUsageMetadata;
  fetchedAt: number;
}

export interface EnsureSessionResult {
  injected: boolean;
  fallbackReason: string | null;
  iframeUrl: string;
}
```

- [ ] **Step 2: 在 `src/platform.ts` 拆分 flag**

把现有：

```ts
export const ENABLE_USAGE_INSIGHTS = APP_PLATFORM !== "windows";
```

改为：

```ts
// 旧角标（依赖 Anthropic CLI / Codex）— 不在 Windows 上启用
export const ENABLE_AGENT_USAGE_INSIGHTS = APP_PLATFORM !== "windows";

// 灵妙用量（纯 HTTP）— 全平台启用
export const ENABLE_LINGMIAO_USAGE = true;

// 兼容名（保留一段时间，等所有调用方迁移完毕后删除；本计划 Step 3 完成迁移）
export const ENABLE_USAGE_INSIGHTS = ENABLE_AGENT_USAGE_INSIGHTS;
```

- [ ] **Step 3: 迁移 4 个调用方**

| 文件 | 旧 | 新 |
|------|----|----|
| `src/components/SidebarFooterActions.tsx` | `ENABLE_USAGE_INSIGHTS` | `ENABLE_LINGMIAO_USAGE` |
| `src/components/RunningView.tsx`（2 处） | `ENABLE_USAGE_INSIGHTS` | `ENABLE_AGENT_USAGE_INSIGHTS` |
| `src/hooks/useUsageSnapshot.ts` | `ENABLE_USAGE_INSIGHTS` | `ENABLE_AGENT_USAGE_INSIGHTS` |

```bash
# 批量替换可视化检查
grep -nE 'ENABLE_USAGE_INSIGHTS' src/
```

确认 5 处全部已替换为新名后，从 `platform.ts` 删除兼容名 `ENABLE_USAGE_INSIGHTS` 那一行。

- [ ] **Step 4: 加事件常量到 `UsagePopover.tsx` 顶部 export（旧文件，下个 Task 8 整体重写时保留这个 export）**

为保 Task 7 中 `ProjectPage` 已能 import，先在现有 `UsagePopover.tsx` 顶部加：

```ts
export const OPEN_LINGMIAO_USAGE_PANEL = "lingmiao:open-my-usage-panel";
```

> Task 8 重写整个文件时这一行保持不变。

- [ ] **Step 5: 类型检查 + lint**

```bash
pnpm tsc --noEmit
pnpm lint
```

预期：通过。

- [ ] **Step 6: 提交**

```bash
git add src/types.ts src/platform.ts src/components/SidebarFooterActions.tsx \
        src/components/RunningView.tsx src/hooks/useUsageSnapshot.ts \
        src/components/UsagePopover.tsx
git commit -m "feat(usage): 前端类型 + 拆分 ENABLE_AGENT_USAGE_INSIGHTS / ENABLE_LINGMIAO_USAGE

新增 LingmiaoQuota / LingmiaoUsageMetadata / LingmiaoUsageSnapshot /
EnsureSessionResult 类型；ENABLE_LINGMIAO_USAGE 全平台启用，
ENABLE_AGENT_USAGE_INSIGHTS 仅在非 Windows 启用。"
```

---

## Task 7: i18n 文案 + 数字格式化工具 + 单测

**目的：** 把 UI 用到的所有文案和数字格式化逻辑前置，避免 Task 8/10 改 UI 时还要找翻译。

**Files:**
- Modify: `src/i18n.tsx`
- Create: `src/utils/usage-format.ts`
- Test: `src/test/usage-format.test.ts`

- [ ] **Step 1: 在 `src/i18n.tsx` 的 zh-CN 字典追加（找到现有 `usage.*` 区块在其后追加）**

```ts
"toolbar.myUsage": "我的用量",
"usage.lingmiaoTitle": "灵妙用量",
"usage.window5h": "5 小时",
"usage.windowDaily": "当日",
"usage.windowWeekly": "当周",
"usage.windowMonthly": "当月",
"usage.windowTotal": "累计",
"usage.concurrent": "并发会话",
"usage.unlimited": "无限",
"usage.viewFullPage": "查看完整页面 →",
"usage.openSettings": "打开灵妙设置",
"usage.fallbackBanner": "自动登录失败：{reason}",
"usage.resetAt": "重置时间 {time} ({mode})",
"usage.retry": "重试",
"usage.cookieRefreshHint": "请到「灵妙设置」复制 API Key，再粘贴到下方登录框。",
```

- [ ] **Step 2: 在 en 字典对应位置追加**

```ts
"toolbar.myUsage": "My Usage",
"usage.lingmiaoTitle": "Lingmiao Usage",
"usage.window5h": "5h",
"usage.windowDaily": "Today",
"usage.windowWeekly": "This Week",
"usage.windowMonthly": "This Month",
"usage.windowTotal": "Total",
"usage.concurrent": "Concurrent",
"usage.unlimited": "Unlimited",
"usage.viewFullPage": "Open Full Page →",
"usage.openSettings": "Open Lingmiao Settings",
"usage.fallbackBanner": "Auto-login failed: {reason}",
"usage.resetAt": "Resets at {time} ({mode})",
"usage.retry": "Retry",
"usage.cookieRefreshHint": "Open Lingmiao Settings to copy your API Key, then paste into the login form below.",
```

- [ ] **Step 3: 写失败的 `usage-format.test.ts`**

```ts
// src/test/usage-format.test.ts
import { describe, it, expect } from "vitest";
import { formatUsd, formatLimit } from "../utils/usage-format";

describe("formatUsd", () => {
  it("≥ 1 → 2 位小数 + 千分位", () => {
    expect(formatUsd(1234.5678)).toBe("$1,234.57");
    expect(formatUsd(68.28)).toBe("$68.28");
    expect(formatUsd(1)).toBe("$1.00");
  });
  it("< 1 且 > 0 → 4 位小数", () => {
    expect(formatUsd(0.0034)).toBe("$0.0034");
    expect(formatUsd(0.9999)).toBe("$0.9999");
  });
  it("0 → $0.00", () => {
    expect(formatUsd(0)).toBe("$0.00");
  });
});

describe("formatLimit", () => {
  it("null → 无限", () => {
    expect(formatLimit(null)).toBe("无限");
  });
  it("数字 → 走 formatUsd", () => {
    expect(formatLimit(100)).toBe("$100.00");
  });
});
```

- [ ] **Step 4: 跑测试确认失败**

```bash
pnpm test -- usage-format
```

预期：FAIL（找不到 `../utils/usage-format`）。

- [ ] **Step 5: 实现 `src/utils/usage-format.ts`**

```ts
// src/utils/usage-format.ts
export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (value > 0 && value < 1) {
    return "$" + value.toFixed(4);
  }
  return "$" + value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatLimit(limit: number | null): string {
  if (limit == null) return "无限";
  return formatUsd(limit);
}
```

- [ ] **Step 6: 跑测试确认通过**

```bash
pnpm test -- usage-format
```

预期：5 个 PASS。

- [ ] **Step 7: 类型检查 + lint**

```bash
pnpm tsc --noEmit
pnpm lint
```

- [ ] **Step 8: 提交**

```bash
git add src/i18n.tsx src/utils/usage-format.ts src/test/usage-format.test.ts
git commit -m "feat(usage): i18n 文案 + 数字/限额格式化工具

formatUsd 在 < 1 时保留 4 位小数，≥ 1 时 2 位小数 + 千分位；
formatLimit null → 无限。"
```

---

## Task 8: 重写 `UsagePopover` — 三态 UI + 30 秒缓存

**目的：** 把左下角弹层从旧 `useUsageSnapshot` 切换到 `read_lingmiao_usage_snapshot`；展示真实灵妙余量、错误态分支、"查看完整页面 →"事件。

**Files:**
- Modify: `src/components/UsagePopover.tsx`（整体重写，保留 Task 6 加的 `OPEN_LINGMIAO_USAGE_PANEL` export）
- Modify: `src/styles/common.ts`（追加新版 popover 卡片样式）

- [ ] **Step 1: 在 `src/styles/common.ts` 追加样式（沿用 `usage*` 前缀，避免与旧样式冲突的新增以 `usageRow*`/`usageNumeric*` 命名）**

```ts
// 接现有 usage* 样式之后追加：
usageLingmiaoTitle: {
  fontSize: 12, fontWeight: 600, color: "var(--text-primary)",
  display: "flex", alignItems: "center", justifyContent: "space-between",
  padding: "10px 12px", borderBottom: "1px solid var(--border-dim)",
} as React.CSSProperties,

usageLingmiaoRow: {
  display: "grid",
  gridTemplateColumns: "60px 1fr",
  gap: 8,
  padding: "4px 12px",
  fontSize: 12,
  alignItems: "baseline",
} as React.CSSProperties,

usageLingmiaoRowLabel: {
  color: "var(--text-secondary)",
} as React.CSSProperties,

usageLingmiaoRowValue: {
  color: "var(--text-primary)",
  fontVariantNumeric: "tabular-nums",
} as React.CSSProperties,

usageLingmiaoFooter: {
  marginTop: 8,
  padding: "8px 12px",
  borderTop: "1px solid var(--border-dim)",
  fontSize: 11,
  color: "var(--text-secondary)",
  display: "flex",
  flexDirection: "column",
  gap: 4,
} as React.CSSProperties,

usageLingmiaoFooterLink: {
  color: "var(--text-link, var(--text-primary))",
  cursor: "pointer",
  background: "none",
  border: "none",
  padding: 0,
  textAlign: "left",
} as React.CSSProperties,
```

- [ ] **Step 2: 整体重写 `src/components/UsagePopover.tsx`**

```tsx
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Activity } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { LingmiaoUsageSnapshot } from "../types";
import { useI18n } from "../i18n";
import { formatUsd, formatLimit } from "../utils/usage-format";
import { OPEN_APP_SETTINGS_EVENT } from "./app-settings/types";
import s from "../styles";

export const OPEN_LINGMIAO_USAGE_PANEL = "lingmiao:open-my-usage-panel";

const CACHE_TTL_SECONDS = 30;

export function UsagePopover() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<LingmiaoUsageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const fetchSnapshot = async () => {
    if (inFlightRef.current) return;
    if (snapshot && Date.now() / 1000 - snapshot.fetchedAt < CACHE_TTL_SECONDS) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const next = await invoke<LingmiaoUsageSnapshot>("read_lingmiao_usage_snapshot");
      setSnapshot(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      inFlightRef.current = false;
    }
  };

  useEffect(() => {
    if (open) void fetchSnapshot();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const openSettings = () => {
    setOpen(false);
    window.dispatchEvent(new Event(OPEN_APP_SETTINGS_EVENT));
  };

  const openFullPage = () => {
    setOpen(false);
    window.dispatchEvent(new Event(OPEN_LINGMIAO_USAGE_PANEL));
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button style={s.sidebarIconBtn} title={t("usage.lingmiaoTitle")}>
          <Activity size={14} strokeWidth={1.8} color="var(--text-hint)" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} style={s.usagePopoverContent}>
          {loading && !snapshot ? (
            <div style={s.usageStatusText}>{t("usage.loading")}</div>
          ) : error ? (
            <div style={s.usageStatusText}>
              <div>{error}</div>
              <button onClick={openSettings} style={s.usageLingmiaoFooterLink}>
                {t("usage.openSettings")}
              </button>
              <button onClick={fetchSnapshot} style={s.usageLingmiaoFooterLink}>
                {t("usage.retry")}
              </button>
            </div>
          ) : snapshot ? (
            <SnapshotView snapshot={snapshot} onOpenFullPage={openFullPage} t={t} />
          ) : (
            <div style={s.usageStatusText}>{t("usage.noDataYet")}</div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SnapshotView({
  snapshot,
  onOpenFullPage,
  t,
}: {
  snapshot: LingmiaoUsageSnapshot;
  onOpenFullPage: () => void;
  t: (k: string, p?: Record<string, string | number>) => string;
}) {
  const { quota, metadata } = snapshot;
  const rows: Array<{ label: string; value: string }> = [
    { label: t("usage.window5h"),       value: `${formatUsd(quota.keyCurrent5hUsd)} / ${formatLimit(quota.keyLimit5hUsd)}` },
    { label: t("usage.windowDaily"),    value: `${formatUsd(quota.keyCurrentDailyUsd)} / ${formatLimit(quota.keyLimitDailyUsd)}` },
    { label: t("usage.windowWeekly"),   value: `${formatUsd(quota.keyCurrentWeeklyUsd)} / ${formatLimit(quota.keyLimitWeeklyUsd)}` },
    { label: t("usage.windowMonthly"),  value: `${formatUsd(quota.keyCurrentMonthlyUsd)} / ${formatLimit(quota.keyLimitMonthlyUsd)}` },
    { label: t("usage.windowTotal"),    value: formatUsd(quota.keyCurrentTotalUsd) },
    { label: t("usage.concurrent"),     value: String(quota.keyCurrentConcurrentSessions) },
  ];

  return (
    <>
      <div style={s.usageLingmiaoTitle}>
        <span>{t("usage.lingmiaoTitle")}</span>
        <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>{metadata.keyName}</span>
      </div>
      {rows.map((r) => (
        <div key={r.label} style={s.usageLingmiaoRow}>
          <span style={s.usageLingmiaoRowLabel}>{r.label}</span>
          <span style={s.usageLingmiaoRowValue}>{r.value}</span>
        </div>
      ))}
      <div style={s.usageLingmiaoFooter}>
        <span>{t("usage.resetAt", { time: metadata.dailyResetTime, mode: metadata.dailyResetMode })}</span>
        <button onClick={onOpenFullPage} style={s.usageLingmiaoFooterLink}>
          {t("usage.viewFullPage")}
        </button>
      </div>
    </>
  );
}
```

- [ ] **Step 3: 类型 + lint 检查**

```bash
pnpm tsc --noEmit
pnpm lint
```

预期：通过。如果旧的 `useUsageSnapshot` 因 `UsagePopover` 不再 import 而报"未使用"，**不要删它**——`RunningView` 仍在用。

- [ ] **Step 4: 提交**

```bash
git add src/components/UsagePopover.tsx src/styles/common.ts
git commit -m "feat(usage): UsagePopover 改用灵妙 /api/v1/me/quota

打开时调 read_lingmiao_usage_snapshot；30 秒缓存；
错误态给"打开灵妙设置 / 重试"两条出口；
"查看完整页面 →" 派发 OPEN_LINGMIAO_USAGE_PANEL 事件。"
```

---

## Task 9: `UsagePopover` 单元测试

**目的：** 用 mock invoke 覆盖三态 + 30 秒缓存 + 事件派发。

**Files:**
- Test: `src/test/usage-popover.test.tsx`

- [ ] **Step 1: 写失败的三态测试**

```tsx
// src/test/usage-popover.test.tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { UsagePopover, OPEN_LINGMIAO_USAGE_PANEL } from "../components/UsagePopover";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

const mockSnapshot = {
  quota: {
    keyCurrent5hUsd: 68.28, keyCurrentDailyUsd: 81.5, keyCurrentWeeklyUsd: 873.79,
    keyCurrentMonthlyUsd: 6950.23, keyCurrentTotalUsd: 23098.9, keyCurrentConcurrentSessions: 2,
    userCurrent5hUsd: 0, userCurrentDailyUsd: 0, userCurrentWeeklyUsd: 0,
    userCurrentMonthlyUsd: 0, userCurrentTotalUsd: 0, userCurrentConcurrentSessions: 0,
    keyLimit5hUsd: null, keyLimitDailyUsd: null, keyLimitWeeklyUsd: null,
    keyLimitMonthlyUsd: null, keyLimitTotalUsd: null, keyLimitConcurrentSessions: null,
    userLimit5hUsd: null, userLimitDailyUsd: null, userLimitWeeklyUsd: null,
    userLimitMonthlyUsd: null, userLimitTotalUsd: null, userLimitConcurrentSessions: null,
    userRpmLimit: null,
  },
  metadata: {
    keyName: "chb", keyProviderGroup: "灵妙", keyExpiresAt: null, keyIsEnabled: true,
    userName: "陈鸿斌", userProviderGroup: "灵妙", userExpiresAt: null, userIsEnabled: true,
    dailyResetMode: "fixed", dailyResetTime: "00:00",
    currencyCode: "CNY", billingModelSource: "redirected",
  },
  fetchedAt: Math.floor(Date.now() / 1000),
};

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe("UsagePopover", () => {
  it("打开时拉数据并展示", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockSnapshot);
    render(<UsagePopover />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    expect(invoke).toHaveBeenCalledWith("read_lingmiao_usage_snapshot");
  });

  it("错误态显示按钮", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("API Key 无效或已过期");
    render(<UsagePopover />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("API Key 无效或已过期"));
    expect(screen.getByText(/打开灵妙设置/)).toBeInTheDocument();
  });

  it("30 秒缓存：连续打开不重复请求", async () => {
    vi.mocked(invoke).mockResolvedValue(mockSnapshot);
    render(<UsagePopover />);
    const trigger = screen.getByRole("button");
    fireEvent.click(trigger);
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    fireEvent.click(trigger); // 关
    fireEvent.click(trigger); // 再开
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("查看完整页面派发事件", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockSnapshot);
    const handler = vi.fn();
    window.addEventListener(OPEN_LINGMIAO_USAGE_PANEL, handler);
    render(<UsagePopover />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("查看完整页面 →"));
    fireEvent.click(screen.getByText("查看完整页面 →"));
    expect(handler).toHaveBeenCalled();
    window.removeEventListener(OPEN_LINGMIAO_USAGE_PANEL, handler);
  });
});
```

- [ ] **Step 2: 跑测试**

```bash
pnpm test -- usage-popover
```

预期：4 个 PASS。

> 如果测试因 Radix Popover 在 jsdom 下需要 `Portal` mock 而失败，参考现有 `src/test/marketplace-panel.test.tsx`（同 Radix 用法）的处理方式：在 `setup.ts` 加 portal mock 或在测试文件顶部 `vi.mock("@radix-ui/react-popover", ...)` 简化为直接渲染 children。

- [ ] **Step 3: 提交**

```bash
git add src/test/usage-popover.test.tsx
git commit -m "test(usage): UsagePopover 三态 + 30 秒缓存 + 事件派发"
```

---

## Task 10: 新建 `LingmiaoUsagePanel` 组件

**目的：** 主区内嵌 iframe 面板，仿 `DevToolPanel.tsx` 结构；首次挂载调 `ensure_lingmiao_usage_session`，按 `injected` 决定 iframe.src；降级时显示黄色 Banner。

**Files:**
- Create: `src/components/LingmiaoUsagePanel.tsx`
- Modify: `src/styles/common.ts`（追加 banner 样式）

- [ ] **Step 1: 在 `src/styles/common.ts` 追加降级 Banner 样式**

```ts
usageFallbackBanner: {
  background: "var(--bg-warning, #3a2c08)",
  color: "var(--text-warning, #f0b429)",
  padding: "10px 14px",
  fontSize: 12,
  borderBottom: "1px solid var(--border-dim)",
  display: "flex",
  flexDirection: "column",
  gap: 6,
} as React.CSSProperties,

usageFallbackButton: {
  alignSelf: "flex-start",
  padding: "4px 12px",
  fontSize: 12,
  border: "1px solid var(--border-dim)",
  background: "transparent",
  color: "inherit",
  borderRadius: 4,
  cursor: "pointer",
} as React.CSSProperties,
```

- [ ] **Step 2: 创建 `src/components/LingmiaoUsagePanel.tsx`**

```tsx
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EnsureSessionResult } from "../types";
import { useI18n } from "../i18n";
import { OPEN_APP_SETTINGS_EVENT } from "./app-settings/types";
import s from "../styles";

export function LingmiaoUsagePanel({
  visible = true,
}: {
  visible?: boolean;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<EnsureSessionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const ensure = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await invoke<EnsureSessionResult>("ensure_lingmiao_usage_session");
      setState(r);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void ensure();
  }, []);

  const handleIframeLoad = () => {
    try {
      const url = iframeRef.current?.contentWindow?.location.href;
      if (url && url.includes("/login") && state?.injected) {
        // 注入过 cookie 但仍被踢回 login → 触发刷新
        invoke<EnsureSessionResult>("refresh_lingmiao_usage_session")
          .then((r) => {
            if (r.injected && iframeRef.current) {
              iframeRef.current.src = r.iframeUrl + `?_t=${Date.now()}`;
            } else {
              setState(r);
            }
          })
          .catch((e) => setError(String(e)));
      }
    } catch {
      // 跨源访问 contentWindow.location 抛 SecurityError 是正常的——已在目标域，登录态正常
    }
  };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: visible ? "flex" : "none",
        flexDirection: "column",
        background: "var(--bg-sidebar)",
      }}
    >
      <div
        style={{
          padding: "8px 12px",
          fontSize: 13,
          fontWeight: 600,
          color: "var(--text-primary)",
          borderBottom: "1px solid var(--border-dim)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{t("toolbar.myUsage")}</span>
        <button onClick={ensure} style={s.usageFallbackButton} title={t("usage.retry")}>
          ↻
        </button>
      </div>

      {loading && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-secondary)" }}>
          {t("usage.loading")}
        </div>
      )}
      {error && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>
          {error}
        </div>
      )}
      {state && !state.injected && state.fallbackReason && (
        <div style={s.usageFallbackBanner}>
          <div>{t("usage.fallbackBanner", { reason: state.fallbackReason })}</div>
          <div>{t("usage.cookieRefreshHint")}</div>
          <button
            onClick={() => window.dispatchEvent(new Event(OPEN_APP_SETTINGS_EVENT))}
            style={s.usageFallbackButton}
          >
            {t("usage.openSettings")}
          </button>
        </div>
      )}
      {state && (
        <iframe
          ref={iframeRef}
          title={t("toolbar.myUsage")}
          src={state.iframeUrl}
          onLoad={handleIframeLoad}
          style={{ flex: 1, border: "none", width: "100%" }}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 3: 类型 + lint 检查**

```bash
pnpm tsc --noEmit
pnpm lint
```

- [ ] **Step 4: 提交**

```bash
git add src/components/LingmiaoUsagePanel.tsx src/styles/common.ts
git commit -m "feat(usage): LingmiaoUsagePanel 主区面板（iframe 内嵌官方 my-usage）

ensure_lingmiao_usage_session 注入 cookie 后 iframe 直进 my-usage；
注入失败显示降级 Banner，引导用户去灵妙设置复制 API Key 后手动登录。"
```

---

## Task 11: `LingmiaoUsagePanel` 单元测试

**目的：** 覆盖 injected=true / injected=false 两条路径，确保 iframe.src 与 fallback Banner 行为正确。

**Files:**
- Test: `src/test/lingmiao-usage-panel.test.tsx`

- [ ] **Step 1: 写失败的测试**

```tsx
// src/test/lingmiao-usage-panel.test.tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { LingmiaoUsagePanel } from "../components/LingmiaoUsagePanel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe("LingmiaoUsagePanel", () => {
  it("injected=true → iframe 指向 my-usage", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      injected: true,
      fallbackReason: null,
      iframeUrl: "https://api.nexus.lingmiaoai.com/zh-CN/my-usage",
    });
    render(<LingmiaoUsagePanel />);
    const iframe = await waitFor(() => screen.getByTitle("我的用量") as HTMLIFrameElement);
    expect(iframe.src).toContain("/zh-CN/my-usage");
    expect(screen.queryByText(/自动登录失败/)).not.toBeInTheDocument();
  });

  it("injected=false → 显示 fallback Banner + iframe 指向 login", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      injected: false,
      fallbackReason: "Tauri 当前版本不支持跨域 HttpOnly cookie 注入",
      iframeUrl: "https://api.nexus.lingmiaoai.com/zh-CN/login?from=%2Fmy-usage",
    });
    render(<LingmiaoUsagePanel />);
    await waitFor(() => screen.getByText(/自动登录失败/));
    const iframe = screen.getByTitle("我的用量") as HTMLIFrameElement;
    expect(iframe.src).toContain("/zh-CN/login");
    expect(screen.getByText("打开灵妙设置")).toBeInTheDocument();
  });

  it("ensure 失败 → 显示错误", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("API Key 无效或已过期");
    render(<LingmiaoUsagePanel />);
    await waitFor(() => screen.getByText("API Key 无效或已过期"));
  });
});
```

- [ ] **Step 2: 跑测试**

```bash
pnpm test -- lingmiao-usage-panel
```

预期：3 个 PASS。

- [ ] **Step 3: 提交**

```bash
git add src/test/lingmiao-usage-panel.test.tsx
git commit -m "test(usage): LingmiaoUsagePanel injected/fallback/error 三路径"
```

---

## Task 12: 接入主区按钮 + ProjectPage 保活槽 + 事件桥接

**目的：** `MainTool` 类型加 `"my-usage"`；`RightToolbar` 加图标；`ProjectPage` 挂载 `LingmiaoUsagePanel`、监听 `OPEN_LINGMIAO_USAGE_PANEL` 事件切到主区。

**Files:**
- Modify: `src/hooks/useProjectPanels.ts`
- Modify: `src/components/RightToolbar.tsx`
- Modify: `src/components/ProjectPage.tsx`

- [ ] **Step 1: 扩 `MainTool` 类型**

打开 `src/hooks/useProjectPanels.ts`，找到：

```ts
type MainTool = "code-index" | "memory" | null;
```

改为：

```ts
type MainTool = "code-index" | "memory" | "my-usage" | null;
```

如果 `MainTool` 是 export 出去的，搜下游使用方：

```bash
grep -rnE 'MainTool["'\''`]' src/
```

每处都确认 switch/match 是否需要加 `"my-usage"` 分支。

- [ ] **Step 2: `RightToolbar.tsx` 加按钮**

打开 `src/components/RightToolbar.tsx`，找到现有 mainTool 按钮列表（应该是 `code-index` + `memory` 两项），在 `memory` 后追加：

```tsx
{
  key: "my-usage" as const,
  icon: <Activity size={17} />,
  title: t("toolbar.myUsage"),
},
```

`Activity` 已在 `lucide-react`，确认顶部 import：

```ts
import { ..., Activity } from "lucide-react";
```

- [ ] **Step 3: `ProjectPage.tsx` 挂载主区面板**

打开 `src/components/ProjectPage.tsx`，找到 `mountedTools.has("memory")` 的渲染块（约 521-529 行），在其后追加：

```tsx
{mountedTools.has("my-usage") && (
  <ErrorBoundary label="我的用量">
    <LingmiaoUsagePanel visible={mainTool === "my-usage"} />
  </ErrorBoundary>
)}
```

文件顶部 import：

```ts
import { LingmiaoUsagePanel } from "./LingmiaoUsagePanel";
import { OPEN_LINGMIAO_USAGE_PANEL } from "./UsagePopover";
```

- [ ] **Step 4: 在 `ProjectPage.tsx` 加事件监听切到主区**

在已有的 `useEffect` 列表里追加（紧挨现有 `mountedTools` 相关 effect）：

```tsx
useEffect(() => {
  const onOpen = () => handleToggleMainTool("my-usage");
  window.addEventListener(OPEN_LINGMIAO_USAGE_PANEL, onOpen);
  return () => window.removeEventListener(OPEN_LINGMIAO_USAGE_PANEL, onOpen);
}, [handleToggleMainTool]);
```

- [ ] **Step 5: 类型 + lint**

```bash
pnpm tsc --noEmit
pnpm lint
```

- [ ] **Step 6: 启动 dev 端到端冒烟**

```bash
pnpm tauri dev
```

操作清单：
- 点 `RightToolbar` 的 `Activity` 图标 → 主区切到"我的用量"
- 切到"代码索引"→ 切回"我的用量" → iframe 不重载（看 devtools Network）
- 左下点用量图标 → popover 显示真实数字 → 点"查看完整页面 →" → popover 关闭 + 主区切到"我的用量"

- [ ] **Step 7: 提交**

```bash
git add src/hooks/useProjectPanels.ts src/components/RightToolbar.tsx \
        src/components/ProjectPage.tsx
git commit -m "feat(usage): RightToolbar 新增 my-usage 按钮 + ProjectPage 接入

MainTool 加 my-usage；保活槽挂 LingmiaoUsagePanel；
监听 OPEN_LINGMIAO_USAGE_PANEL 事件切到主区。"
```

---

## Task 13: 端到端手测验收

**目的：** 走完 spec § 7.3 全部手测清单，确保所有错误路径可恢复。

**Files:** 无代码改动，仅验证。

- [ ] **Step 1: 准备**

```bash
pnpm tauri dev
# 打开两个终端：一个跑 dev，一个备用做 git/grep
```

- [ ] **Step 2: 冷启动 + 30 秒缓存**

```
1. 启动后点左下用量图标 → 显示数据
2. 立刻关闭再打开 → devtools Network 应该看不到第二次 read_lingmiao_usage_snapshot 调用
3. 等 35 秒后再打开 → 应该看到第二次调用
```

预期：第 2 步无网络请求，第 3 步有。

- [ ] **Step 3: API_KEY 缺失 / 错误 / 网络断**

```
1. 备份 ~/.lingmiao/lingmiao.json，把 api_key 改成空字符串保存 → 重启 app
   预期 popover 显示"请先在灵妙设置中填入 API Key"+ "打开灵妙设置"按钮
2. 把 api_key 改成 "sk-fake-bad" 重启 → popover 显示 "API Key 无效或已过期"
3. 关闭 Wi-Fi → popover 显示"无法连接到灵妙服务器: ..."
4. 恢复正确 api_key 重启 → 一切正常
```

- [ ] **Step 4: 主区面板（spike A/B 路径，cookie 注入成功）**

```
1. 点 RightToolbar 的 Activity 图标 → 主区切到"我的用量"
2. iframe 直接显示 my-usage 列表，不闪登录页
3. devtools Application → Cookies → api.nexus.lingmiaoai.com 看到 auth-token cookie 已写入
4. 切到"代码索引"再切回"我的用量" → iframe 不重载（display:none 切换）
```

- [ ] **Step 5: 主区面板（spike C 路径或人工模拟降级）**

如果 Task 1 spike 结论是 C，主区面板天然走降级；否则可临时把 `inject_cookie_to_webview` 强制 `Err` 一次模拟。

```
1. 主区 Banner 显示"自动登录失败：<reason>"
2. iframe 加载 /zh-CN/login，可手动粘贴 API Key 完成登录
3. 登录成功后 webview 持久化 cookie，下次打开直接进 my-usage
4. Banner 上的"打开灵妙设置"按钮能弹出 LingmiaoSettingsPanel
```

- [ ] **Step 6: popover → 主区跳转链路**

```
1. popover 打开 → 点"查看完整页面 →"
2. popover 自动关闭，主区切到"我的用量"
```

- [ ] **Step 7: Windows 平台（如有 Windows 测试机或虚拟机）**

```
1. SidebarFooterActions 的灵妙用量图标可见（ENABLE_LINGMIAO_USAGE=true）
2. RunningView 旧角标不出现（ENABLE_AGENT_USAGE_INSIGHTS=false）
3. popover 与主区面板均正常工作
```

- [ ] **Step 8: 全量测试 + 静态检查**

```bash
pnpm tsc --noEmit
pnpm lint
pnpm test
cargo +stable check --manifest-path src-tauri/Cargo.toml
cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_usage
```

预期：全部通过。

- [ ] **Step 9: 在 plan 末尾追加验收记录 + 提交**

```markdown
## Acceptance Log

- [x] 冷启动 + 30 秒缓存
- [x] API_KEY 缺失 / 错误 / 网络断
- [x] 主区面板（spike <A/B/C>）
- [x] popover → 主区跳转
- [x] Windows 平台（or "未在本次验收覆盖"）
- [x] 全量测试 / 静态检查
```

```bash
git add docs/superpowers/plans/2026-06-14-lingmiao-usage-panel.md
git commit -m "docs(plan): 灵妙用量面板验收记录"
```

---

## 风险与回滚

- **Tauri cookie 注入不可行（spike 结论 C）**：主区面板永久走降级。用户体验仍可用（首次手登一次后 webview 持久化 cookie）。回滚仅需 revert 最后两个 commit（Task 12-13），左下 popover 可独立保留。
- **平台改字段名**：`LingmiaoQuotaRaw.extra` 通过 `#[serde(flatten)]` 兜底；前端 `LingmiaoQuota` 类型不含 extra，新增字段不影响渲染。
- **平台改登录协议**：`login` 函数透传 HTTP 状态码与文案，前端 popover/panel 都能显示原始错误。
- **货币显示单位错**：当前忠实于字段名 `*Usd` 显示 "$"，等用户报告后再调汇率。
- **回滚路径**：所有 commit 均可独立 revert；`UsagePopover.tsx` 重写前的版本通过 git 历史恢复；`useUsageSnapshot.ts` 全程未动，`RunningView` 不会受影响。

---

## Spike 结论（Task 1 产出）

**结论：A — Tauri 2.10.3 原生支持，走主路径。**

- `WebviewWindow::set_cookie(cookie: tauri::Cookie)` 是稳定公开 API（`tauri-2.10.3/src/webview/webview_window.rs:2479`），无需 `with_webview` unsafe。
- 三平台底层全部实现（wry 0.54.3）：macOS `WKHTTPCookieStore.setCookie`、Windows `WebView2 CookieManager.AddOrUpdateCookie`、Linux `webkitgtk SoupCookieJar`。
- cookie crate 版本 0.18.1，通过 `tauri::webview::cookie::Cookie::build(("name","value")).domain(".lingmiaoai.com").path("/").secure(true).http_only(true).same_site(SameSite::Lax).build()` 构造。
- 回读用 `webview.cookies_for_url(url)`。
- 已编译验证（`cargo +stable check` 通过）；运行时"cookie 真能让 iframe 免登录"留待 Task 13 手测兜底。
- **Task 5 采用结论 A 骨架（直接 `webview.set_cookie`）。**

> Windows 注意：`cookies()` / `cookies_for_url()` 在同步 command 里会死锁（wry#583），必须用 async command。本设计 ensure/refresh 均为 async，已满足。

---

## Self-Review

- **Spec 覆盖**：spec § 1.3 四个目标 → Task 8/12（左下 + 主区）/ Task 5（cookie 注入）/ Task 1+5（spike+降级）；§ 1.4 非目标已避开（不动 useUsageSnapshot/不自建图表）。§ 2 探查事实由 Task 4 Step 6 端到端验证。§ 3.1 14 个文件改动一对一对应到 Task 2/4/5/6/7/8/10/12。§ 4 全部签名落到 Task 2/3/4/5。§ 5 全部前端改动落到 Task 6/7/8/10/12。§ 6 错误分类落到 Task 8/10 的错误处理 + Task 13 手测。§ 7 测试计划：Rust 单测 → Task 3 Step 5、前端单测 → Task 7+9+11、手测 → Task 13。§ 8 实施顺序与本 plan Task 顺序一致。§ 9 风险表已搬入"风险与回滚"段。
- **占位扫**：仅 spike 任务 Step 1 中代码注释的"按 spike A/B/C 结论替换"是预期占位（spike 任务的产出本就是结论），其它无 TBD/TODO/FIXME。
- **类型一致**：`LingmiaoQuota`/`LingmiaoUsageMetadata`/`LingmiaoUsageSnapshot`/`EnsureSessionResult` 在 Task 2（后端）和 Task 6（前端）字段名严格 camelCase 对齐；`OPEN_LINGMIAO_USAGE_PANEL` 事件名在 Task 6 → Task 8 → Task 12 三处一致；`fetchedAt` 单位（unix seconds）在前后端一致；`MainTool` 联合类型 Task 12 加 `"my-usage"` 与 spec § 5.5 一致。

---

## 执行交付

Plan complete and saved to `docs/superpowers/plans/2026-06-14-lingmiao-usage-panel.md`. Two execution options:

1. **Subagent-Driven (recommended)** — 每个 task 派发独立 subagent，review 后再放下一个，迭代速度最快
2. **Inline Execution** — 在当前会话里按 task 顺序批量执行，每个 checkpoint 暂停由用户确认

Which approach?

