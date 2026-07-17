//! happy daemon 本地 HTTP 代理：只读远程会话列表 + stop。
//! 不连 backend、不做加密——全甩给 happy 官方 daemon 维护。
//!
//! daemon 端口在 `~/.happy/daemon.state.json` 的 `httpPort`（同文件含 `pid` 用于探活）。
//! 控制端点全部为 POST（fastify + zod）：
//!   - `POST /list` → `{children:[{startedBy,happySessionId,pid}]}`
//!   - `POST /stop-session {sessionId}` → `{success}`

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// happy CLI 缺省 backend 地址（nexus 自建）。
const HAPPY_DEFAULT_SERVER_URL: &str = "https://happy-api.nexus.lingmiaoai.com";
/// happy webapp 缺省地址（nexus 自建）。
const HAPPY_DEFAULT_WEBAPP_URL: &str = "https://happy.nexus.lingmiaoai.com";

#[derive(Debug, Deserialize)]
pub struct DaemonState {
    pub pid: u32,
    #[serde(rename = "httpPort")]
    pub http_port: u16,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DaemonChild {
    #[serde(rename = "startedBy")]
    pub started_by: String,
    #[serde(rename = "happySessionId")]
    pub happy_session_id: String,
    pub pid: u32,
}

fn parse_daemon_state(json: &str) -> Option<DaemonState> {
    serde_json::from_str(json).ok()
}

fn happy_home() -> Option<std::path::PathBuf> {
    crate::platform::home_dir().map(|h| h.join(".happy"))
}

fn read_daemon_state() -> Option<DaemonState> {
    let path = happy_home()?.join("daemon.state.json");
    let content = std::fs::read_to_string(path).ok()?;
    parse_daemon_state(&content)
}

/// pid 探活（unix: kill(pid,0)；非 unix 一律视为存活）。
fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

#[tauri::command]
pub async fn happy_available() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| !crate::platform::detect_path("happy").is_empty())
        .await
        .map_err(|e| e.to_string())
}

/// 探测 happy 本地版本（跑 `happy --version`，取首个数字开头 token）。
/// 未安装/失败返回 Err，前端据此静默不显示版本行。
#[tauri::command]
pub async fn happy_version() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        let mut cmd = std::process::Command::new("happy");
        crate::subprocess::configure_background_command(&mut cmd);
        let output = cmd
            .arg("--version")
            .env("PATH", crate::app_settings::get_login_shell_path())
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("happy --version failed".to_string());
        }
        let text = String::from_utf8_lossy(&output.stdout);
        text.split_whitespace()
            .find(|s| s.chars().next().is_some_and(|c| c.is_ascii_digit()))
            .map(|s| s.to_string())
            .ok_or_else(|| "no version in happy output".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// daemon 运行中则返回其 httpPort，否则 None。
#[tauri::command]
pub async fn happy_daemon_status() -> Result<Option<u16>, String> {
    tokio::task::spawn_blocking(|| {
        read_daemon_state()
            .filter(|s| pid_alive(s.pid))
            .map(|s| s.http_port)
    })
    .await
    .map_err(|e| e.to_string())
}

/// happy 子进程统一环境：登录 shell 的 PATH + resolve 后的 server/webapp URL。
/// 保证 GUI 启动（PATH 不含 nvm）也能找到 node，且未配机器也连到 nexus。
fn happy_spawn_env() -> Vec<(String, String)> {
    vec![
        ("PATH".to_string(), crate::platform::login_shell_path().to_string()),
        ("HAPPY_SERVER_URL".to_string(), resolve_server_url()),
        ("HAPPY_WEBAPP_URL".to_string(), resolve_webapp_url()),
    ]
}

/// daemon 已运行直接返回端口，否则 `happy daemon start` 拉起并轮询至就绪（最多 5s）。
#[tauri::command]
pub async fn happy_daemon_ensure() -> Result<u16, String> {
    use std::time::{Duration, Instant};

    if let Some(port) = tokio::task::spawn_blocking(|| {
        read_daemon_state()
            .filter(|s| pid_alive(s.pid))
            .map(|s| s.http_port)
    })
    .await
    .map_err(|e| e.to_string())?
    {
        return Ok(port);
    }

    let happy = crate::platform::detect_path("happy");
    if happy.is_empty() {
        return Err("happy 未安装".into());
    }
    tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&happy);
        cmd.arg("daemon").arg("start");
        for (k, v) in happy_spawn_env() {
            cmd.env(k, v);
        }
        crate::subprocess::configure_background_command(&mut cmd);
        cmd.spawn()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(port) = tokio::task::spawn_blocking(|| {
            read_daemon_state()
                .filter(|s| pid_alive(s.pid))
                .map(|s| s.http_port)
        })
        .await
        .map_err(|e| e.to_string())?
        {
            return Ok(port);
        }
        if Instant::now() > deadline {
            return Err("daemon 启动超时".into());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

/// 停止 daemon：`happy daemon stop`。
/// daemon 未运行时视为成功（幂等）。
#[tauri::command]
pub async fn happy_daemon_stop() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        let happy = crate::platform::detect_path("happy");
        if happy.is_empty() {
            return Err("happy 未安装".to_string());
        }
        let mut cmd = std::process::Command::new(&happy);
        cmd.args(["daemon", "stop"]).envs(happy_spawn_env());
        crate::subprocess::configure_background_command(&mut cmd);
        let status = cmd.status().map_err(|e| e.to_string())?;
        // exit code 非 0 通常表示 daemon 已不在运行，视为成功
        let _ = status;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 重启 daemon：先 stop，轮询确认旧进程真正退出（最多 3s），再 ensure。
/// 返回新 daemon 的 httpPort。
#[tauri::command]
pub async fn happy_daemon_restart() -> Result<u16, String> {
    use std::time::{Duration, Instant};
    happy_daemon_stop().await?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let still_alive = tokio::task::spawn_blocking(|| {
            read_daemon_state().map(|s| pid_alive(s.pid)).unwrap_or(false)
        })
        .await
        .map_err(|e| e.to_string())?;
        if !still_alive {
            break;
        }
        if Instant::now() > deadline {
            return Err("daemon 停止超时".into());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    happy_daemon_ensure().await
}

async fn daemon_port_or_err() -> Result<u16, String> {
    happy_daemon_status()
        .await?
        .ok_or_else(|| "daemon 未运行".to_string())
}

#[derive(Deserialize)]
struct ListResp {
    children: Vec<DaemonChild>,
}

/// 取本机 daemon `/list` 的活进程子会话；daemon 不可用或出错时返回空 Vec（不报错）。
async fn fetch_daemon_children() -> Vec<DaemonChild> {
    let port = match daemon_port_or_err().await {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    let url = format!("http://127.0.0.1:{}/list", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({}))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await;
    match resp {
        Ok(r) => r
            .json::<ListResp>()
            .await
            .map(|b| b.children)
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
pub async fn happy_stop_session(session_id: String) -> Result<bool, String> {
    let port = daemon_port_or_err().await?;
    let url = format!("http://127.0.0.1:{}/stop-session", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({ "sessionId": session_id }))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let v: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(v.get("success").and_then(|b| b.as_bool()).unwrap_or(false))
}

#[derive(Debug, Serialize, PartialEq)]
pub struct HappySession {
    pub id: String,
    pub title: Option<String>, // summary.text；拿不到为 None
    pub project_path: String,  // metadata.path
    pub machine_id: String,
    pub host: String,
    pub active: bool, // 在 daemon /list 活进程集合内
    pub flavor: Option<String>,
    pub lifecycle_state: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct HappyAuthStatus {
    pub logged_in: bool,
    pub machine_id: Option<String>,
    pub host: Option<String>,
}

/// 解析 `happy auth status` 输出：含 "Machine ID:" 即已登录，容错抽取字段。
fn parse_auth_status(output: &str) -> HappyAuthStatus {
    let field = |label: &str| -> Option<String> {
        output.lines().find_map(|line| {
            line.trim()
                .strip_prefix(label)
                .map(|rest| rest.trim().to_string())
                .filter(|v| !v.is_empty())
        })
    };
    let machine_id = field("Machine ID:");
    HappyAuthStatus {
        logged_in: machine_id.is_some(),
        host: field("Host:"),
        machine_id,
    }
}

#[tauri::command]
pub async fn happy_auth_status() -> Result<HappyAuthStatus, String> {
    tokio::task::spawn_blocking(|| {
        let happy = crate::platform::detect_path("happy");
        if happy.is_empty() {
            return HappyAuthStatus { logged_in: false, machine_id: None, host: None };
        }
        let mut cmd = std::process::Command::new(&happy);
        cmd.args(["auth", "status"]).env("PATH", crate::platform::login_shell_path());
        crate::subprocess::configure_background_command(&mut cmd);
        let out = cmd.output();
        match out {
            Ok(o) => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&o.stdout),
                    String::from_utf8_lossy(&o.stderr)
                );
                parse_auth_status(&text)
            }
            Err(_) => HappyAuthStatus { logged_in: false, machine_id: None, host: None },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn happy_auth_logout() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        let happy = crate::platform::detect_path("happy");
        if happy.is_empty() {
            return Err("happy 未安装".to_string());
        }
        let mut cmd = std::process::Command::new(&happy);
        cmd.args(["auth", "logout"]).env("PATH", crate::platform::login_shell_path());
        crate::subprocess::configure_background_command(&mut cmd);
        let status = cmd.status().map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("happy auth logout 失败".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// aes-256-gcm 解密 happy 的 metadata bundle。
/// 约定：`bundle[0]==0` 前缀，`nonce=bundle[1..13]`（12B），`bundle[13..]` 为 `ciphertext||authTag`。
/// 任一校验失败（长度/前缀/key 非 32B/解密失败）返回 None。
fn decrypt_aes_gcm(bundle: &[u8], key: &[u8]) -> Option<Vec<u8>> {
    if key.len() != 32 {
        return None;
    }
    // 前缀字节 + 12B nonce + 至少 16B authTag
    if bundle.len() < 1 + 12 + 16 || bundle[0] != 0 {
        return None;
    }
    let nonce = Nonce::from_slice(&bundle[1..13]);
    let ciphertext = &bundle[13..];
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(nonce, ciphertext).ok()
}

/// 从 `~/.happy/access.key` 的 JSON 取 `token`。
fn parse_access_token(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    v.get("token")?.as_str().map(|s| s.to_string())
}

/// 从 `~/.happy/settings.json` 的 JSON 取 `machineId`。
fn parse_machine_id(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    v.get("machineId")?.as_str().map(|s| s.to_string())
}

/// 读 `~/.happy/sessions.json`，建 `{ sessionId -> encryptionKey(明文 b64) }` 映射。
/// 文件缺失或解析失败时返回空表。
fn read_local_session_keys() -> HashMap<String, String> {
    let mut map = HashMap::new();
    let path = match happy_home() {
        Some(h) => h.join("sessions.json"),
        None => return map,
    };
    let content = match std::fs::read_to_string(path) {
        Ok(c) => c,
        Err(_) => return map,
    };
    let v: serde_json::Value = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(_) => return map,
    };
    if let Some(sessions) = v.get("sessions").and_then(|s| s.as_object()) {
        for (id, sess) in sessions {
            if let Some(key) = sess.get("encryptionKey").and_then(|k| k.as_str()) {
                map.insert(id.clone(), key.to_string());
            }
        }
    }
    map
}

/// 取值优先级：settings 非空 → shell env 非空 → 默认。纯函数便于单测。
fn pick_url(settings_url: &str, env_url: &str, default_url: &str) -> String {
    if !settings_url.trim().is_empty() {
        return settings_url.trim().to_string();
    }
    if !env_url.trim().is_empty() {
        return env_url.trim().to_string();
    }
    default_url.to_string()
}

fn shell_env_value(key: &str) -> String {
    crate::platform::login_shell_env()
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

/// serverUrl：settings 优先于 shell 环境，最后回退 nexus 默认。
pub fn resolve_server_url() -> String {
    let settings_url = crate::app_settings::load_settings_internal().happy_server_url;
    pick_url(&settings_url, &shell_env_value("HAPPY_SERVER_URL"), HAPPY_DEFAULT_SERVER_URL)
}

/// webappUrl：settings 优先于 shell 环境，最后回退 nexus 默认。
pub fn resolve_webapp_url() -> String {
    let settings_url = crate::app_settings::load_settings_internal().happy_webapp_url;
    pick_url(&settings_url, &shell_env_value("HAPPY_WEBAPP_URL"), HAPPY_DEFAULT_WEBAPP_URL)
}

/// 构造归档端点 URL：`{server_url}/v1/sessions/{cuid}/archive`。
/// 与 happy web "Archive" 按钮打的端点一致。
fn build_archive_url(server_url: &str, cuid: &str) -> String {
    format!(
        "{}/v1/sessions/{}/archive",
        server_url.trim_end_matches('/'),
        cuid
    )
}

/// 归档一个 happy 会话（等价于 web/mobile 的 "Archive" 按钮）。
///
/// nezha 里「标记完成」映射到 happy 的归档：把服务端 session 的 lifecycleState
/// 置为 archived，与 web 端「隐藏已归档」列表行为一致。
///
/// 与 resume 不冲突：`happy resume <cuid>` 走 buildReconnectEnv 注入
/// `HAPPY_RECONNECT_*`，reconnect 消费端会自动把 lifecycleState 改回 running、
/// 清 archivedBy（happy 1.2.0 `index.mjs` reconnect 分支），且
/// `resolveLocalReconnectableSession` 只按 cuid 匹配、不过滤 archived。故归档后
/// 仍可 resume 并自动解归档。认证复用 happy_list_local_sessions：从
/// `~/.happy/access.key` 读 token，serverUrl 走 resolve_server_url。
#[tauri::command]
pub async fn happy_archive_session(session_id: String) -> Result<(), String> {
    let token = tokio::task::spawn_blocking(|| {
        let home = happy_home().ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())?;
        std::fs::read_to_string(home.join("access.key"))
            .ok()
            .and_then(|c| parse_access_token(&c))
            .ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    let url = build_archive_url(&resolve_server_url(), &session_id);
    let resp = reqwest::Client::new()
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("X-Happy-Client", "cli-coding-session/nezha")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("HAPPY_AUTH_EXPIRED".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("HAPPY_ARCHIVE_FAILED status={}", resp.status()));
    }
    Ok(())
}

/// 构造删除端点 URL：`{server_url}/v1/sessions/{cuid}`（DELETE 方法）。
fn build_delete_session_url(server_url: &str, cuid: &str) -> String {
    format!(
        "{}/v1/sessions/{}",
        server_url.trim_end_matches('/'),
        cuid
    )
}

/// **永久删除**一个 happy 会话（`DELETE /v1/sessions/{cuid}`）。
///
/// nezha 删除任务时同步删除对应 happy 会话——服务端会话及对话记录不可逆删除，
/// web/app 同步消失。与 archive（软隐藏、可 resume 解归档）不同，delete 后无法恢复。
///
/// 幂等处理：服务端对不存在/非本人会话返回 404，此处视为成功（目的即「让这个会话
/// 不再存在」，已满足）。仅 401（token 失效）和其它非 2xx/404 才算真失败。调用方
/// 应对失败仅告警、不阻断本地任务删除（会话可能已在别处删除）。
#[tauri::command]
pub async fn happy_delete_session(session_id: String) -> Result<(), String> {
    let token = tokio::task::spawn_blocking(|| {
        let home = happy_home().ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())?;
        std::fs::read_to_string(home.join("access.key"))
            .ok()
            .and_then(|c| parse_access_token(&c))
            .ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    let url = build_delete_session_url(&resolve_server_url(), &session_id);
    let resp = reqwest::Client::new()
        .delete(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("X-Happy-Client", "cli-coding-session/nezha")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("HAPPY_AUTH_EXPIRED".to_string());
    }
    // 404 = 会话已不存在/非本人，视为幂等成功。
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(());
    }
    if !resp.status().is_success() {
        return Err(format!("HAPPY_DELETE_FAILED status={}", resp.status()));
    }
    Ok(())
}

/// 当前生效的 happy server / webapp URL（优先级：settings > env > 默认值）。
#[derive(Debug, Serialize, PartialEq)]
pub struct HappyEffectiveUrls {
    pub server_url: String,
    pub webapp_url: String,
}

/// 返回 resolve 后实际生效的 server/webapp URL，供 UI 展示为 placeholder。
#[tauri::command]
pub async fn happy_effective_urls() -> Result<HappyEffectiveUrls, String> {
    tokio::task::spawn_blocking(|| HappyEffectiveUrls {
        server_url: resolve_server_url(),
        webapp_url: resolve_webapp_url(),
    })
    .await
    .map_err(|e| e.to_string())
}

/// backend `GET /v1/sessions` 返回的单条原始会话（metadata 为加密 b64）。
#[derive(Deserialize)]
struct RawSession {
    id: String,
    metadata: Option<String>,
    #[serde(rename = "encryptionVariant")]
    #[allow(dead_code)]
    encryption_variant: Option<String>,
}

#[derive(Deserialize)]
struct SessionsResp {
    sessions: Vec<RawSession>,
}

/// 解密后的 metadata 明文 → HappySession（除 active 外）。解密或解析失败返回 None。
fn build_session(id: &str, plaintext: &[u8], local_machine_id: &str) -> Option<HappySession> {
    let meta: serde_json::Value = serde_json::from_slice(plaintext).ok()?;
    let machine_id = meta.get("machineId")?.as_str()?.to_string();
    // 二次确认本机（防御：理论上本机 key 只能解本机会话）。
    if machine_id != local_machine_id {
        return None;
    }
    let project_path = meta
        .get("path")
        .and_then(|p| p.as_str())
        .unwrap_or("")
        .to_string();
    let host = meta
        .get("host")
        .and_then(|h| h.as_str())
        .unwrap_or("")
        .to_string();
    let flavor = meta
        .get("flavor")
        .and_then(|f| f.as_str())
        .map(|s| s.to_string());
    let lifecycle_state = meta
        .get("lifecycleState")
        .and_then(|l| l.as_str())
        .unwrap_or("")
        .to_string();
    // summary 是对象 {text, updatedAt}，标题取 text。
    let title = meta
        .get("summary")
        .and_then(|s| s.get("text"))
        .and_then(|t| t.as_str())
        .map(|s| s.to_string());
    Some(HappySession {
        id: id.to_string(),
        title,
        project_path,
        machine_id,
        host,
        active: false,
        flavor,
        lifecycle_state,
    })
}

/// 列出本机 happy 会话：经 backend 取列表 + 本机 key 解密 metadata，仅返回本机会话。
#[tauri::command]
pub async fn happy_list_local_sessions() -> Result<Vec<HappySession>, String> {
    // 阻塞读文件全包在 spawn_blocking。
    let (token, machine_id, keys) = tokio::task::spawn_blocking(|| {
        let home = happy_home().ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())?;
        let token = std::fs::read_to_string(home.join("access.key"))
            .ok()
            .and_then(|c| parse_access_token(&c))
            .ok_or_else(|| "HAPPY_NOT_LOGGED_IN".to_string())?;
        let machine_id = std::fs::read_to_string(home.join("settings.json"))
            .ok()
            .and_then(|c| parse_machine_id(&c))
            .unwrap_or_default();
        let keys = read_local_session_keys();
        Ok::<_, String>((token, machine_id, keys))
    })
    .await
    .map_err(|e| e.to_string())??;

    let server_url = resolve_server_url();
    let url = format!("{}/v1/sessions", server_url.trim_end_matches('/'));
    let resp = reqwest::Client::new()
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("X-Happy-Client", "cli-coding-session/nezha")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("HAPPY_AUTH_EXPIRED".to_string());
    }
    let body: SessionsResp = resp.json().await.map_err(|e| e.to_string())?;

    // 活进程集合（daemon 不可用则空）。
    let active_ids: HashSet<String> = fetch_daemon_children()
        .await
        .into_iter()
        .map(|c| c.happy_session_id)
        .collect();

    let mut out = Vec::new();
    for raw in &body.sessions {
        if let Some(sess) = decrypt_session(raw, &keys, &machine_id, &active_ids) {
            out.push(sess);
        }
    }
    Ok(out)
}

/// 解密单条会话：仅当本机有明文 key 时处理；任一步失败返回 None（跳过该条，不整体失败）。
fn decrypt_session(
    raw: &RawSession,
    keys: &HashMap<String, String>,
    machine_id: &str,
    active_ids: &HashSet<String>,
) -> Option<HappySession> {
    let key_b64 = keys.get(&raw.id)?;
    let metadata = raw.metadata.as_ref()?;
    let bundle = STANDARD.decode(metadata).ok()?;
    let key = STANDARD.decode(key_b64).ok()?;
    let plaintext = decrypt_aes_gcm(&bundle, &key)?;
    let mut sess = build_session(&raw.id, &plaintext, machine_id)?;
    sess.active = active_ids.contains(&sess.id);
    Some(sess)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_daemon_state() {
        let s = r#"{"pid":13433,"httpPort":52167,"startTime":"x","startedWithCliVersion":"1.1.8"}"#;
        let st = parse_daemon_state(s).expect("应解析");
        assert_eq!(st.pid, 13433);
        assert_eq!(st.http_port, 52167);
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_daemon_state("not json").is_none());
    }

    #[test]
    fn parses_list_children() {
        let s = r#"{"children":[{"startedBy":"daemon","happySessionId":"cmq6","pid":99}]}"#;
        let r: ListResp = serde_json::from_str(s).unwrap();
        assert_eq!(r.children.len(), 1);
        assert_eq!(r.children[0].happy_session_id, "cmq6");
        assert_eq!(r.children[0].started_by, "daemon");
    }

    /// 用 aes-gcm crate 自身加密拼出 happy 格式 bundle，验证 round-trip。
    fn make_bundle(key: &[u8], nonce: &[u8; 12], plaintext: &[u8]) -> Vec<u8> {
        let cipher = Aes256Gcm::new_from_slice(key).unwrap();
        let ct = cipher.encrypt(Nonce::from_slice(nonce), plaintext).unwrap();
        let mut bundle = vec![0u8]; // 前缀字节
        bundle.extend_from_slice(nonce);
        bundle.extend_from_slice(&ct); // ciphertext||authTag
        bundle
    }

    #[test]
    fn decrypt_round_trip() {
        let key = [7u8; 32];
        let nonce = [3u8; 12];
        let plaintext = br#"{"path":"/p","machineId":"m1"}"#;
        let bundle = make_bundle(&key, &nonce, plaintext);
        let out = decrypt_aes_gcm(&bundle, &key).expect("应解密成功");
        assert_eq!(out, plaintext);
    }

    #[test]
    fn decrypt_rejects_bad_prefix() {
        let key = [7u8; 32];
        let nonce = [3u8; 12];
        let mut bundle = make_bundle(&key, &nonce, b"hello");
        bundle[0] = 1; // 坏前缀
        assert!(decrypt_aes_gcm(&bundle, &key).is_none());
    }

    #[test]
    fn decrypt_rejects_bad_key_len() {
        let key = [7u8; 32];
        let nonce = [3u8; 12];
        let bundle = make_bundle(&key, &nonce, b"hello");
        assert!(decrypt_aes_gcm(&bundle, &[0u8; 16]).is_none());
    }

    #[test]
    fn decrypt_rejects_wrong_key() {
        let key = [7u8; 32];
        let nonce = [3u8; 12];
        let bundle = make_bundle(&key, &nonce, b"hello");
        assert!(decrypt_aes_gcm(&bundle, &[9u8; 32]).is_none());
    }

    #[test]
    fn decrypt_rejects_too_short() {
        assert!(decrypt_aes_gcm(&[0u8; 5], &[7u8; 32]).is_none());
    }

    #[test]
    fn parses_token() {
        let s = r#"{"encryption":"abc","token":"tok123"}"#;
        assert_eq!(parse_access_token(s).as_deref(), Some("tok123"));
    }

    #[test]
    fn token_missing() {
        assert!(parse_access_token(r#"{"encryption":"abc"}"#).is_none());
    }

    #[test]
    fn token_garbage() {
        assert!(parse_access_token("not json").is_none());
    }

    #[test]
    fn parses_machine_id() {
        let s = r#"{"machineId":"mid-xyz","other":1}"#;
        assert_eq!(parse_machine_id(s).as_deref(), Some("mid-xyz"));
    }

    #[test]
    fn machine_id_missing() {
        assert!(parse_machine_id(r#"{"other":1}"#).is_none());
        assert!(parse_machine_id("not json").is_none());
    }

    #[test]
    fn build_session_extracts_fields() {
        let meta = r#"{"path":"/proj","machineId":"m1","host":"mac","flavor":"claude","lifecycleState":"running","summary":{"text":"修复登录","updatedAt":1}}"#;
        let s = build_session("sid", meta.as_bytes(), "m1").expect("应组装");
        assert_eq!(s.id, "sid");
        assert_eq!(s.title.as_deref(), Some("修复登录"));
        assert_eq!(s.project_path, "/proj");
        assert_eq!(s.flavor.as_deref(), Some("claude"));
        assert_eq!(s.lifecycle_state, "running");
        assert!(!s.active);
    }

    #[test]
    fn build_session_rejects_foreign_machine() {
        let meta = br#"{"path":"/p","machineId":"other"}"#;
        assert!(build_session("sid", meta, "m1").is_none());
    }

    #[test]
    fn build_session_title_none_when_no_summary() {
        let meta = br#"{"path":"/p","machineId":"m1"}"#;
        let s = build_session("sid", meta, "m1").expect("应组装");
        assert!(s.title.is_none());
    }

    #[test]
    fn pick_url_prefers_settings_then_env_then_default() {
        assert_eq!(pick_url("https://s", "https://e", "https://d"), "https://s");
        assert_eq!(pick_url("", "https://e", "https://d"), "https://e");
        assert_eq!(pick_url("  ", "  ", "https://d"), "https://d");
    }

    #[test]
    fn default_urls_point_to_nexus() {
        assert_eq!(HAPPY_DEFAULT_SERVER_URL, "https://happy-api.nexus.lingmiaoai.com");
        assert_eq!(HAPPY_DEFAULT_WEBAPP_URL, "https://happy.nexus.lingmiaoai.com");
    }

    #[test]
    fn parse_auth_status_logged_in() {
        let out = "✓ Already authenticated\n  Machine ID: mid-123\n  Host: my-host.local\n";
        let s = parse_auth_status(out);
        assert!(s.logged_in);
        assert_eq!(s.machine_id.as_deref(), Some("mid-123"));
        assert_eq!(s.host.as_deref(), Some("my-host.local"));
    }

    #[test]
    fn parse_auth_status_logged_out() {
        let s = parse_auth_status("Not authenticated. Run 'happy auth login'.\n");
        assert!(!s.logged_in);
        assert!(s.machine_id.is_none());
    }

    #[test]
    fn effective_urls_serializes_fields() {
        let urls = HappyEffectiveUrls {
            server_url: "https://server.example.com".to_string(),
            webapp_url: "https://app.example.com".to_string(),
        };
        let json = serde_json::to_string(&urls).expect("应序列化");
        assert!(json.contains("\"server_url\""));
        assert!(json.contains("\"webapp_url\""));
        assert!(json.contains("https://server.example.com"));
        assert!(json.contains("https://app.example.com"));
    }

    #[test]
    fn archive_url_built_from_server_and_cuid() {
        // 归档端点 = web "Archive" 按钮打的 /v1/sessions/{cuid}/archive。
        assert_eq!(
            build_archive_url(
                "https://happy-api.nexus.lingmiaoai.com",
                "cmqvshfac0littp0uw2zqhycz"
            ),
            "https://happy-api.nexus.lingmiaoai.com/v1/sessions/cmqvshfac0littp0uw2zqhycz/archive"
        );
    }

    #[test]
    fn archive_url_trims_trailing_slash() {
        // server_url 带尾斜杠时不应产生双斜杠。
        assert_eq!(
            build_archive_url("https://x.com/", "abc"),
            "https://x.com/v1/sessions/abc/archive"
        );
    }

    #[test]
    fn delete_session_url_built_from_server_and_cuid() {
        // 删除端点 = DELETE /v1/sessions/{cuid}，无 /archive 后缀。
        assert_eq!(
            build_delete_session_url(
                "https://happy-api.nexus.lingmiaoai.com",
                "cmqvshfac0littp0uw2zqhycz"
            ),
            "https://happy-api.nexus.lingmiaoai.com/v1/sessions/cmqvshfac0littp0uw2zqhycz"
        );
    }

    #[test]
    fn delete_session_url_trims_trailing_slash() {
        assert_eq!(
            build_delete_session_url("https://x.com/", "abc"),
            "https://x.com/v1/sessions/abc"
        );
    }
}
