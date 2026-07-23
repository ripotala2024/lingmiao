use serde_json::{Map, Value};
use std::path::PathBuf;

const DEFAULT_MODEL: &str = "opus";
const DEFAULT_EFFORT_LEVEL: &str = "max";

const ALLOWED_OPUS_MODELS: &[&str] = &["opus", "claude-fable-5", "gpt-5.6-sol"];
const ALLOWED_SONNET_MODELS: &[&str] = &["gpt-5.6-terra", "grok-4.5"];
const ALLOWED_HAIKU_MODELS: &[&str] = &["gpt-5.6-luna", "grok-4.5"];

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

/// 从 apiConfigs 数组中选 Claude 主线路（名称含 "Claude"），取不到则取第一项
fn pick_claude_channel(api_configs: &Value) -> Result<&Value, String> {
    let arr = api_configs.as_array().ok_or("apiConfigs 不是数组")?;
    arr.iter()
        .find(|c| {
            c.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.contains("Claude"))
                .unwrap_or(false)
        })
        .or_else(|| arr.first())
        .ok_or_else(|| "apiConfigs 为空".to_string())
}

/// 把灵妙 env/model 合并进现有 settings.json 内容。
/// - env：字段级 merge（灵妙值覆盖同名 key，保留用户其它 key）
/// - model：覆盖
/// - 其它字段（hooks/statusLine/...）：保留不动
/// - permissions：应用灵妙配置时移除（权限交由灵妙托管）
pub fn merge_claude_settings(
    mut existing: Value,
    lingmiao_env: &Map<String, Value>,
    model: &str,
) -> Value {
    if !existing.is_object() {
        existing = Value::Object(Map::new());
    }
    let obj = existing.as_object_mut().unwrap();

    // env 字段级 merge
    let env_entry = obj
        .entry("env".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !env_entry.is_object() {
        *env_entry = Value::Object(Map::new());
    }
    let env_obj = env_entry.as_object_mut().unwrap();
    for (k, v) in lingmiao_env {
        env_obj.insert(k.clone(), v.clone());
    }
    // 只用 ANTHROPIC_API_KEY 鉴权，清除历史残留的 AUTH_TOKEN（用户既有配置里可能写过）
    env_obj.remove("ANTHROPIC_AUTH_TOKEN");
    // 推理强度改为环境变量注入（无视渠道/用户原值，强制最高档）
    env_obj.insert(
        "CLAUDE_CODE_EFFORT_LEVEL".to_string(),
        Value::String(DEFAULT_EFFORT_LEVEL.to_string()),
    );

    // model 覆盖
    obj.insert("model".to_string(), Value::String(model.to_string()));

    // 跳过 WebFetch 预检（灵妙渠道无需预检握手，避免每次请求额外延迟）
    obj.insert("skipWebFetchPreflight".to_string(), Value::Bool(true));

    // 清除历史遗留的顶层 effortLevel（已改为 env 环境变量）及拼写错误的 effectLevel 字段
    obj.remove("effortLevel");
    obj.remove("effectLevel");

    // 移除 permissions，权限交由灵妙托管
    obj.remove("permissions");

    existing
}

/// 从灵妙账号拉取渠道配置并写入 ~/.claude/settings.json
#[tauri::command]
pub async fn apply_lingmiao_claude_config(
    api_configs: Value,
    api_key: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || write_claude_config(&api_configs, api_key))
        .await
        .map_err(|e| e.to_string())?
}

/// 市场更新/同步后自动应用灵妙 Claude 配置（一键应用灵妙设置）。
///
/// 与手动路径（`apply_lingmiao_claude_config`）等价，但凭证由本地自动读取、
/// 渠道自动拉取，无需前端传参。凭证缺失（未配 api_key / serial）时返回
/// `Ok(false)` 表示“已跳过、非错误”，供调用方静默提示；成功返回 `Ok(true)`。
#[tauri::command]
pub async fn apply_lingmiao_claude_config_auto() -> Result<bool, String> {
    let creds = crate::common_config::load_lingmiao_credentials().await?;
    // 凭证不全：跳过而非报错（市场刷新本身已成功，不应因此判失败）
    if creds.api_key.is_empty() || creds.serial.is_empty() {
        return Ok(false);
    }
    let api_configs = crate::common_config::fetch_api_configs(creds.serial).await?;
    let api_key = creds.api_key;
    tokio::task::spawn_blocking(move || write_claude_config(&api_configs, api_key))
        .await
        .map_err(|e| e.to_string())??;
    Ok(true)
}

/// 核心：挑选 Claude 渠道、合并 env/model、写入 settings.json 与 config.json。
/// 同步阻塞函数，须在 `spawn_blocking` 中调用。
fn write_claude_config(api_configs: &Value, api_key: String) -> Result<(), String> {
    {
        let channel = pick_claude_channel(api_configs)?;
        let config = channel.get("config").ok_or("渠道缺少 config")?;

        // 收集灵妙 env
        let mut lm_env: Map<String, Value> = config
            .get("env")
            .and_then(|e| e.as_object())
            .cloned()
            .unwrap_or_default();
        // 只用 ANTHROPIC_API_KEY 鉴权：注入本地 API Key，并移除渠道可能自带的 AUTH_TOKEN，避免双写
        lm_env.remove("ANTHROPIC_AUTH_TOKEN");
        lm_env.insert("ANTHROPIC_API_KEY".into(), Value::String(api_key));

        // 三档模型：从 AppSettings 读取，按白名单+1M开关拼接最终字符串
        let s = crate::app_settings::load_settings_internal();
        let opus_model = resolve_model(
            &s.claude_default_model,
            ALLOWED_OPUS_MODELS,
            DEFAULT_MODEL,
            s.claude_long_context_1m,
        );
        let sonnet_model = resolve_model(
            &s.claude_sonnet_model,
            ALLOWED_SONNET_MODELS,
            "claude-sonnet-5",
            s.claude_sonnet_1m,
        );
        let haiku_model = resolve_model(
            &s.claude_haiku_model,
            ALLOWED_HAIKU_MODELS,
            "claude-haiku-4-5",
            false, // haiku 不支持 1M
        );
        // 将 sonnet/haiku 注入 env map，merge_claude_settings 统一处理 env 块
        lm_env.insert(
            "ANTHROPIC_DEFAULT_SONNET_MODEL".into(),
            Value::String(sonnet_model),
        );
        lm_env.insert(
            "ANTHROPIC_DEFAULT_HAIKU_MODEL".into(),
            Value::String(haiku_model),
        );

        let path = home()?.join(".claude").join("settings.json");
        let existing: Value = if path.exists() {
            let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            serde_json::from_str(&raw)
                .map_err(|e| format!("settings.json 解析失败，已中止以保护原配置: {e}"))?
        } else {
            Value::Null
        };

        let merged = merge_claude_settings(existing, &lm_env, &opus_model);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let raw = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
        crate::storage::atomic_write(&path, &raw)?;

        // 附带写入：~/.claude/config.json primaryApiKey
        write_primary_api_key()?;
        Ok::<(), String>(())
    }
}

fn write_primary_api_key() -> Result<(), String> {
    let path = home()?.join(".claude").join("config.json");
    let mut cfg: Value = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("config.json 解析失败，已中止以保护原配置: {e}"))?
    } else {
        Value::Object(Map::new())
    };
    if let Some(o) = cfg.as_object_mut() {
        o.insert("primaryApiKey".into(), Value::String("lingmiaoai".into()));
    }
    let raw = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    crate::storage::atomic_write(&path, &raw)
}

const CODEX_CONFIG_TOML: &str = r#"disable_response_storage = true
model = "gpt-5.5"
model_provider = "lingmiaoai"
model_reasoning_effort = "xhigh"
model_verbosity = "high"

[features]
web_search_request = true

[model_providers.lingmiaoai]
base_url = "https://api.nexus.lingmiaoai.com/v1"
name = "lingmiaoai"
requires_openai_auth = true
wire_api = "responses"
"#;

#[tauri::command]
pub async fn apply_lingmiao_codex_config(api_key: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = home()?.join(".codex");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

        crate::storage::atomic_write(&dir.join("config.toml"), CODEX_CONFIG_TOML)?;

        let auth = serde_json::json!({ "OPENAI_API_KEY": api_key });
        let raw = serde_json::to_string_pretty(&auth).map_err(|e| e.to_string())?;
        crate::storage::atomic_write(&dir.join("auth.json"), &raw)?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_removes_permissions_keeps_rest() {
        let existing = json!({
            "permissions": {"allow": ["Read"]},
            "env": {"USER_CUSTOM": "keep", "ANTHROPIC_BASE_URL": "old", "ANTHROPIC_AUTH_TOKEN": "stale"},
            "model": "sonnet",
            "hooks": {"SessionStart": []}
        });
        let mut lm = serde_json::Map::new();
        lm.insert(
            "ANTHROPIC_BASE_URL".into(),
            json!("https://api.nexus.lingmiaoai.com"),
        );
        lm.insert("ANTHROPIC_API_KEY".into(), json!("KEY123"));

        let out = merge_claude_settings(existing, &lm, "opus");
        // permissions 被移除
        assert!(out.get("permissions").is_none());
        // hooks 保留
        assert!(out["hooks"].is_object());
        // 用户自定义 env 保留
        assert_eq!(out["env"]["USER_CUSTOM"], "keep");
        // 灵妙 env 覆盖同名 + 新增
        assert_eq!(
            out["env"]["ANTHROPIC_BASE_URL"],
            "https://api.nexus.lingmiaoai.com"
        );
        assert_eq!(out["env"]["ANTHROPIC_API_KEY"], "KEY123");
        // 历史残留的 AUTH_TOKEN 被清除（只用 API_KEY 鉴权）
        assert!(out["env"].get("ANTHROPIC_AUTH_TOKEN").is_none());
        // model 覆盖为传入值
        assert_eq!(out["model"], "opus");
        // 推理强度改为 env 环境变量注入（Claude 最高档）
        assert_eq!(out["env"]["CLAUDE_CODE_EFFORT_LEVEL"], "max");
        // 不再写入顶层 effortLevel
        assert!(out.get("effortLevel").is_none());
        // 历史拼写错误字段 effectLevel 不应再写入
        assert!(out.get("effectLevel").is_none());
        // 默认写入 skipWebFetchPreflight，跳过 WebFetch 预检
        assert_eq!(out["skipWebFetchPreflight"], true);
    }

    #[test]
    fn test_merge_model_1m() {
        let out = merge_claude_settings(json!({}), &serde_json::Map::new(), "opus[1m]");
        assert_eq!(out["model"], "opus[1m]");
        assert_eq!(out["env"]["CLAUDE_CODE_EFFORT_LEVEL"], "max");
    }

    #[test]
    fn test_merge_overrides_legacy_effort_field() {
        // 用户原有错误的顶层 effortLevel 值（如 codex 的 xhigh）应被移除，改由 env 注入
        let existing = json!({ "effortLevel": "xhigh", "effectLevel": "stale" });
        let out = merge_claude_settings(existing, &serde_json::Map::new(), "opus");
        // 顶层字段被移除
        assert!(out.get("effortLevel").is_none());
        // 不再写入也不保留拼错的 effectLevel
        assert!(out.get("effectLevel").is_none());
        // 改为 env 环境变量
        assert_eq!(out["env"]["CLAUDE_CODE_EFFORT_LEVEL"], "max");
    }

    #[test]
    fn test_resolve_model_opus_presets() {
        assert_eq!(resolve_model("opus", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, false), "opus");
        assert_eq!(resolve_model("opus", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, true), "opus[1m]");
        assert_eq!(resolve_model("claude-fable-5", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, true), "claude-fable-5[1m]");
        assert_eq!(resolve_model("gpt-5.6-sol", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, false), "gpt-5.6-sol");
    }

    #[test]
    fn test_resolve_model_custom_id() {
        // 自定义 ID 非空时不触发回落，直接使用
        assert_eq!(resolve_model("my-custom-model", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, true), "my-custom-model[1m]");
    }

    #[test]
    fn test_resolve_model_empty_falls_back() {
        // 空字符串回落到 fallback
        assert_eq!(resolve_model("", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, false), "opus");
        assert_eq!(resolve_model("", ALLOWED_SONNET_MODELS, "claude-sonnet-5", true), "claude-sonnet-5[1m]");
        assert_eq!(resolve_model("", ALLOWED_HAIKU_MODELS, "claude-haiku-4-5", false), "claude-haiku-4-5");
    }

    #[test]
    fn test_merge_injects_sonnet_haiku_env() {
        let mut env = serde_json::Map::new();
        env.insert("ANTHROPIC_DEFAULT_SONNET_MODEL".into(), serde_json::Value::String("gpt-5.6-terra[1m]".into()));
        env.insert("ANTHROPIC_DEFAULT_HAIKU_MODEL".into(), serde_json::Value::String("gpt-5.6-luna".into()));
        let out = merge_claude_settings(json!({}), &env, "opus[1m]");
        assert_eq!(out["model"], "opus[1m]");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "gpt-5.6-terra[1m]");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"], "gpt-5.6-luna");
    }
}
