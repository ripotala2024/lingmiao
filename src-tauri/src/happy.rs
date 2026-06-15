//! happy daemon 本地 HTTP 代理：只读远程会话列表 + stop。
//! 不连 backend、不做加密——全甩给 happy 官方 daemon 维护。
//!
//! daemon 端口在 `~/.happy/daemon.state.json` 的 `httpPort`（同文件含 `pid` 用于探活）。
//! 控制端点全部为 POST（fastify + zod）：
//!   - `POST /list` → `{children:[{startedBy,happySessionId,pid}]}`
//!   - `POST /stop-session {sessionId}` → `{success}`

use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
pub struct DaemonState {
    pub pid: u32,
    #[serde(rename = "httpPort")]
    pub http_port: u16,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RemoteSession {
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
        std::process::Command::new(&happy)
            .arg("daemon")
            .arg("start")
            .spawn()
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

async fn daemon_port_or_err() -> Result<u16, String> {
    happy_daemon_status()
        .await?
        .ok_or_else(|| "daemon 未运行".to_string())
}

#[derive(Deserialize)]
struct ListResp {
    children: Vec<RemoteSession>,
}

#[tauri::command]
pub async fn happy_list_remote_sessions() -> Result<Vec<RemoteSession>, String> {
    let port = daemon_port_or_err().await?;
    let url = format!("http://127.0.0.1:{}/list", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({}))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body: ListResp = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body.children)
}

#[tauri::command]
pub async fn happy_stop_remote_session(session_id: String) -> Result<bool, String> {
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
}
