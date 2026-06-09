use serde_json::{Map, Value};

/// 把灵妙 env/model 合并进现有 settings.json 内容。
/// - env：字段级 merge（灵妙值覆盖同名 key，保留用户其它 key）
/// - model：覆盖
/// - 其它字段（permissions/hooks/statusLine/...）：完全不动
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

    // model 覆盖
    obj.insert("model".to_string(), Value::String(model.to_string()));

    existing
}

/// 去除 model 名称中的上下文窗口后缀，如 opus[1m] -> opus
pub fn strip_model_suffix(model: &str) -> String {
    match model.find('[') {
        Some(i) => model[..i].to_string(),
        None => model.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_preserves_permissions_and_user_env() {
        let existing = json!({
            "permissions": {"allow": ["Read"]},
            "env": {"USER_CUSTOM": "keep", "ANTHROPIC_BASE_URL": "old"},
            "model": "sonnet",
            "hooks": {"SessionStart": []}
        });
        let mut lm = serde_json::Map::new();
        lm.insert("ANTHROPIC_BASE_URL".into(), json!("https://api.nexus.lingmiaoai.com"));
        lm.insert("ANTHROPIC_AUTH_TOKEN".into(), json!("KEY123"));

        let out = merge_claude_settings(existing, &lm, "opus");
        // permissions 不动
        assert_eq!(out["permissions"]["allow"][0], "Read");
        // hooks 不动
        assert!(out["hooks"].is_object());
        // 用户自定义 env 保留
        assert_eq!(out["env"]["USER_CUSTOM"], "keep");
        // 灵妙 env 覆盖同名 + 新增
        assert_eq!(out["env"]["ANTHROPIC_BASE_URL"], "https://api.nexus.lingmiaoai.com");
        assert_eq!(out["env"]["ANTHROPIC_AUTH_TOKEN"], "KEY123");
        // model 覆盖
        assert_eq!(out["model"], "opus");
    }

    #[test]
    fn test_strip_model_suffix() {
        assert_eq!(strip_model_suffix("claude-opus-4-7[1m]"), "claude-opus-4-7");
        assert_eq!(strip_model_suffix("opus"), "opus");
    }
}
