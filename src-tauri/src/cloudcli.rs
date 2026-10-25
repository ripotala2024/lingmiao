//! CloudCLI 会话接管的 HTTP 客户端与凭据存储。
//!
//! 骨架照 `happy.rs`：reqwest + 三级 URL 回退 + `spawn_blocking` 包文件 I/O。
//! 与 happy 的区别是这里要存密码——CloudCLI 的 `/api/providers/*` 全部走
//! `authenticateToken` 中间件（JWT Bearer，7 天过期不可吊销），没有 CLI 能代管 token，
//! 所以凭据落 `~/.lingmiao/cloudcli.json`（0600），JWT 只在进程内缓存。

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

/// 本机 CloudCLI 的默认地址。服务自己默认监听 3001（`server/index.ts::SERVER_PORT`）。
const DEFAULT_BASE_URL: &str = "http://127.0.0.1:3001";

/// 所有请求的超时。与 `happy.rs::fetch_daemon_children` 一致。
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// 进程内 JWT 缓存。**不落盘**——token 7 天过期且不可吊销，写进文件只是多一处泄露面。
///
/// 注意**不按 `base_url` / 用户分区**：`cloudcli_save_config` 会清空它，但若 `base_url`
/// 在配置外变了（例如服务 marker 指向了新端口），旧 token 会先被发往新地址、拿到
/// 401 后才重登。自愈，代价是一个多余往返。单用户单实例场景下不值得加分区。
static TOKEN_CACHE: Mutex<Option<String>> = Mutex::new(None);

// ── 配置与凭据 ───────────────────────────────────────────────────────────────

/// `~/.lingmiao/cloudcli.json` 的内容。含明文密码，文件权限必须 0600。
#[derive(Serialize, Deserialize, Clone, Debug)]
struct CloudCliConfig {
    /// 服务地址。空串表示「按服务 marker / 默认值回退」。
    #[serde(rename = "baseUrl", default)]
    base_url: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

/// 前端据此决定「是否已配置」与外部浏览器链接的前缀。**不含密码。**
#[derive(Serialize, Debug, PartialEq)]
pub struct CloudCliConfigStatus {
    pub configured: bool,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
}

fn config_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("cloudcli.json"))
}

/// 读不到、解析失败、字段残缺一律视为「未配置」。配置缺失是常态（Spec A 未落地前
/// 多数用户不会配），不是错误。
fn load_config() -> Option<CloudCliConfig> {
    let path = config_path().ok()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let cfg: CloudCliConfig = serde_json::from_str(&raw).ok()?;
    if cfg.username.is_empty() || cfg.password.is_empty() {
        return None;
    }
    Some(cfg)
}

fn save_config_to_disk(cfg: &CloudCliConfig) -> Result<(), String> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| e.to_string())?;
    // 含明文密码，必须收紧到仅所有者可读写。Windows 无 POSIX 位，跳过。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 服务自己写的 marker（`~/.cloudcli/local-server.json`），含实际监听地址。
#[derive(Deserialize)]
struct LocalServerMarker {
    url: Option<String>,
}

fn marker_base_url() -> Option<String> {
    let home = crate::platform::home_dir()?;
    let raw = std::fs::read_to_string(home.join(".cloudcli").join("local-server.json")).ok()?;
    let marker: LocalServerMarker = serde_json::from_str(&raw).ok()?;
    marker.url.filter(|u| !u.trim().is_empty())
}

/// 三级回退：用户配置 > 服务 marker > 默认 127.0.0.1:3001。
/// 同 `happy.rs::resolve_server_url` 的模式。
fn resolve_base_url(cfg: Option<&CloudCliConfig>) -> String {
    if let Some(c) = cfg {
        let trimmed = c.base_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    marker_base_url().unwrap_or_else(|| DEFAULT_BASE_URL.to_string())
}

// ── URL 构造与入参校验 ───────────────────────────────────────────────────────

/// session_id 直接拼进 URL 路径，必须挡住路径穿越与控制字符。
/// Claude 的 session id 是 uuid，CloudCLI 的 app id 是 cuid，两者都只含 [A-Za-z0-9-_]。
fn validate_session_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 {
        return Err("session id 长度非法".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("session id 含非法字符".into());
    }
    Ok(())
}

/// 接管三端点的 URL。**前缀是 `/api/providers`**——设计文档省略了它，漏掉直接 404。
fn build_handoff_url(base: &str, session_id: &str, suffix: &str) -> String {
    format!(
        "{}/api/providers/sessions/{}/{}",
        base.trim_end_matches('/'),
        session_id,
        suffix
    )
}

// ── 响应结构 ─────────────────────────────────────────────────────────────────

/// CloudCLI 的统一响应信封（`shared/utils.ts::createApiSuccessResponse`）。
#[derive(Deserialize)]
struct ApiEnvelope<T> {
    data: T,
}

/// `GET /handoff-eligibility` 的 payload。
///
/// `handed_off_at` 是 **ISO 字符串**（上游 `normalizeSessionRow` 已归一化带 `Z`，
/// 可直接 `Date.parse`），与灵妙 `Task.handedOffAt` 的 epoch ms **不是一回事**。
#[derive(Deserialize, Serialize, Debug, PartialEq)]
pub struct HandoffEligibility {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "canHandOff")]
    pub can_hand_off: bool,
    #[serde(rename = "canHandBack")]
    pub can_hand_back: bool,
    /// `None` 表示 CloudCLI 不持有该会话。
    #[serde(rename = "handedOffAt")]
    pub handed_off_at: Option<String>,
    /// `OK` / `SESSION_BUSY` / `RUN_IN_PROGRESS` / `SESSION_NOT_FOUND`。
    pub reason: String,
}

/// `POST /handback` 的 payload。
#[derive(Deserialize, Serialize, Debug)]
pub struct HandbackResult {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "providerSessionId")]
    pub provider_session_id: String,
    pub cwd: Option<String>,
    #[serde(rename = "resumeCommand")]
    pub resume_command: String,
}

fn parse_eligibility(body: &str) -> Result<HandoffEligibility, String> {
    serde_json::from_str::<ApiEnvelope<HandoffEligibility>>(body)
        .map(|env| env.data)
        .map_err(|e| format!("解析 handoff-eligibility 响应失败: {e}"))
}

fn to_status(cfg: Option<&CloudCliConfig>) -> CloudCliConfigStatus {
    CloudCliConfigStatus {
        configured: cfg.is_some(),
        base_url: resolve_base_url(cfg),
    }
}

// ── 对账查询的结果分类 ──────────────────────────────────────────────────────

/// 一次 eligibility 请求该怎么收场。
///
/// 抽成枚举而不是内联 if，是为了让「什么情况算无结论」可测——这条判断直接决定
/// 对账会不会在服务没开时刷错误、或把未索引的会话当成已删除。
#[derive(Debug, PartialEq, Eq)]
enum EligibilityOutcome {
    /// 解析响应体，正常出结论。
    Parse,
    /// 重新登录后重发一次。
    Reauth,
    /// 本轮无结论：保留任务原状态，下次 focus 再试。
    NoVerdict,
    /// 真错误，向上报。
    Fail,
}

/// `None` = 连接失败（服务没跑 / 端口不通）。
fn classify_eligibility_status(status: Option<u16>) -> EligibilityOutcome {
    match status {
        None => EligibilityOutcome::NoVerdict,
        Some(200) => EligibilityOutcome::Parse,
        Some(401) => EligibilityOutcome::Reauth,
        // 404 = watcher 还没索引到该会话，不是会话不存在。
        Some(404) => EligibilityOutcome::NoVerdict,
        Some(_) => EligibilityOutcome::Fail,
    }
}

/// 端点 200 但 reason 说会话查不到：与 404 同等处理。
fn is_no_verdict_reason(reason: &str) -> bool {
    reason == "SESSION_NOT_FOUND"
}

// ── 认证 ─────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct LoginResp {
    token: Option<String>,
}

/// `POST /api/auth/login` 换 JWT。登录端点自己不需要认证。
async fn fetch_token(client: &reqwest::Client, cfg: &CloudCliConfig) -> Result<String, String> {
    let url = format!(
        "{}/api/auth/login",
        resolve_base_url(Some(cfg)).trim_end_matches('/')
    );
    let resp = client
        .post(&url)
        .json(&serde_json::json!({ "username": cfg.username, "password": cfg.password }))
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("CloudCLI 登录请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("CloudCLI 登录被拒绝: HTTP {}", resp.status()));
    }
    let body: LoginResp = resp
        .json()
        .await
        .map_err(|e| format!("解析登录响应失败: {e}"))?;
    let token = body.token.ok_or_else(|| "登录响应没有 token".to_string())?;
    *TOKEN_CACHE.lock() = Some(token.clone());
    Ok(token)
}

async fn cached_or_fresh_token(
    client: &reqwest::Client,
    cfg: &CloudCliConfig,
) -> Result<String, String> {
    if let Some(t) = TOKEN_CACHE.lock().clone() {
        return Ok(t);
    }
    fetch_token(client, cfg).await
}

/// 带 Bearer 发一次请求；401 时清缓存、重登、重发一次。第二次仍 401 → Err。
///
/// 返回 `(status, body)`；`status` 为 `None` 表示连接层失败（服务没跑）。
async fn authed_request(
    method: reqwest::Method,
    url: &str,
    cfg: &CloudCliConfig,
) -> Result<(Option<u16>, String), String> {
    let client = reqwest::Client::new();
    let mut token = cached_or_fresh_token(&client, cfg).await?;

    for attempt in 0..2 {
        let resp = client
            .request(method.clone(), url)
            .bearer_auth(&token)
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await;
        let resp = match resp {
            Ok(r) => r,
            // 连接失败：服务没跑。调用方据此返回「无结论」。
            Err(_) => return Ok((None, String::new())),
        };
        let status = resp.status().as_u16();
        if status == 401 && attempt == 0 {
            *TOKEN_CACHE.lock() = None;
            token = fetch_token(&client, cfg).await?;
            continue;
        }
        let body = resp.text().await.unwrap_or_default();
        return Ok((Some(status), body));
    }
    Err("CloudCLI 认证失败（token 刷新后仍被拒绝）".into())
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cloudcli_config_status() -> Result<CloudCliConfigStatus, String> {
    tokio::task::spawn_blocking(|| to_status(load_config().as_ref()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cloudcli_save_config(
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    if username.trim().is_empty() || password.is_empty() {
        return Err("用户名与密码不能为空".into());
    }
    let cfg = CloudCliConfig {
        base_url: base_url.trim().to_string(),
        username: username.trim().to_string(),
        password,
    };
    tokio::task::spawn_blocking(move || save_config_to_disk(&cfg))
        .await
        .map_err(|e| e.to_string())??;
    // 换了地址或账号，旧 token 作废。
    *TOKEN_CACHE.lock() = None;
    Ok(())
}

/// 查一个会话当前能否接管 / 交回。
///
/// `Ok(None)` = **本轮无结论**，调用方应保留任务原状态：未配置凭据、服务不可达、
/// HTTP 404、`reason == SESSION_NOT_FOUND` 都归到这里。只有配置损坏或响应结构
/// 完全对不上才返回 `Err`——对账在每次窗口获得焦点时跑，服务没开是常态，
/// 那种情况刷错误会让 APP 不可用。
#[tauri::command]
pub async fn cloudcli_handoff_eligibility(
    session_id: String,
) -> Result<Option<HandoffEligibility>, String> {
    validate_session_id(&session_id)?;
    let Some(cfg) = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let url = build_handoff_url(
        &resolve_base_url(Some(&cfg)),
        &session_id,
        "handoff-eligibility",
    );
    let (status, body) = authed_request(reqwest::Method::GET, &url, &cfg).await?;
    match classify_eligibility_status(status) {
        EligibilityOutcome::NoVerdict => Ok(None),
        EligibilityOutcome::Parse => {
            let e = parse_eligibility(&body)?;
            if is_no_verdict_reason(&e.reason) {
                Ok(None)
            } else {
                Ok(Some(e))
            }
        }
        // authed_request 已经重试过一次，走到这里说明重试后仍 401。
        EligibilityOutcome::Reauth => Err("CloudCLI 认证失败，请检查凭据".into()),
        // Fail 分支下 status 必然是 Some——None 已被 NoVerdict 吃掉。
        EligibilityOutcome::Fail => Err(format!("CloudCLI 返回 HTTP {}", status.unwrap_or(0))),
    }
}

/// 把会话归属标记给 CloudCLI。调用前本地进程应已终止（否则会开双写窗口）。
#[tauri::command]
pub async fn cloudcli_hand_off_session(session_id: String) -> Result<(), String> {
    validate_session_id(&session_id)?;
    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "未配置 CloudCLI 凭据".to_string())?;
    let url = build_handoff_url(&resolve_base_url(Some(&cfg)), &session_id, "handoff");
    let (status, body) = authed_request(reqwest::Method::POST, &url, &cfg).await?;
    match status {
        Some(s) if (200..300).contains(&s) => Ok(()),
        // 已经是对方的了：目标状态已达成，按成功处理。
        Some(409) if body.contains("ALREADY_HANDED_OFF") => Ok(()),
        Some(s) => Err(format!("CloudCLI 标记归属失败: HTTP {s}")),
        None => Err("CloudCLI 服务不可达".into()),
    }
}

/// 请对方交回归属。对方正在跑一轮时返回 409 `RUN_IN_PROGRESS`。
#[tauri::command]
pub async fn cloudcli_hand_back_session(session_id: String) -> Result<HandbackResult, String> {
    validate_session_id(&session_id)?;
    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "未配置 CloudCLI 凭据".to_string())?;
    let url = build_handoff_url(&resolve_base_url(Some(&cfg)), &session_id, "handback");
    let (status, body) = authed_request(reqwest::Method::POST, &url, &cfg).await?;
    match status {
        Some(s) if (200..300).contains(&s) => {
            serde_json::from_str::<ApiEnvelope<HandbackResult>>(&body)
                .map(|env| env.data)
                .map_err(|e| format!("解析 handback 响应失败: {e}"))
        }
        Some(s) => Err(format!("CloudCLI 交回失败: HTTP {s}")),
        None => Err("CloudCLI 服务不可达".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eligibility_outcome_treats_unreachable_as_no_verdict() {
        // 服务常态不在跑（人不在电脑前）。对账每次报错会让 APP 不可用。
        assert_eq!(classify_eligibility_status(None), EligibilityOutcome::NoVerdict);
    }

    #[test]
    fn eligibility_outcome_treats_404_as_no_verdict_not_deleted() {
        // 404 更常见的原因是 watcher 还没索引到（6 秒轮询），不是会话被删。
        // 当成「已删除」去改任务状态会把用户的归属信息擦掉。
        assert_eq!(classify_eligibility_status(Some(404)), EligibilityOutcome::NoVerdict);
    }

    #[test]
    fn eligibility_outcome_retries_once_on_401() {
        // JWT 7 天过期。第一次 401 用凭据重登重发，第二次 401 才算失败。
        assert_eq!(classify_eligibility_status(Some(401)), EligibilityOutcome::Reauth);
    }

    #[test]
    fn eligibility_outcome_parses_body_on_200() {
        assert_eq!(classify_eligibility_status(Some(200)), EligibilityOutcome::Parse);
    }

    #[test]
    fn eligibility_outcome_errors_on_server_fault() {
        // 5xx 是真的坏了，不该伪装成「无结论」把问题藏起来
        assert_eq!(classify_eligibility_status(Some(500)), EligibilityOutcome::Fail);
    }

    #[test]
    fn session_not_found_reason_is_no_verdict() {
        // 端点 200 但 reason=SESSION_NOT_FOUND，同 404 处理（getHandoffEligibility
        // 对缺失会话返回 reason 而非抛错，正是为了让 poll 能忍受删除竞态）
        let raw = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":false,
            "canHandBack":false,"handedOffAt":null,"reason":"SESSION_NOT_FOUND"}}"#;
        let e = parse_eligibility(raw).expect("应解析");
        assert!(is_no_verdict_reason(&e.reason));
        assert!(!is_no_verdict_reason("OK"));
        assert!(!is_no_verdict_reason("SESSION_BUSY"));
        assert!(!is_no_verdict_reason("RUN_IN_PROGRESS"));
    }

    #[test]
    fn resolves_base_url_from_config_then_marker_then_default() {
        let cfg = CloudCliConfig {
            base_url: "http://10.0.0.5:9000".into(),
            username: "u".into(),
            password: "p".into(),
        };
        assert_eq!(resolve_base_url(Some(&cfg)), "http://10.0.0.5:9000");
        // 配置留空 → 回退（marker 存在时用它，否则默认值）；两者都是合法 http 前缀
        let blank = CloudCliConfig {
            base_url: "  ".into(),
            username: "u".into(),
            password: "p".into(),
        };
        assert!(resolve_base_url(Some(&blank)).starts_with("http"));
    }

    #[test]
    fn config_status_never_leaks_password() {
        let cfg = CloudCliConfig {
            base_url: "http://x:1".into(),
            username: "u".into(),
            password: "secret-pw".into(),
        };
        let json = serde_json::to_string(&to_status(Some(&cfg))).unwrap();
        assert!(!json.contains("secret-pw"));
        assert!(!json.contains("username"));
        assert!(json.contains("\"configured\":true"));
    }

    #[test]
    fn unwraps_api_success_envelope() {
        // CloudCLI 统一包一层 {success, data}，忘了解包会把整个信封当 payload
        let raw = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":true,
            "canHandBack":false,"handedOffAt":null,"reason":"OK"}}"#;
        let e = parse_eligibility(raw).expect("应解析");
        assert!(e.can_hand_off);
        assert_eq!(e.reason, "OK");
        assert!(e.handed_off_at.is_none());
    }

    #[test]
    fn reads_iso_handed_off_at() {
        let raw = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":false,
            "canHandBack":true,"handedOffAt":"2026-10-25T03:00:00.000Z","reason":"OK"}}"#;
        let e = parse_eligibility(raw).expect("应解析");
        assert_eq!(e.handed_off_at.as_deref(), Some("2026-10-25T03:00:00.000Z"));
    }

    #[test]
    fn builds_endpoint_urls_with_api_providers_prefix() {
        // 设计文档省略了 /api/providers 前缀，漏了会 404
        assert_eq!(
            build_handoff_url("http://127.0.0.1:3001/", "abc", "handoff-eligibility"),
            "http://127.0.0.1:3001/api/providers/sessions/abc/handoff-eligibility"
        );
    }

    #[test]
    fn rejects_session_id_with_path_traversal() {
        // session_id 直接拼进 URL；"../.." 会打到别的端点
        assert!(validate_session_id("ab/cd").is_err());
        assert!(validate_session_id("../secrets").is_err());
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("6a904af3-21c0-4ad7-b723-06fdc43e8e4e").is_ok());
    }
}
