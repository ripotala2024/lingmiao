//! CloudCLI 会话接管的 HTTP 客户端与凭据存储。
//!
//! 骨架照 `happy.rs`：reqwest + 三级 URL 回退 + `spawn_blocking` 包文件 I/O。
//! 与 happy 的区别是这里要存密码——CloudCLI 的 `/api/providers/*` 全部走
//! `authenticateToken` 中间件（JWT Bearer，7 天过期不可吊销），没有 CLI 能代管 token，
//! 所以凭据落 `~/.lingmiao/cloudcli.json`（0600），JWT 只在进程内缓存。

mod auth;
/// 同理：会话发现命令须以 `cloudcli::discover::*` 完整路径注册。
pub mod discover;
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
/// 同理：会话改名命令须以 `cloudcli::names::*` 完整路径注册。
pub mod names;
/// 同理：远程条目命令须以 `cloudcli::remotes::*` 完整路径注册。
pub mod remotes;
/// Read-only project/session snapshot used by the APP workbench adapter.
pub mod workspace;
pub mod embedded;
/// `#[tauri::command]` 会连带生成 `__cmd__*` 宏，而 `pub use` 带不走宏——
/// 服务相关命令必须以 `cloudcli::service::*` 的完整路径注册到 `invoke_handler!`。
pub mod service;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

pub use auth::CloudCliAuthStatus;
/// 灵妙私有发布清单的地址。`app_settings::latest_version_source` 要用它查
/// latest——那个 json 的 `latest` 字段是更新检测的权威来源，而 npm registry
/// 上同名包是上游官版，版本号跟我们的私有版不可比。
pub(crate) use install::CLOUDCLI_VERSIONS_JSON;

use auth::{
    backup_path_for, classify_login_error, classify_register_error, parse_api_key,
    parse_needs_setup,
};

/// 本机 CloudCLI 的默认地址。服务自己默认监听 3001（`server/index.ts::SERVER_PORT`）。
const DEFAULT_BASE_URL: &str = "http://127.0.0.1:3001";

/// 所有请求的超时。与 `happy.rs::fetch_daemon_children` 一致。
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// 一个 token 属于谁。**必须同时含地址与用户名**：
///
/// - 只有 `base_url`：同一台机器换了账号（用户改了密码）时地址不变而 token 该作废；
/// - 只有 `username`：本机与远程机可能是同一个用户名，而两边的 JWT secret 是各自
///   `auth.db` 里生成的。
///
/// `username` **不做大小写归一化**——CloudCLI 按原串查库，归一化会把两个不同账号
/// 合成一个缓存项。
#[derive(Hash, PartialEq, Eq, Clone, Debug)]
struct TokenKey {
    base_url: String,
    username: String,
}

/// 缓存键的唯一产地。读写两侧必须都走它，否则「写进去的键」与「读出来的键」
/// 可能不同，缓存永不命中（静默，只表现为每次点击多一次登录往返）。
fn token_key(base_url: &str, username: &str) -> TokenKey {
    TokenKey {
        // 尾斜杠不是另一台机器。marker 的 url 可能带，用户手填的更可能带。
        base_url: base_url.trim().trim_end_matches('/').to_string(),
        username: username.to_string(),
    }
}

/// 进程内 JWT 缓存。**不落盘**——token 7 天过期且不可吊销，写进文件只是多一处泄露面。
///
/// **按 `(base_url, username)` 分区**（批次 4）：远程服务器列表让「多台机器各有自己的
/// token」成为常态，而单值缓存会把本机 token 注入远程页面——两边的 token 都是合法的
/// 7 天 JWT，`token_usable` 对两者都返回 true，所以表现不是报错，是「远程显示在线、
/// 点开停在登录页」，而卡片上刚写着「凭据已校验」。
///
/// `parking_lot::Mutex::const_new` 对 `HashMap` 不可用（`HashMap::new` 不是 const fn），
/// 所以用 `LazyLock` 包一层。
static TOKEN_CACHE: LazyLock<Mutex<HashMap<TokenKey, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// ── 配置与凭据 ───────────────────────────────────────────────────────────────

/// 一台用户自备的远程 CloudCLI 服务器。含明文密码，与本机凭据存同一个 0600 文件。
///
/// **`id` 由我们生成，不是用户填的名字**：它决定 webview 的窗口 label，而 label 必须是
/// 条目的确定函数（名字可改、可重复）。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub(super) struct CloudCliRemote {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(rename = "baseUrl")]
    pub(super) base_url: String,
    pub(super) username: String,
    pub(super) password: String,
}

/// `~/.lingmiao/cloudcli.json` 的内容。含明文密码，文件权限必须 0600。
///
/// **远程条目与本机凭据存同一个文件**：它已经是 0600 且只有本模块读写，另开一个文件
/// 就是第二处要记得设权限的地方，而漏设一次就是明文密码 0644。
///
/// **迁移**：旧文件没有 `remotes`，`#[serde(default)]` 读成空数组，不需要迁移代码。
/// 反向不兼容（新文件被旧版灵妙读到时 `remotes` 被忽略、下次写盘时丢失）——降级场景，
/// 不处理，CHANGELOG 注明。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub(super) struct CloudCliConfig {
    /// 服务地址。空串表示「按服务 marker / 默认值回退」。
    #[serde(rename = "baseUrl", default)]
    base_url: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    pub(super) remotes: Vec<CloudCliRemote>,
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

/// 本机凭据是否齐全。**只对本机路径成立**——远程条目有自己的凭据，不受这个判据约束。
fn local_credentials_present(cfg: &CloudCliConfig) -> bool {
    !cfg.username.is_empty() && !cfg.password.is_empty()
}

impl CloudCliConfig {
    /// 本机账号。字段保持私有（密码不该被模块外随手读写），这两个读取器给
    /// `webview.rs` 的本机分支用。
    pub(super) fn local_username(&self) -> &str {
        &self.username
    }

    pub(super) fn local_password(&self) -> &str {
        &self.password
    }
}

/// 只读文件 + 解析，**不判本机凭据是否齐全**。接受路径参数以便测试。
fn load_config_at(path: &Path) -> Option<CloudCliConfig> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// 整份配置（含远程条目），**不判本机凭据**。
///
/// 远程条目的消费方必须用这个而不是 `load_config`：后者在本机凭据为空时返回 `None`，
/// 那是本机的判据。只登记了远程机、没配本机账号的用户，用 `load_config` 会把
/// 远程条目一起读成不存在。
fn load_config_raw() -> Option<CloudCliConfig> {
    load_config_at(&config_path().ok()?)
}

/// 读不到、解析失败、字段残缺一律视为「未配置」。配置缺失是常态（Spec A 未落地前
/// 多数用户不会配），不是错误。
///
/// **本机凭据的语义**：返回 `Some` 即「本机账号可用」。远程条目请走 `load_config_raw`。
fn load_config() -> Option<CloudCliConfig> {
    let cfg = load_config_raw()?;
    if !local_credentials_present(&cfg) {
        return None;
    }
    Some(cfg)
}

/// 写一份配置到指定路径并收紧权限。接受路径参数而非内部算 `config_path()`，
/// 否则权限那条测试会去写用户真实的 `~/.lingmiao/cloudcli.json`。
fn write_config_at(path: &Path, cfg: &CloudCliConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(path, body).map_err(|e| e.to_string())?;
    // 含明文密码，必须收紧到仅所有者可读写。Windows 无 POSIX 位，跳过。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn save_config_to_disk(cfg: &CloudCliConfig) -> Result<(), String> {
    write_config_at(&config_path()?, cfg)
}

/// 清空重置后该留下什么：本机三字段清空，**远程条目保留**。
///
/// 重置的管辖范围是本机的 CloudCLI 账号与会话索引。远程机的账号我们根本动不了
/// （§4 硬约束），连带删掉等于用一个本机动作擦掉用户手填的几台服务器凭据，
/// 而那个动作的文案承诺的只是「清本地凭据」。
/// 换本机凭据后该写盘的配置：三字段替换，**远程条目原样带过来**。
///
/// 两条写盘路径（`cloudcli_save_config` / `persist_credentials`）都是整体覆写文件，
/// 不带上既有 `remotes` 就是「改一次本机密码，用户登记的远程机全没了」——不报错，
/// 只是列表空了。
fn config_with_local_credentials(
    existing: Option<&CloudCliConfig>,
    base_url: String,
    username: String,
    password: String,
) -> CloudCliConfig {
    CloudCliConfig {
        base_url,
        username,
        password,
        remotes: existing.map(|c| c.remotes.clone()).unwrap_or_default(),
    }
}

/// 落盘执行「清本机凭据、保留远程条目」。**失败必须报出来。**
///
/// 调用它的 `cloudcli_reset` 此前已经备份并删掉了 `auth.db`——不可逆、已经做了。
/// 这一步失败却照样返回 `Ok` 的话，用户看到的是「重置成功 + 备份路径」，而磁盘上
/// 明文密码还在、面板仍显示「已接入」一个不复存在的账号。
///
/// `remotes` 非空时这一步是**写**文件（比删文件更容易失败），所以它比原来那句
/// `let _ = remove_file(..)` 更需要把结果带出来。
fn clear_local_credentials_at(path: &Path, cfg: &CloudCliConfig) -> Result<(), String> {
    if cfg.remotes.is_empty() {
        // 留一个全空的 json 会让 `load_config` 返回 `None` 而文件还在，
        // 行为等价但多一个让人困惑的残留文件。
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            // 本来就没有这个文件 → 用户的目标已经达成，不是错误。
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("清除本地凭据失败: {e}")),
        }
    } else {
        write_config_at(path, &config_after_local_reset(cfg))
    }
}

fn config_after_local_reset(cfg: &CloudCliConfig) -> CloudCliConfig {
    CloudCliConfig {
        base_url: String::new(),
        username: String::new(),
        password: String::new(),
        remotes: cfg.remotes.clone(),
    }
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
/// CloudCLI 服务端允许 `[A-Za-z0-9._-]`（含历史会话中的点号），因此 APP
/// 适配器必须与服务端契约一致，同时拒绝路径分隔符、查询片段和控制字符。
///
/// `names.rs` 也用它过滤批量入参——那条路径同样把 id 拼进 URL 路径。
fn validate_session_id(id: &str) -> Result<(), String> {
    // Keep the APP-side gate aligned with CloudCLI's SESSION_ID_PATTERN:
    // /^[a-zA-Z0-9._-]{1,120}$/.
    if id.is_empty() || id.len() > 120 {
        return Err("session id 长度非法".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err("session id 含非法字符".into());
    }
    Ok(())
}

/// 接管三端点的 URL。**前缀是 `/api/providers`**——设计文档省略了它，漏掉直接 404。
///
/// 用 URL 的 path segments 追加路由，保留反向代理的既有 path 前缀并拒绝
/// userinfo/query/fragment。旧的字符串拼接会把 `https://host/cloudcli` 误写成
/// `https://host/api/...`，在带前缀部署上静默 404。
fn build_handoff_url(base: &str, session_id: &str, suffix: &str) -> Result<String, String> {
    validate_session_id(session_id)?;
    if !matches!(suffix, "handoff-eligibility" | "handoff" | "handback") {
        return Err("cloudcli.launch.badAddress".into());
    }
    let mut url = reqwest::Url::parse(base.trim())
        .map_err(|_| "cloudcli.launch.badAddress".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("cloudcli.launch.badAddress".into());
    }
    url.path_segments_mut()
        .map_err(|_| "cloudcli.launch.badAddress".to_string())?
        .pop_if_empty()
        .extend(["api", "providers", "sessions", session_id, suffix]);
    Ok(url.to_string())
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
async fn fetch_token_uncached(client: &reqwest::Client, cfg: &CloudCliConfig) -> Result<String, String> {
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
    Ok(token)
}

// Legacy callers may cache tokens. Scoped workspace reads use the uncached
// login so a late response cannot repopulate a deleted credential's cache.
async fn fetch_token(client: &reqwest::Client, cfg: &CloudCliConfig) -> Result<String, String> {
    let token = fetch_token_uncached(client, cfg).await?;
    // 写缓存的键与读缓存的键必须由同一个 `token_key()` 算出——两处各拼一遍的后果是
    // 缓存永不命中，而那是静默的（只多一次登录往返）。
    //
    // 地址用 `resolve_base_url(Some(cfg))` 的结果而不是 `cfg.base_url`：本机条目的
    // `base_url` 常常是空串（表示「跟随服务 marker」），用空串作键会让所有本机
    // 请求共用一个键，而 marker 换端口后那个键指向的 token 已经属于另一台服务。
    let base = resolve_base_url(Some(cfg));
    TOKEN_CACHE
        .lock()
        .insert(token_key(&base, &cfg.username), token.clone());
    Ok(token)
}

/// 作废一个 target 的缓存 token。
///
/// **只移除那一个键**，不清空整表：清空会把别的 target 的有效 token 一起扔掉，
/// 代价是多余的登录往返。不致命，但没必要。
fn invalidate_token(base_url: &str, username: &str) {
    TOKEN_CACHE.lock().remove(&token_key(base_url, username));
}

async fn cached_or_fresh_token(
    client: &reqwest::Client,
    cfg: &CloudCliConfig,
) -> Result<String, String> {
    // 缓存命中还要过一道过期判定。原本只靠 401 自愈，但**注入 webview 不发请求**，
    // 没有 401 可触发——过期 token 注进去是「页面停在登录页」而非报错（见 jwt.rs）。
    // 对既有的发请求路径，这是把「拿旧 token → 吃 401 → 重登 → 重发」换成
    // 「判出过期 → 直接重登 → 发一次」，少一个往返，行为等价。
    let key = token_key(&resolve_base_url(Some(cfg)), &cfg.username);
    let cached = TOKEN_CACHE.lock().get(&key).cloned();
    if let Some(t) = cached {
        if jwt::token_usable(&t, chrono::Utc::now().timestamp()) {
            return Ok(t);
        }
    }
    fetch_token(client, cfg).await
}

/// 返回一个**当下可用**的 JWT，供 webview 入口注入。缓存里有且没过期就用它，
/// 否则按给定的凭据重登。
///
/// 取代批次 3 的 `launch_token()`（它只认本机配置）：远程条目的地址与凭据来自
/// `config.remotes` 里的那一条，而缓存必须按 target 分区（见 `TOKEN_CACHE`）。
// 唯一消费者是 `webview::cloudcli_open_window`。
pub(super) async fn launch_token_for(
    base_url: &str,
    username: &str,
    password: &str,
) -> Result<String, String> {
    let cfg = CloudCliConfig {
        base_url: base_url.to_string(),
        username: username.to_string(),
        password: password.to_string(),
        remotes: Vec::new(),
    };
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
            invalidate_token(&resolve_base_url(Some(cfg)), &cfg.username);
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
    app: tauri::AppHandle,
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let _guard = webview::LOCAL_WINDOW_GATE.lock().await;
    webview::revoke_local_windows(&app)?;
    cloudcli_save_config_impl(base_url, username, password).await
}

async fn cloudcli_save_config_impl(
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    if username.trim().is_empty() || password.is_empty() {
        return Err("用户名与密码不能为空".into());
    }
    let base_url = base_url.trim().to_string();
    let username = username.trim().to_string();
    let cfg = tokio::task::spawn_blocking({
        let base_url = base_url.clone();
        let username = username.clone();
        let password = password.clone();
        move || {
            let cfg =
                config_with_local_credentials(load_config_raw().as_ref(), base_url, username, password);
            save_config_to_disk(&cfg).map(|_| cfg)
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    // 换了地址或账号，这个 target 的旧 token 作废。只移除它那一个键——
    // 清空整表会把别的 target 的有效 token 一起扔掉。
    invalidate_token(&resolve_base_url(Some(&cfg)), &username);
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
    )?;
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
    let url = build_handoff_url(&resolve_base_url(Some(&cfg)), &session_id, "handoff")?;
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
    let url = build_handoff_url(&resolve_base_url(Some(&cfg)), &session_id, "handback")?;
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
    app: tauri::AppHandle,
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let _guard = webview::LOCAL_WINDOW_GATE.lock().await;
    webview::revoke_local_windows(&app)?;
    cloudcli_register_impl(base_url, username, password).await
}

async fn cloudcli_register_impl(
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
    // `remotes` 留空：这份配置只用来算地址（`resolve_base_url`），不写盘。
    let probe_cfg = CloudCliConfig {
        base_url: base_url.clone(),
        username: username.clone(),
        password: password.clone(),
        remotes: Vec::new(),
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
    app: tauri::AppHandle,
    base_url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let _guard = webview::LOCAL_WINDOW_GATE.lock().await;
    webview::revoke_local_windows(&app)?;
    cloudcli_verify_and_save_credentials_impl(base_url, username, password).await
}

async fn cloudcli_verify_and_save_credentials_impl(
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
    // `remotes` 留空：只用来算地址，不写盘。
    let probe_cfg = CloudCliConfig {
        base_url: base_url.clone(),
        username: username.clone(),
        password: password.clone(),
        remotes: Vec::new(),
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
    let cfg = tokio::task::spawn_blocking({
        let username = username.clone();
        move || {
            // 既有的远程条目必须带过来——这条路径是整体覆写文件。
            let cfg =
                config_with_local_credentials(load_config_raw().as_ref(), base_url, username, password);
            save_config_to_disk(&cfg).map(|_| cfg)
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    // 换了账号，这个 target 的旧 token 作废。
    invalidate_token(&resolve_base_url(Some(&cfg)), &username);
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
pub async fn cloudcli_reset(app: tauri::AppHandle) -> Result<String, String> {
    service::require_native_home()?;
    let _guard = webview::LOCAL_WINDOW_GATE.lock().await;
    webview::revoke_local_windows(&app)?;
    cloudcli_reset_impl().await
}

async fn cloudcli_reset_impl() -> Result<String, String> {
    service::verify_supervisor_before_reset().await?;
    // 服务在跑且不是我们的 → 拒绝。我们停不了别人的进程，带着占用去删库等于埋坑。
    let status = service::cloudcli_service_status().await?;
    if status.running && !status.owned_by_us {
        return Err("cloudcli.reset.externalRunning".into());
    }
    if status.running || status.supervised {
        service::cloudcli_stop_service().await?;
        if !service::wait_service_gone(10_000).await {
            return Err("cloudcli.reset.stopTimeout".into());
        }
    }

    if service::local_port_occupied(3001).await? || match status.port {
        Some(port) if port != 3001 => service::local_port_occupied(port).await?,
        _ => false,
    } { return Err("cloudcli.reset.externalRunning".into()); }
    let db = service::auth_db_path().ok_or_else(|| "cloudcli.reset.noHome".to_string())?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    let backup = tokio::task::spawn_blocking(move || reset_auth_db(&db, now_ms))
        .await
        .map_err(|e| e.to_string())??;

    // 本地凭据也要清，否则面板仍显示「已接入」而服务那边账号已经不存在了。
    //
    // **但远程条目要留下**（批次 4）：重置的管辖范围是本机账号与会话索引，远程机的
    // 账号我们根本动不了。`remotes` 为空时才删文件——留一个全空的 json 会让
    // `load_config` 返回 `None` 而文件还在，行为等价但多一个让人困惑的残留文件。
    let local_target = tokio::task::spawn_blocking(|| {
        let path = config_path()?;
        // 没有配置文件 → 本机凭据本来就没有，无事可清。
        let Some(cfg) = load_config_at(&path) else {
            return Ok(None);
        };
        // 作废哪个键要在清空字段**之前**算出来——清完就不知道本机账号是谁了。
        let target = (resolve_base_url(Some(&cfg)), cfg.username.clone());
        clear_local_credentials_at(&path, &cfg)?;
        Ok::<_, String>(Some(target))
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some((base, username)) = local_target {
        invalidate_token(&base, &username);
    }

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
            remotes: Vec::new(),
        };
        assert_eq!(resolve_base_url(Some(&cfg)), "http://10.0.0.5:9000");
        // 配置留空 → 回退（marker 存在时用它，否则默认值）；两者都是合法 http 前缀
        let blank = CloudCliConfig {
            base_url: "  ".into(),
            username: "u".into(),
            password: "p".into(),
            remotes: Vec::new(),
        };
        assert!(resolve_base_url(Some(&blank)).starts_with("http"));
    }

    #[test]
    fn config_status_never_leaks_password() {
        let cfg = CloudCliConfig {
            base_url: "http://x:1".into(),
            username: "u".into(),
            password: "secret-pw".into(),
            remotes: Vec::new(),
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
    fn builds_endpoint_urls_with_api_providers_prefix_and_preserves_proxy_path() {
        // 设计文档省略了 /api/providers 前缀，漏了会 404
        assert_eq!(
            build_handoff_url("http://127.0.0.1:3001/", "abc", "handoff-eligibility").unwrap(),
            "http://127.0.0.1:3001/api/providers/sessions/abc/handoff-eligibility"
        );
        assert_eq!(
            build_handoff_url("https://box.example/cloudcli/", "abc", "handoff").unwrap(),
            "https://box.example/cloudcli/api/providers/sessions/abc/handoff"
        );
        assert!(build_handoff_url("https://user:pass@box.example", "abc", "handoff").is_err());
        assert!(build_handoff_url("https://box.example?next=/login", "abc", "handoff").is_err());
    }

    #[test]
    fn rejects_session_id_with_path_traversal() {
        // session_id 直接拼进 URL；"../.." 会打到别的端点
        assert!(validate_session_id("ab/cd").is_err());
        assert!(validate_session_id("../secrets").is_err());
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("legacy.session.1").is_ok());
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
        let err = cloudcli_verify_and_save_credentials_impl(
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
        cloudcli_verify_and_save_credentials_impl(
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

    /// **Review Focus 1 在真实 token 上的验证。**
    ///
    /// 分区逻辑有纯函数单测（`token_key` 的四种情形），但那些只证明「键不同」。
    /// 这条证明的是**真的登录一次、真的拿到一个合法 JWT 之后，另一个 target 的查询
    /// 不会命中它**——也就是「点了本机再点远程，不会把本机 token 注入远程页面」。
    ///
    /// 本机服务充当「本机」，一个假的远程地址充当「远程机」（它不需要可达：判据是
    /// 缓存里有没有它的键，而不是能不能登上去）。
    #[tokio::test]
    #[ignore = "需要本机 CloudCLI 服务与已配凭据，手动联调用"]
    async fn live_a_real_local_token_never_satisfies_a_remote_target() {
        let Some(cfg) = load_config() else {
            eprintln!("本机凭据未配置，跳过");
            return;
        };
        let local_base = resolve_base_url(Some(&cfg));
        let username = cfg.local_username().to_string();

        // 真登录一次，拿一个真 token 进缓存。
        let token = launch_token_for(&local_base, &username, cfg.local_password())
            .await
            .expect("本机该能登上去");
        assert!(token.starts_with("ey"), "该是个 JWT: {}", &token[..2.min(token.len())]);
        assert!(
            jwt::token_usable(&token, chrono::Utc::now().timestamp()),
            "刚拿到的 token 必须判为可用——这正是不分区时会被远程 target 误用的原因",
        );

        let cache = TOKEN_CACHE.lock();
        let local_key = token_key(&local_base, &username);
        assert!(cache.contains_key(&local_key), "本机的键该在缓存里");

        // 同一个用户名、不同机器 → 必须是另一个键，缓存里不该有它。
        let remote_key = token_key("https://box.example.com", &username);
        assert!(
            !cache.contains_key(&remote_key),
            "远程 target 命中了本机的 token —— 这就是「远程显示在线、点开停在登录页」的真因",
        );
        // 同一台机器、另一个账号 → 同样是另一个键。
        let other_account = token_key(&local_base, "someone-else");
        assert!(!cache.contains_key(&other_account), "换账号必须换键");
        // 尾斜杠不是另一台机器（否则每次点击多一次登录往返）。
        assert!(
            cache.contains_key(&token_key(&format!("{local_base}/"), &username)),
            "尾斜杠该归一化到同一个键",
        );
        eprintln!("缓存里有 {} 个 target 的 token", cache.len());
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

    #[test]
    fn the_token_cache_never_serves_one_targets_token_to_another() {
        // Review Focus 1：本机与远程机的 JWT secret 是各自 auth.db 里生成的，
        // 两边的 token 都是合法的 7 天 JWT，所以 token_usable 对两者都返回 true。
        // 不分区就是「点了本机再点远程」把本机 token 注入远程页面 → 吃 401 →
        // 停在登录页，而卡片上写着「凭据已校验」。
        assert_ne!(
            token_key("http://127.0.0.1:3001", "me"),
            token_key("https://box.example.com", "me"),
        );
        // 同一台机器换了账号，旧 token 必须作废——base_url 不变而 token 该换，
        // 所以键里必须有 username。
        assert_ne!(
            token_key("http://127.0.0.1:3001", "me"),
            token_key("http://127.0.0.1:3001", "someone-else"),
        );
    }

    #[test]
    fn a_trailing_slash_is_not_a_different_target() {
        // marker 的 url 可能带尾斜杠、用户手填的更可能带。同一台机器被当成两个 target
        // 的后果不是出错，是每次点击都多一次登录往返——静默的浪费，没人会发现。
        assert_eq!(
            token_key("http://127.0.0.1:3001/", "me"),
            token_key("http://127.0.0.1:3001", "me"),
        );
    }

    #[test]
    fn usernames_differing_only_in_case_are_different_targets() {
        // CloudCLI 的用户名大小写敏感（上游按原串查库）。归一化成小写会把两个
        // 不同账号合成一个缓存项 → 互相串台。
        assert_ne!(token_key("http://x:1", "Me"), token_key("http://x:1", "me"));
    }

    #[test]
    fn an_old_config_without_remotes_reads_as_an_empty_list() {
        // 存量用户的 cloudcli.json 没有 remotes 字段。读不出来就 Err 的话，
        // 升级后整个面板会把「已配好的本机凭据」显示成未配置。
        let old = r#"{"baseUrl":"","username":"me","password":"pw"}"#;
        let cfg: CloudCliConfig = serde_json::from_str(old).expect("旧 schema 必须能读");
        assert!(cfg.remotes.is_empty());
        assert_eq!(cfg.username, "me");
    }

    #[test]
    fn saving_keeps_the_file_owner_only() {
        // Review Focus 7：schema 改动会重写写盘路径，而 0600 是那里一行 cfg(unix) 的事。
        // 漏掉它不会报错、不会有别的测试变红，后果是明文密码 0644。
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("cloudcli.json");
            let cfg = CloudCliConfig {
                base_url: String::new(),
                username: "me".into(),
                password: "pw".into(),
                remotes: vec![CloudCliRemote {
                    id: "r1".into(),
                    name: "box".into(),
                    base_url: "https://box.example.com".into(),
                    username: "me".into(),
                    password: "remote-pw".into(),
                }],
            };
            write_config_at(&path, &cfg).unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "含明文密码的文件必须 0600");
        }
    }

    #[test]
    fn a_reset_clears_the_local_account_but_keeps_the_remote_list() {
        // 重置的目标是本机的 CloudCLI 账号与会话索引。远程机的账号不在它的管辖
        // 范围内（我们根本动不了远程环境，§4 硬约束），连带删掉等于用一个本机动作
        // 擦掉用户手填的几台服务器凭据，而文案承诺的只是「清本地凭据」。
        let cfg = CloudCliConfig {
            base_url: "http://127.0.0.1:3001".into(),
            username: "me".into(),
            password: "pw".into(),
            remotes: vec![CloudCliRemote {
                id: "r1".into(),
                name: "box".into(),
                base_url: "https://box.example.com".into(),
                username: "u".into(),
                password: "p".into(),
            }],
        };
        let after = config_after_local_reset(&cfg);
        assert!(after.username.is_empty());
        assert!(after.password.is_empty());
        assert_eq!(after.remotes.len(), 1, "远程条目必须保留");
    }

    #[test]
    fn clearing_the_local_account_reports_a_write_failure_instead_of_success() {
        // `cloudcli_reset` 在这一步**之前**已经备份并删掉了 auth.db（不可逆、已经做了）。
        // 如果清本地凭据这一步失败却照样返回 Ok，用户看到的是「重置成功 + 备份路径」，
        // 而磁盘上明文密码还在、面板仍显示「已接入」一个不复存在的账号。
        //
        // `remotes` 非空时这一步是**写**文件（比删文件更容易失败），所以这条路径比
        // 原来的 remove_file 更需要把结果带出来。
        let dir = tempfile::tempdir().unwrap();
        // 用一个「父目录是文件」的路径制造必然的写失败。
        let blocker = dir.path().join("blocker");
        std::fs::write(&blocker, b"x").unwrap();
        let unwritable = blocker.join("cloudcli.json");
        let cfg = CloudCliConfig {
            base_url: String::new(),
            username: "me".into(),
            password: "pw".into(),
            remotes: vec![CloudCliRemote {
                id: "r1".into(),
                name: "box".into(),
                base_url: "https://box.example.com".into(),
                username: "u".into(),
                password: "p".into(),
            }],
        };
        assert!(
            clear_local_credentials_at(&unwritable, &cfg).is_err(),
            "写不进去必须报错，不能静默成功",
        );

        // 对照：正常路径下 remotes 保留、本机字段清空。
        let ok_path = dir.path().join("cloudcli.json");
        clear_local_credentials_at(&ok_path, &cfg).expect("正常路径该成功");
        let after = load_config_at(&ok_path).expect("文件该还在");
        assert!(after.username.is_empty());
        assert_eq!(after.remotes.len(), 1);

        // remotes 为空时删文件——留一个全空的 json 是个让人困惑的残留。
        let empty = CloudCliConfig {
            remotes: Vec::new(),
            ..cfg.clone()
        };
        clear_local_credentials_at(&ok_path, &empty).expect("删文件该成功");
        assert!(!ok_path.exists(), "没有远程条目时该把文件删掉");
    }

    #[test]
    fn saving_local_credentials_does_not_wipe_the_remote_list() {
        // `persist_credentials` 与 `cloudcli_save_config` 都是「整体覆写配置文件」。
        // schema 加了 remotes 之后，它们构造的新 CloudCliConfig 若不带上原有的
        // remotes，就是「改一次本机密码，用户登记的几台远程机全没了」——
        // 不报错、不变红，只是列表空了。
        let existing = CloudCliConfig {
            base_url: String::new(),
            username: "old".into(),
            password: "old-pw".into(),
            remotes: vec![CloudCliRemote {
                id: "r1".into(),
                name: "box".into(),
                base_url: "https://box.example.com".into(),
                username: "u".into(),
                password: "p".into(),
            }],
        };
        let next = config_with_local_credentials(
            Some(&existing),
            "http://127.0.0.1:3001".into(),
            "new".into(),
            "new-pw".into(),
        );
        assert_eq!(next.username, "new");
        assert_eq!(next.remotes.len(), 1, "远程条目必须被带过来");
        // 没有既有配置时（首次保存）同样要能用。
        let fresh = config_with_local_credentials(None, String::new(), "me".into(), "pw".into());
        assert!(fresh.remotes.is_empty());
    }

    #[test]
    fn a_config_with_only_remotes_is_still_readable() {
        // Task 3 的 Remote 分支需要它：load_config 在本机凭据为空时返回 None，
        // 那是本机的判据。只登记了远程机、没配本机账号的用户，远程条目也必须读得到。
        let raw = r#"{"baseUrl":"","username":"","password":"","remotes":[
            {"id":"r1","name":"box","baseUrl":"https://box.example.com","username":"u","password":"p"}]}"#;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cloudcli.json");
        std::fs::write(&path, raw).unwrap();
        let cfg = load_config_at(&path).expect("只有远程条目也必须能读出来");
        assert_eq!(cfg.remotes.len(), 1);
        assert!(cfg.username.is_empty());
        // 对照：本机判据仍然成立——这份配置不算「本机已配置」。
        assert!(!local_credentials_present(&cfg));
    }
}
