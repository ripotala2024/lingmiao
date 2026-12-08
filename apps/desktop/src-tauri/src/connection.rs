use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

pub fn normalize(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    let u = Url::parse(raw).map_err(|_| "请输入完整的 HTTPS 地址或本机 HTTP 地址".to_string())?;
    if u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("地址不能包含凭证、查询参数或片段".into());
    }
    let host = u.host_str().unwrap_or_default();
    if [
        "tauri.localhost",
        "ipc.localhost",
        "asset.localhost",
        "app.localhost",
    ]
    .contains(&host)
    {
        return Err("禁止连接应用内部地址".into());
    }
    if u.scheme() != "https" && !(u.scheme() == "http" && is_loopback(&u)) {
        return Err("远程实例必须使用 HTTPS；HTTP 仅允许本机回环地址".into());
    }
    Url::parse(&format!("{}/", u.as_str().trim_end_matches('/'))).map_err(|e| e.to_string())
}

pub fn is_loopback(u: &Url) -> bool {
    matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub status: String,
    pub install_mode: String,
    pub version: Option<String>,
    pub runtime: Option<String>,
}

fn client(base: &Url) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none());
    if is_loopback(base) {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| "无法初始化连接检查".into())
}

async fn request(
    client: &reqwest::Client,
    base: &Url,
    path: &str,
) -> Result<reqwest::Response, String> {
    let url = base.join(path).map_err(|_| "检查地址无效")?;
    client
        .get(url)
        .send()
        .await
        .map_err(|_| "实例不可达、TLS 校验失败或请求超时".to_string())
}

async fn read_json<T: serde::de::DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T, String> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取实例响应失败")? {
        if data.len() + chunk.len() > 65536 {
            return Err("实例响应过大".into());
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| "不是受支持的 CloudCLI 响应".to_string())
}

async fn probe_with(client: &reqwest::Client, base: &Url) -> Result<Health, String> {
    let response = request(client, base, "health").await?;
    if !response.status().is_success() {
        return Err(format!("健康检查返回 HTTP {}", response.status().as_u16()));
    }
    let health: Health = read_json(response).await?;
    if health.status != "ok" || health.install_mode.is_empty() {
        return Err("CloudCLI 尚未就绪".into());
    }
    Ok(health)
}

pub async fn probe(base: &Url) -> Result<Health, String> {
    probe_with(&client(base)?, base).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionCheck {
    health: Health,
    needs_setup: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthStatus {
    needs_setup: bool,
}

pub async fn check(base: &Url) -> Result<ConnectionCheck, String> {
    let client = client(base)?;
    let health = probe_with(&client, base).await?;
    let response = request(&client, base, "api/auth/status").await?;
    if !response.status().is_success() {
        return Err(format!(
            "CloudCLI 可达，但登录入口返回 HTTP {}。请检查目标机的登录配置及反向代理。",
            response.status().as_u16()
        ));
    }
    let status: AuthStatus = read_json(response)
        .await
        .map_err(|_| "CloudCLI 可达，但登录状态无法识别。请检查目标机的登录配置。")?;
    Ok(ConnectionCheck {
        health,
        needs_setup: status.needs_setup,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn url_policy() {
        assert_eq!(
            normalize("https://example.com/cloud").unwrap().as_str(),
            "https://example.com/cloud/"
        );
        assert!(normalize("http://127.0.0.1:3001").is_ok());
        for url in [
            "http://example.com",
            "file:///tmp/test",
            "https://u:p@example.com",
            "https://example.com?token=secret",
            "https://example.com/#x",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "javascript:alert(1)",
            "http://192.168.1.2",
        ] {
            assert!(normalize(url).is_err(), "{url}");
        }
    }
    #[test]
    fn health_keeps_prefix() {
        assert_eq!(
            normalize("https://example.com/cli")
                .unwrap()
                .join("health")
                .unwrap()
                .as_str(),
            "https://example.com/cli/health"
        );
    }
    #[test]
    fn connection_check_uses_target_login_status() {
        use std::io::{BufRead, BufReader, Write};

        for (auth_status, auth_json, expected) in [
            (
                "200 OK",
                r#"{"needsSetup":true,"isAuthenticated":false}"#,
                Ok(true),
            ),
            (
                "200 OK",
                r#"{"needsSetup":false,"isAuthenticated":false}"#,
                Ok(false),
            ),
            (
                "401 Unauthorized",
                r#"{"error":"Invalid API key"}"#,
                Err("HTTP 401"),
            ),
        ] {
            let socket = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let address = socket.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                for (path, status, body) in [
                    (
                        "/cloud/health",
                        "200 OK",
                        r#"{"status":"ok","installMode":"npm"}"#,
                    ),
                    ("/cloud/api/auth/status", auth_status, auth_json),
                ] {
                    let (mut connection, _) = socket.accept().unwrap();
                    connection
                        .set_read_timeout(Some(Duration::from_secs(4)))
                        .unwrap();
                    let mut reader = BufReader::new(&mut connection);
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert_eq!(line.trim_end(), format!("GET {path} HTTP/1.1"));
                    loop {
                        line.clear();
                        reader.read_line(&mut line).unwrap();
                        if line.trim_end().is_empty() {
                            break;
                        }
                    }
                    write!(
                        connection,
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    ).unwrap();
                }
            });
            let base = normalize(&format!("http://{address}/cloud")).unwrap();
            let actual = tauri::async_runtime::block_on(check(&base));
            match expected {
                Ok(needs_setup) => assert_eq!(actual.ok().unwrap().needs_setup, needs_setup),
                Err(message) => assert!(actual.err().unwrap().contains(message)),
            }
            server.join().unwrap();
        }
    }
}
