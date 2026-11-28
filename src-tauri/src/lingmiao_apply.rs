use serde_json::{Map, Value};
use std::path::PathBuf;

const DEFAULT_MODEL: &str = "opus";
const DEFAULT_EFFORT_LEVEL: &str = "max";

const ALLOWED_OPUS_MODELS: &[&str] = &["opus", "gpt-6.1-sol", "grok-4.7"];
const ALLOWED_SONNET_MODELS: &[&str] = &["sonnet", "gpt-6.1-sol", "grok-4.7"];
const ALLOWED_HAIKU_MODELS: &[&str] = &["claude-haiku-4-5-20251001", "gpt-6.1-luna", "grok-4.6"];

/// 将模型基名解析为最终写入 settings.json 的字符串。
/// - base 在白名单中 → 直接使用
/// - base 非空但不在白名单（自定义 ID）→ 直接使用（不触发回落）
/// - base 为空 → 回落 fallback
/// - use_1m = true → 拼接 [1m] 后缀
fn resolve_model(base: &str, allowed: &[&str], fallback: &str, use_1m: bool) -> String {
    let b = if !base.is_empty() {
        base
    } else if allowed.contains(&fallback) || !fallback.is_empty() {
        fallback
    } else {
        DEFAULT_MODEL
    };
    if use_1m {
        format!("{b}[1m]")
    } else {
        b.to_string()
    }
}

fn home() -> Result<PathBuf, String> {
    crate::platform::home_dir().ok_or_else(|| "找不到用户目录".to_string())
}

/// 把三档模型写进 settings.json 的 `model` + 两个 `*_MODEL` env key，其余字段原样保留。
/// 纯函数，便于单测；副作用（读写文件）留在 sync_model_fields。
fn apply_model_fields(mut root: Value, opus: &str, sonnet: &str, haiku: &str) -> Value {
    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let obj = root.as_object_mut().unwrap();
    obj.insert("model".to_string(), Value::String(opus.to_string()));

    let env_entry = obj
        .entry("env".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !env_entry.is_object() {
        *env_entry = Value::Object(Map::new());
    }
    let env_obj = env_entry.as_object_mut().unwrap();
    env_obj.insert(
        "ANTHROPIC_DEFAULT_SONNET_MODEL".to_string(),
        Value::String(sonnet.to_string()),
    );
    env_obj.insert(
        "ANTHROPIC_DEFAULT_HAIKU_MODEL".to_string(),
        Value::String(haiku.to_string()),
    );
    root
}

/// 同步阻塞函数，须在 `spawn_blocking` 中调用。
fn sync_model_fields() -> Result<(), String> {
    let s = crate::app_settings::load_settings_internal();
    let opus = resolve_model(
        &s.claude_default_model,
        ALLOWED_OPUS_MODELS,
        DEFAULT_MODEL,
        s.claude_long_context_1m,
    );
    let sonnet = resolve_model(
        &s.claude_sonnet_model,
        ALLOWED_SONNET_MODELS,
        "sonnet",
        s.claude_sonnet_1m,
    );
    let haiku = resolve_model(
        &s.claude_haiku_model,
        ALLOWED_HAIKU_MODELS,
        "claude-haiku-4-5-20251001",
        false, // haiku 不支持 1M
    );

    let path = home()?.join(".claude").join("settings.json");
    let existing: Value = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("settings.json 解析失败，已中止以保护原配置: {e}"))?
    } else {
        Value::Null
    };

    let merged = apply_model_fields(existing, &opus, &sonnet, &haiku);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
    crate::storage::atomic_write(&path, &raw)
}

/// 设置面板切换模型 / 1M 开关后即时落盘，无需再点「一键应用灵妙配置」。
///
/// 与 `apply_lingmiao_claude_config` 的区别：只改模型三档字段，不触碰鉴权 env、
/// permissions、statusLine，也不需要灵妙凭证——关掉 1M 开关即刻清掉 `[1m]` 后缀。
#[tauri::command]
pub async fn sync_claude_model_settings() -> Result<(), String> {
    tokio::task::spawn_blocking(sync_model_fields)
        .await
        .map_err(|e| e.to_string())?
}


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn model_settings_preserve_unrelated_fields() {
        let out = apply_model_fields(json!({ "custom": true }), "opus", "sonnet", "haiku");
        assert_eq!(out["model"], "opus");
        assert_eq!(out["custom"], true);
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "sonnet");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"], "haiku");
    }

    #[test]
    fn custom_model_and_long_context_are_resolved() {
        assert_eq!(resolve_model("custom-model", &["opus"], "opus", false), "custom-model");
        assert_eq!(resolve_model("opus", &["opus"], "opus", true), "opus[1m]");
    }
}
