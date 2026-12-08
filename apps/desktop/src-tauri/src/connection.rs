use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

pub fn normalize(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    let u = Url::parse(raw).map_err(|_| "请输入完整的 HTTPS 地址或本机 HTTP 地址".to_string())?;
    if u.host_str().is_none() || !u.username().is_empty() || u.password().is_some()
        || u.query().is_some() || u.fragment().is_some() {
        return Err("地址不能包含凭证、查询参数或片段".into());
    }
    let host = u.host_str().unwrap_or_default();
    if ["tauri.localhost", "ipc.localhost", "asset.localhost", "app.localhost"].contains(&host) {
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

pub async fn probe(base: &Url) -> Result<Health, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none());
    if is_loopback(base) { builder = builder.no_proxy(); }
    let client = builder.build().map_err(|_| "无法初始化健康检查".to_string())?;
    let url = base.join("health").map_err(|_| "健康检查地址无效".to_string())?;
    let mut response = client.get(url).send().await
        .map_err(|_| "实例不可达、TLS 校验失败或请求超时".to_string())?;
    if !response.status().is_success() {
        return Err(format!("健康检查返回 HTTP {}（不跟随重定向）", response.status().as_u16()));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取健康检查失败".to_string())? {
        if data.len() + chunk.len() > 65536 { return Err("健康检查响应过大".into()); }
        data.extend_from_slice(&chunk);
    }
    let health: Health = serde_json::from_slice(&data).map_err(|_| "不是受支持的 CloudCLI 健康响应".to_string())?;
    if health.status != "ok" || health.install_mode.is_empty() {
        return Err("CloudCLI 尚未就绪".into());
    }
    Ok(health)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn url_policy() {
        assert_eq!(normalize("https://example.com/cloud").unwrap().as_str(), "https://example.com/cloud/");
        assert!(normalize("http://127.0.0.1:3001").is_ok());
        for url in ["http://example.com", "file:///tmp/test", "https://u:p@example.com",
            "https://example.com?token=secret", "https://example.com/#x", "http://tauri.localhost",
            "https://tauri.localhost", "javascript:alert(1)", "http://192.168.1.2"] {
            assert!(normalize(url).is_err(), "{url}");
        }
    }
    #[test]
    fn health_keeps_prefix() {
        assert_eq!(normalize("https://example.com/cli").unwrap().join("health").unwrap().as_str(),
            "https://example.com/cli/health");
    }
}
