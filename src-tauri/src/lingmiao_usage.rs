//! 灵妙中转平台 (api.nexus.lingmiaoai.com) 用量接口客户端 + cookie 注入。
//! 详见 docs/superpowers/specs/2026-06-14-lingmiao-usage-panel-design.md
#![allow(dead_code)]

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
