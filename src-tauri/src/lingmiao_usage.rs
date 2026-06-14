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

use reqwest::header::{HeaderMap, SET_COOKIE};
use sha2::{Digest, Sha256};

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
            if let Some((k, val)) = attr.split_once('=') {
                if k.trim().eq_ignore_ascii_case("expires") {
                    if let Ok(t) = DateTime::parse_from_rfc2822(val.trim()) {
                        expires_at = Some(t.with_timezone(&Utc));
                    }
                }
            }
        }
        let exp = expires_at.unwrap_or_else(|| Utc::now() + chrono::Duration::hours(24));
        return Ok((raw, exp));
    }
    Err("响应里没有 auth-token cookie".to_string())
}

fn hash_api_key(key: &str) -> u64 {
    let digest = Sha256::digest(key.as_bytes());
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&digest[..8]);
    u64::from_be_bytes(bytes)
}

/// 读 ~/.lingmiao/lingmiao.json 拿 api_key + hash。
/// 文件不存在或字段为空都返回 "请先在灵妙设置中填入 API Key"。
async fn read_api_key() -> Result<(String, u64), String> {
    let creds = crate::common_config::load_lingmiao_credentials().await?;
    let key = creds.api_key.trim().to_string();
    if key.is_empty() {
        return Err("请先在灵妙设置中填入 API Key".to_string());
    }
    let h = hash_api_key(&key);
    Ok((key, h))
}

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

// ─── Tauri 命令 ───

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

/// cookie 注入到 webview（结论 A：Tauri 2.10 WebviewWindow::set_cookie 原生支持）。
/// raw 形如 "auth-token=sid_xxx"。
fn inject_cookie_to_webview(
    webview: &tauri::WebviewWindow,
    raw: &str,
    expires_at: DateTime<Utc>,
) -> Result<(), String> {
    let (name, value) = raw
        .split_once('=')
        .ok_or_else(|| "cookie 格式异常，缺少 '='".to_string())?;
    let expires = tauri::webview::cookie::time::OffsetDateTime::from_unix_timestamp(
        expires_at.timestamp(),
    )
    .map_err(|e| format!("过期时间转换失败: {e}"))?;
    let cookie = tauri::webview::cookie::Cookie::build((name.to_string(), value.to_string()))
        .domain(".lingmiaoai.com")
        .path("/")
        .secure(true)
        .http_only(true)
        // iframe 加载 nexus 是跨站上下文（父窗口 tauri://localhost vs https://api.nexus.lingmiaoai.com），
        // SameSite=Lax 的 cookie 不会随跨站 iframe 请求发送；必须 None 才能让 nexus 在 iframe 内识别登录态。
        .same_site(tauri::webview::cookie::SameSite::None)
        .expires(expires)
        .build();
    webview.set_cookie(cookie).map_err(|e| e.to_string())
}

async fn ensure_session_inner(
    app: &tauri::AppHandle,
    force: bool,
) -> Result<EnsureSessionResult, String> {
    use tauri::Manager;
    let cookie = if force {
        force_refresh_cookie().await?
    } else {
        get_or_refresh_cookie().await?
    };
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
pub async fn ensure_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    ensure_session_inner(&app, false).await
}

#[tauri::command]
pub async fn refresh_lingmiao_usage_session(
    app: tauri::AppHandle,
) -> Result<EnsureSessionResult, String> {
    ensure_session_inner(&app, true).await
}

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

    #[test]
    fn parse_auth_cookie_no_auth_token() {
        let h = header_with_set_cookie(&["session=abc; Path=/; HttpOnly", "csrf=xyz; Path=/"]);
        let err = parse_auth_cookie(&h).unwrap_err();
        assert!(err.contains("auth-token"));
    }

    #[test]
    fn parse_auth_cookie_malformed_expires_falls_back_to_24h() {
        let h = header_with_set_cookie(&["auth-token=sid_xyz; Path=/; Expires=NOT-A-DATE; HttpOnly"]);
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
    fn api_key_hash_changes_with_key() {
        let a = hash_api_key("sk-aaa");
        let b = hash_api_key("sk-bbb");
        assert_ne!(a, b);
        assert_eq!(a, hash_api_key("sk-aaa"));
    }
}

