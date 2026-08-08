use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

/// 兜底 haiku 模型必须是**完整 ID**：第三方网关按模型名精确匹配 provider，
/// 简写（`claude-haiku-4-5`）会被判 `model_not_allowed` 并返回 503 no_available_providers。
const DEFAULT_MODEL: &str = "claude-haiku-4-5-20251001";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const DEFAULT_BASE_URL: &str = "https://api.anthropic.com";

#[derive(Debug, Clone)]
pub struct ClaudeCredentials {
    pub api_key: String,
    pub base_url: String,
    pub model: String,
}

/// 从 ~/.claude/settings.json 的 env 字段读取 ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL /
/// ANTHROPIC_DEFAULT_HAIKU_MODEL。
/// OAuth 登录的 Claude Pro/Max 用户没有 sk，直接返回 None；调用方负责回落 CLI。
pub fn read_claude_credentials() -> Option<ClaudeCredentials> {
    let home = crate::platform::home_dir()?;
    let path = home.join(".claude").join("settings.json");
    let raw = std::fs::read_to_string(&path).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    let env = v.get("env")?.as_object()?;
    let api_key = env.get("ANTHROPIC_API_KEY")?.as_str()?.trim().to_string();
    if api_key.is_empty() {
        return None;
    }
    let base_url = env
        .get("ANTHROPIC_BASE_URL")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());
    let model = normalize_haiku_model(
        env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
            .and_then(|v| v.as_str()),
    );
    Some(ClaudeCredentials {
        api_key,
        base_url,
        model,
    })
}

/// 把用户配置里的 haiku 模型归一化成网关可路由的完整 ID。
/// 空值、`haiku` 这类别名、以及缺日期后缀的简写都回落 DEFAULT_MODEL；
/// 其他值（自建网关的自定义模型名）原样透传。
fn normalize_haiku_model(configured: Option<&str>) -> String {
    let trimmed = configured.unwrap_or("").trim();
    if trimmed.is_empty() || trimmed == "haiku" || trimmed == "claude-haiku-4-5" {
        return DEFAULT_MODEL.to_string();
    }
    trimmed.to_string()
}

/// base_url 末尾若已含 `/v1` 则只追加 `/messages`，否则追加 `/v1/messages`。
fn build_messages_url(base_url: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    if trimmed.ends_with("/v1") {
        format!("{}/messages", trimmed)
    } else {
        format!("{}/v1/messages", trimmed)
    }
}

#[derive(Serialize)]
struct MessagesRequest<'a> {
    model: &'a str,
    max_tokens: u32,
    messages: Vec<MessageItem<'a>>,
}

#[derive(Serialize)]
struct MessageItem<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Deserialize)]
struct MessagesResponse {
    #[serde(default)]
    content: Vec<ContentBlock>,
}

#[derive(Deserialize)]
struct ContentBlock {
    #[serde(rename = "type", default)]
    block_type: String,
    #[serde(default)]
    text: String,
}

/// 调用 Anthropic /v1/messages 接口，单轮对话。返回拼接后的纯文本。
pub async fn call_haiku_messages(
    creds: &ClaudeCredentials,
    prompt: &str,
    max_tokens: u32,
    timeout: Duration,
) -> Result<String, String> {
    let url = build_messages_url(&creds.base_url);
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| format!("HTTP client init failed: {}", e))?;

    let body = MessagesRequest {
        model: &creds.model,
        max_tokens,
        messages: vec![MessageItem {
            role: "user",
            content: prompt,
        }],
    };

    let resp = client
        .post(&url)
        .header("x-api-key", &creds.api_key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("HTTP send failed: {}", e))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {}: {}", status, body));
    }

    let parsed: MessagesResponse = resp
        .json()
        .await
        .map_err(|e| format!("Parse response failed: {}", e))?;

    let text = parsed
        .content
        .into_iter()
        .filter(|b| b.block_type == "text")
        .map(|b| b.text)
        .collect::<Vec<_>>()
        .join("");

    let trimmed = text.trim();
    if trimmed.is_empty() {
        Err("Empty response from Claude API".to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_url_appends_v1_messages_when_missing() {
        assert_eq!(
            build_messages_url("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_messages_url("https://api.anthropic.com/"),
            "https://api.anthropic.com/v1/messages"
        );
    }

    #[test]
    fn build_url_only_appends_messages_when_v1_present() {
        assert_eq!(
            build_messages_url("https://api.nexus.lingmiaoai.com/v1"),
            "https://api.nexus.lingmiaoai.com/v1/messages"
        );
        assert_eq!(
            build_messages_url("https://api.nexus.lingmiaoai.com/v1/"),
            "https://api.nexus.lingmiaoai.com/v1/messages"
        );
    }

    // 回归：简写模型名会让第三方网关返回 503 no_available_providers（model_not_allowed）。
    #[test]
    fn normalize_haiku_model_upgrades_shortcuts_to_full_id() {
        assert_eq!(normalize_haiku_model(None), DEFAULT_MODEL);
        assert_eq!(normalize_haiku_model(Some("")), DEFAULT_MODEL);
        assert_eq!(normalize_haiku_model(Some("  ")), DEFAULT_MODEL);
        assert_eq!(normalize_haiku_model(Some("haiku")), DEFAULT_MODEL);
        assert_eq!(normalize_haiku_model(Some("claude-haiku-4-5")), DEFAULT_MODEL);
    }

    #[test]
    fn normalize_haiku_model_passes_through_explicit_ids() {
        assert_eq!(
            normalize_haiku_model(Some("claude-haiku-4-5-20251001")),
            "claude-haiku-4-5-20251001"
        );
        assert_eq!(
            normalize_haiku_model(Some(" custom-gateway-haiku ")),
            "custom-gateway-haiku"
        );
    }

    #[test]
    fn parse_response_extracts_text_blocks() {
        let raw = r#"{
            "content": [
                {"type": "text", "text": "hello "},
                {"type": "text", "text": "world"}
            ]
        }"#;
        let parsed: MessagesResponse = serde_json::from_str(raw).unwrap();
        let joined: String = parsed
            .content
            .into_iter()
            .filter(|b| b.block_type == "text")
            .map(|b| b.text)
            .collect();
        assert_eq!(joined, "hello world");
    }

    #[test]
    fn parse_response_ignores_non_text_blocks() {
        let raw = r#"{
            "content": [
                {"type": "thinking", "text": "internal"},
                {"type": "text", "text": "answer"}
            ]
        }"#;
        let parsed: MessagesResponse = serde_json::from_str(raw).unwrap();
        let joined: String = parsed
            .content
            .into_iter()
            .filter(|b| b.block_type == "text")
            .map(|b| b.text)
            .collect();
        assert_eq!(joined, "answer");
    }
}
