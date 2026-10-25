//! CloudCLI 会话接管的 HTTP 客户端与凭据存储。
//!
//! 骨架照 `happy.rs`：reqwest + 三级 URL 回退 + `spawn_blocking` 包文件 I/O。
//! 与 happy 的区别是这里要存密码——CloudCLI 的 `/api/providers/*` 全部走
//! `authenticateToken` 中间件（JWT Bearer，7 天过期不可吊销），没有 CLI 能代管 token，
//! 所以凭据落 `~/.lingmiao/cloudcli.json`（0600），JWT 只在进程内缓存。

mod auth;
/// 同理：环境探测命令须以 `cloudcli::env::*` 完整路径注册。
pub mod env;
/// JWT 过期判定。纯函数、无命令，所以只需 `mod`——没有 `__cmd__*` 宏要带出去。
mod jwt;
/// 同理（与 `service` / `env` / `install` 一样）：webview 入口命令含
/// `#[tauri::command]`，须以 `cloudcli::webview::*` 的完整路径注册到
/// `invoke_handler!`——`pub use` 带不走连带生成的 `__cmd__*` 宏。
pub mod webview;
/// 同理：安装决策命令须以 `cloudcli::install::*` 完整路径注册。
pub mod install;
/// `#[tauri::command]` 会连带生成 `__cmd__*` 宏，而 `pub use` 带不走宏——
/// 服务相关命令必须以 `cloudcli::service::*` 的完整路径注册到 `invoke_handler!`。
pub mod service;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

pub use auth::CloudCliAuthStatus;
pub(crate) use service::kill_service_on_exit;

use auth::{
    backup_path_for, classify_login_error, classify_register_error, parse_api_key,
    parse_needs_setup,
};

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

/// 三级回退：用户配置 > 服务 marker > 默认 127.0.0.1:3001。
/// 同 `happy.rs::resolve_server_url` 的模式。marker 的读取在 `service.rs`。
fn resolve_base_url(cfg: Option<&CloudCliConfig>) -> String {
    if let Some(c) = cfg {
        let trimmed = c.base_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    service::marker_base_url().unwrap_or_else(|| DEFAULT_BASE_URL.to_string())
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
        // 错误串一律是纯 i18n key：这条路径自批次 3 起进了 webview 入口的主流程，
        // 直接冒泡到 toast 上。原先的中文句子会绕过 i18n，且 `{e}` 会带上 URL。
        .map_err(|_| classify_login_error(None).to_string())?;
    if !resp.status().is_success() {
        return Err(classify_login_error(Some(resp.status().as_u16())).to_string());
    }
    // 200 但响应体不是预期形状：既不是「连不上」也不是「凭据不对」，归入 failed。
    let body: LoginResp = resp
        .json()
        .await
        .map_err(|_| "cloudcli.login.failed".to_string())?;
    let token = body
        .token
        .ok_or_else(|| "cloudcli.login.failed".to_string())?;
    *TOKEN_CACHE.lock() = Some(token.clone());
    Ok(token)
}

async fn cached_or_fresh_token(
    client: &reqwest::Client,
    cfg: &CloudCliConfig,
) -> Result<String, String> {
    // 缓存命中还要过一道过期判定。原本只靠 401 自愈，但**注入 webview 不发请求**，
    // 没有 401 可触发——过期 token 注进去是「页面停在登录页」而非报错（见 jwt.rs）。
    // 对既有的发请求路径，这是把「拿旧 token → 吃 401 → 重登 → 重发」换成
    // 「判出过期 → 直接重登 → 发一次」，少一个往返，行为等价。
    let cached = TOKEN_CACHE.lock().clone();
    if let Some(t) = cached {
        if jwt::token_usable(&t, chrono::Utc::now().timestamp()) {
            return Ok(t);
        }
    }
    fetch_token(client, cfg).await
}

/// 返回一个**当下可用**的 JWT，供 webview 入口注入。缓存里有且没过期就用它，
/// 否则按保存的凭据重登。没配凭据 → `Err("cloudcli.credentials.missing")`。
// 唯一消费者是 `webview::cloudcli_open_window`。
pub(super) async fn launch_token() -> Result<String, String> {
    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "cloudcli.credentials.missing".to_string())?;
    cached_or_fresh_token(&reqwest::Client::new(), &cfg).await
}

/// 带 Bearer 发一次请求；401 时清缓存、重登、重发一次。第二次仍 401 → Err。
///
/// 返回 `(status, body)`；`status` 为 `None` 表示连接层失败（服务没跑）。
async fn authed_request(
    method: reqwest::Method,
    url: &str,
    cfg: &CloudCliConfig,
) -> Result<(Option<u16>, String), String> {
    authed_request_with_body(method, url, cfg, None).await
}

/// `authed_request` 的带 body 版本。重试时 body 要重发，所以按值克隆而非消费。
async fn authed_request_with_body(
    method: reqwest::Method,
    url: &str,
    cfg: &CloudCliConfig,
    body: Option<serde_json::Value>,
) -> Result<(Option<u16>, String), String> {
    let client = reqwest::Client::new();
    let mut token = cached_or_fresh_token(&client, cfg).await?;

    for attempt in 0..2 {
        let mut req = client
            .request(method.clone(), url)
            .bearer_auth(&token)
            .timeout(REQUEST_TIMEOUT);
        if let Some(b) = body.as_ref() {
            req = req.json(b);
        }
        let resp = req.send().await;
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

// ── 批次 1：账号与凭据（设置面板卡片四）─────────────────────────────────────

/// 免认证打一个 GET，返回 `(status, body)`；`status` 为 `None` 表示连接层失败。
///
/// 与 `authed_request` 的区别是不带 Bearer：`/api/auth/*` 与 `/health` 自己不要求认证，
/// 而「服务可达但我们没凭据」正是卡片四要显示的中间态——带 Bearer 会先卡在取 token。
async fn anon_request(
    method: reqwest::Method,
    url: &str,
    body: Option<serde_json::Value>,
) -> (Option<u16>, String) {
    let client = reqwest::Client::new();
    let mut req = client.request(method, url).timeout(REQUEST_TIMEOUT);
    if let Some(b) = body {
        req = req.json(&b);
    }
    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            (Some(status), resp.text().await.unwrap_or_default())
        }
        Err(_) => (None, String::new()),
    }
}

/// 一次 login 的 HTTP 状态是否足以授权把凭据写盘。
///
/// 抽成函数是为了让「只有校验成功才写盘」这条可测（Review Focus 2）。
/// 服务不可达（`None`）同样不授权：无法校验的凭据落盘后，后续对账会静默 401，
/// 而用户没有任何线索知道密码存错了。
fn login_authorizes_persist(status: Option<u16>) -> bool {
    matches!(status, Some(s) if (200..300).contains(&s))
}

/// 注册态 + 本地凭据 + 凭据是否可用。
///
/// **永不因服务不可达而 `Err`**（Review Focus 1）：`reachable=false` 且其余为 `None`。
/// 服务没跑是常态，报错会让整个面板空白。
#[tauri::command]
pub async fn cloudcli_auth_status() -> Result<CloudCliAuthStatus, String> {
    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?;
    let base = resolve_base_url(cfg.as_ref());
    let credentials_saved = cfg.is_some();

    let url = format!("{}/api/auth/status", base.trim_end_matches('/'));
    let (status, body) = anon_request(reqwest::Method::GET, &url, None).await;

    let Some(code) = status else {
        return Ok(CloudCliAuthStatus {
            reachable: false,
            needs_setup: None,
            credentials_saved,
            login_ok: None,
            base_url: base,
        });
    };
    // 可达但该端点异常（非 200）：仍算可达，needsSetup 无结论。
    let needs_setup = if (200..300).contains(&code) {
        parse_needs_setup(&body).ok()
    } else {
        None
    };

    // 只有「可达 + 有凭据」才值得试登录；否则 loginOk 保持无结论。
    let login_ok = match cfg.as_ref() {
        Some(c) => {
            let login_url = format!("{}/api/auth/login", base.trim_end_matches('/'));
            let (ls, _) = anon_request(
                reqwest::Method::POST,
                &login_url,
                // 字段名必须是 username——填 email 值也认，但用 email 作字段名会失败。
                Some(serde_json::json!({ "username": c.username, "password": c.password })),
            )
            .await;
            ls.map(|s| (200..300).contains(&s))
        }
        None => None,
    };

    Ok(CloudCliAuthStatus {
        reachable: true,
        needs_setup,
        credentials_saved,
        login_ok,
        base_url: base,
    })
}

/// 一键注册：`POST /api/auth/register` → 成功后自动存凭据。
///
/// 已注册时上游抛 403 `AUTH_USER_ALREADY_CONFIGURED`（单用户硬锁），
/// 经 `classify_register_error` 翻成「改用手填或清空重置」的 i18n key。
#[tauri::command]
pub async fn cloudcli_register(
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let username = username.trim().to_string();
    let base_url = base_url.trim().to_string();
    if username.is_empty() || password.is_empty() {
        return Err("cloudcli.credentials.empty".into());
    }
    // 注册的目标地址与将要写盘的 base_url 必须是同一个，否则会出现
    // 「账号建在 A、之后所有请求打 B」——而两边都是静默的，没有报错指向真因。
    let probe_cfg = CloudCliConfig {
        base_url: base_url.clone(),
        username: username.clone(),
        password: password.clone(),
    };
    let base = resolve_base_url(Some(&probe_cfg));
    let url = format!("{}/api/auth/register", base.trim_end_matches('/'));
    let (status, body) = anon_request(
        reqwest::Method::POST,
        &url,
        Some(serde_json::json!({ "username": username, "password": password })),
    )
    .await;
    match status {
        None => Err("cloudcli.login.unreachable".into()),
        Some(s) if (200..300).contains(&s) => {
            persist_credentials(base_url, username, password).await
        }
        Some(s) => Err(classify_register_error(s, &body).to_string()),
    }
}

/// 手填已有账号：**先 login 校验，成功才写盘**（Review Focus 2）。
///
/// 这条路径是本批次的核心交付：CloudCLI 单用户硬锁，已用官方桌面版或终端注册过的
/// 用户会卡在「needsSetup=false 但灵妙不知道密码」的中间态，而仅有的替代出路是
/// 清空重置（毁掉已有账号与会话索引）。
#[tauri::command]
pub async fn cloudcli_verify_and_save_credentials(
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let username = username.trim().to_string();
    let base_url = base_url.trim().to_string();
    if username.is_empty() || password.is_empty() {
        return Err("cloudcli.credentials.empty".into());
    }
    // 校验用的地址与将要写盘的 base_url 必须是同一个，否则会「校验了 A、存了 B」。
    let probe_cfg = CloudCliConfig {
        base_url: base_url.clone(),
        username: username.clone(),
        password: password.clone(),
    };
    let base = resolve_base_url(Some(&probe_cfg));
    let url = format!("{}/api/auth/login", base.trim_end_matches('/'));
    let (status, _) = anon_request(
        reqwest::Method::POST,
        &url,
        Some(serde_json::json!({ "username": username, "password": password })),
    )
    .await;
    if !login_authorizes_persist(status) {
        return Err(classify_login_error(status).to_string());
    }
    persist_credentials(base_url, username, password).await
}

/// 写盘 + 作废旧 token。**只应被已完成校验的路径调用。**
async fn persist_credentials(
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let cfg = CloudCliConfig {
        base_url,
        username,
        password,
    };
    tokio::task::spawn_blocking(move || save_config_to_disk(&cfg))
        .await
        .map_err(|e| e.to_string())??;
    // 换了账号，旧 token 作废。
    *TOKEN_CACHE.lock() = None;
    Ok(())
}

/// 签发 api key。返回明文——CloudCLI 只在创建时给一次，之后库里只存哈希前缀之外无法回看。
///
/// 能力边界有限（实测）：`ck_` key 对 `/api/providers/*` 与 WS 一律 401，
/// 只对 `POST /api/agent` 有效。前端必须把这点说清，否则用户会拿它去配接管。
#[tauri::command]
pub async fn cloudcli_create_api_key(key_name: String) -> Result<String, String> {
    let key_name = key_name.trim().to_string();
    if key_name.is_empty() {
        return Err("cloudcli.apiKey.nameRequired".into());
    }
    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "cloudcli.credentials.missing".to_string())?;
    let url = format!(
        "{}/api/settings/api-keys",
        resolve_base_url(Some(&cfg)).trim_end_matches('/')
    );
    let (status, body) = authed_request_with_body(
        reqwest::Method::POST,
        &url,
        &cfg,
        Some(serde_json::json!({ "keyName": key_name })),
    )
    .await?;
    match status {
        Some(s) if (200..300).contains(&s) => parse_api_key(&body),
        // 纯 i18n key，不拼状态码——`t()` 查不到 key 时原样返回，拼了码用户会看到
        // 「cloudcli.apiKey.failed:500」这串字面量。
        Some(_) => Err("cloudcli.apiKey.failed".into()),
        None => Err("cloudcli.login.unreachable".into()),
    }
}

/// 备份并删除 `auth.db`，返回备份路径（库不存在时返回空串）。
///
/// **备份必须在删除之前落地，且备份失败必须中止**（Review Focus 4）。顺序反了、
/// 或备份失败仍继续删，用户的两万多条会话索引就无法挽回了。
///
/// 用 `copy` 而非 `rename`：rename 跨卷会失败，而失败必须在删库**之前**暴露出来。
///
/// 抽成独立函数以便测试——重置不可逆，这个顺序不能只靠手动联调守着。
fn reset_auth_db(db: &std::path::Path, now_ms: i64) -> Result<String, String> {
    if !db.exists() {
        // 装了没跑过：用户的目标「清掉 CloudCLI 数据」已经达成，不是错误。
        return Ok(String::new());
    }
    let backup = backup_path_for(db, now_ms);
    std::fs::copy(db, &backup).map_err(|e| format!("备份 auth.db 失败: {e}"))?;
    std::fs::remove_file(db).map_err(|e| format!("删除 auth.db 失败: {e}"))?;
    Ok(backup.to_string_lossy().to_string())
}

/// 清空重置：停服务 → 等进程真退 → 备份 `auth.db` → 删库 → 删本地凭据。
///
/// 顺序是硬要求（Review Focus 4）：SQLite 被占用时删文件在 macOS 上会成功，
/// 但进程仍持有旧 fd，表现为「重置后服务还在用老账号」。
///
/// `auth.db` 名为 auth，实际含会话索引（实测本机 24256 条）、项目列表、JWT secret、
/// api keys、偏好与 vapid keys，所以备份是强制的，返回备份路径给前端展示。
/// `~/.claude/projects/` 下的 transcript 本体不受影响。
#[tauri::command]
pub async fn cloudcli_reset() -> Result<String, String> {
    // 服务在跑且不是我们的 → 拒绝。我们停不了别人的进程，带着占用去删库等于埋坑。
    let status = service::cloudcli_service_status().await?;
    if status.running {
        if !status.owned_by_us {
            return Err("cloudcli.reset.externalRunning".into());
        }
        service::cloudcli_stop_service().await?;
        if !service::wait_service_gone(10_000).await {
            return Err("cloudcli.reset.stopTimeout".into());
        }
    }

    let db = service::auth_db_path().ok_or_else(|| "cloudcli.reset.noHome".to_string())?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    let backup = tokio::task::spawn_blocking(move || reset_auth_db(&db, now_ms))
        .await
        .map_err(|e| e.to_string())??;

    // 本地凭据也要清，否则面板仍显示「已接入」而服务那边账号已经不存在了。
    tokio::task::spawn_blocking(|| {
        if let Ok(p) = config_path() {
            let _ = std::fs::remove_file(p);
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    *TOKEN_CACHE.lock() = None;

    Ok(backup)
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

    // ── 批次 1：认证与服务 ───────────────────────────────────────────────────
    //
    // 纯判定函数的测试跟着代码放在 `auth.rs` / `service.rs` 各自的 tests 模块里；
    // 这里只留跨模块的契约测试。

    #[test]
    fn two_response_shapes_coexist_without_mixing() {
        // 本模块同时打两种形状的端点，混用会在运行时静默取空：
        //   /api/providers/* 包 {success,data} 信封
        //   /api/auth/* 与 /api/settings/* 直出
        // 这条测试把「两种形状并存」钉住，防止将来统一成一种解析。
        let enveloped = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":true,
            "canHandBack":false,"handedOffAt":null,"reason":"OK"}}"#;
        assert!(parse_eligibility(enveloped).is_ok());

        let bare_key = r#"{"success":true,"apiKey":{"id":7,"keyName":"n","apiKey":"ck_abc"}}"#;
        assert_eq!(parse_api_key(bare_key).expect("应解析"), "ck_abc");
        assert!(!parse_needs_setup(r#"{"needsSetup":false}"#).expect("应解析"));

        // 交叉喂：各自都认不出对方的形状，而不是解成空值
        assert!(parse_api_key(enveloped).is_err());
        assert!(parse_eligibility(bare_key).is_err());
    }

    /// 错密码必须被拒且**不落盘**（Review Focus 2），对密码则落盘且权限 0600。
    ///
    /// 默认不跑：它会改写 `~/.lingmiao/cloudcli.json`。跑法——
    /// `cargo +stable test cloudcli::tests::live_hand_fill -- --ignored --nocapture`
    /// 前置：服务在跑、已有可用凭据（本测试会先读出来，结束时写回）。
    #[tokio::test]
    #[ignore = "会改写本机凭据文件，手动联调用"]
    async fn live_hand_fill_rejects_wrong_password_without_persisting() {
        let Some(original) = load_config() else {
            eprintln!("本机没有已配凭据，跳过（这条要用真账号验）");
            return;
        };
        let snapshot = std::fs::read_to_string(config_path().expect("路径可取")).expect("可读");

        // 1. 错密码 → 必须报 badCredentials，且磁盘内容一字不变
        let err = cloudcli_verify_and_save_credentials(
            String::new(),
            original.username.clone(),
            "definitely-not-the-password".to_string(),
        )
        .await
        .expect_err("错密码必须被拒");
        assert_eq!(err, "cloudcli.login.badCredentials", "错密码的报错要能区分");
        let after_bad = std::fs::read_to_string(config_path().expect("路径可取")).expect("可读");
        assert_eq!(after_bad, snapshot, "校验失败绝不能写盘");

        // 2. 对密码 → 落盘，且权限收紧到 0600（文件含明文密码）
        cloudcli_verify_and_save_credentials(
            String::new(),
            original.username.clone(),
            original.password.clone(),
        )
        .await
        .expect("对密码应能写盘");
        let reloaded = load_config().expect("写盘后应能读回");
        assert_eq!(reloaded.username, original.username);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(config_path().expect("路径可取"))
                .expect("可读")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "含明文密码的文件必须 0600，实际 {mode:o}");
        }
        eprintln!("手填路径实测通过：错密码未写盘，对密码落盘且 0600");
    }

    /// 对真服务的联调，默认不跑。
    ///
    /// 跑法：`cargo +stable test cloudcli -- --ignored --nocapture`
    /// 本机预期（已注册 + 凭据已配）：服务在跑时
    /// `reachable=true, needsSetup=false, credentialsSaved=true, loginOk=true`；
    /// 停掉服务后 `reachable=false` 且其余为 `None`，**且不报错**（Review Focus 1）。
    #[tokio::test]
    #[ignore = "需要本机 CloudCLI 服务，手动联调用"]
    async fn live_auth_status_degrades_instead_of_erroring() {
        let st = cloudcli_auth_status().await.expect("服务没跑也不该报错");
        eprintln!("auth_status = {st:?}");
        if st.reachable {
            assert!(st.needs_setup.is_some(), "可达时应能取到 needsSetup");
        } else {
            // 不可达时三项全部无结论，面板据此显示「未运行」而非空白
            assert!(st.needs_setup.is_none());
            assert!(st.login_ok.is_none());
        }
        // credentialsSaved 只看本地文件，与服务是否可达无关
        eprintln!("credentials_saved = {}", st.credentials_saved);
    }

    #[test]
    fn reset_backs_up_before_deleting() {
        // Review Focus 4 的一半：备份必须在删除之前落地。顺序反了的后果是
        // 「库删了、备份没写成」——而重置不可逆，这是无法挽回的。
        let dir = tempfile::tempdir().expect("临时目录");
        let db = dir.path().join("auth.db");
        std::fs::write(&db, b"fake-sqlite-contents").expect("写入");

        let backup = reset_auth_db(&db, 1792900000000).expect("应成功");
        assert!(!db.exists(), "库应已删除");
        let backup = std::path::Path::new(&backup);
        assert!(backup.exists(), "备份应存在");
        assert_eq!(
            std::fs::read(backup).expect("可读"),
            b"fake-sqlite-contents",
            "备份内容必须是删除前的原文"
        );
    }

    #[test]
    fn reset_aborts_without_deleting_when_backup_fails() {
        // 备份失败必须在删库之前暴露出来。先删后备份、或备份失败仍继续删，
        // 都会让用户的两万多条会话索引无法挽回。
        let dir = tempfile::tempdir().expect("临时目录");
        let db = dir.path().join("auth.db");
        std::fs::write(&db, b"precious").expect("写入");
        // 让备份目标路径变成一个已存在的目录 → copy 必然失败
        std::fs::create_dir(backup_path_for(&db, 7)).expect("造障碍");

        assert!(reset_auth_db(&db, 7).is_err(), "备份失败必须报错");
        assert!(db.exists(), "备份失败时绝不能删库");
        assert_eq!(std::fs::read(&db).expect("可读"), b"precious");
    }

    #[test]
    fn reset_on_missing_db_is_not_an_error() {
        // 库还没建过（装了没跑过）时重置应是无操作，而不是报错——
        // 用户的目标「清掉 CloudCLI 数据」已经达成了。
        let dir = tempfile::tempdir().expect("临时目录");
        let db = dir.path().join("auth.db");
        assert_eq!(reset_auth_db(&db, 1).expect("不该报错"), "");
    }

    #[test]
    fn only_a_successful_login_authorizes_writing_credentials_to_disk() {
        // Review Focus 2：先写盘再校验会把一个错密码永久留在 ~/.lingmiao/cloudcli.json，
        // 之后每次窗口获焦的对账都静默 401，而用户没有任何线索知道密码存错了。
        assert!(login_authorizes_persist(Some(200)));
        assert!(login_authorizes_persist(Some(201)));
        // 密码错 → 不写
        assert!(!login_authorizes_persist(Some(401)));
        // 服务不可达 → 不写。无法校验的凭据不该落盘（下次对账同样静默 401）。
        assert!(!login_authorizes_persist(None));
        // 5xx → 不写
        assert!(!login_authorizes_persist(Some(500)));
    }
}
