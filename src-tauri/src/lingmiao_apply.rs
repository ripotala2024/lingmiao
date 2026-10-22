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
            "sonnet",
            s.claude_sonnet_1m,
        );
        let haiku_model = resolve_model(
            &s.claude_haiku_model,
            ALLOWED_HAIKU_MODELS,
            "claude-haiku-4-5-20251001",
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
        // 顺带校正 statusLine 指向当前 aib 版本（插件升级后旧路径会失效）。
        // 失败不影响主流程：statusLine 只是状态栏，渠道配置已经写成功了。
        let _ = repair_statusline_inner();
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

// ── aib statusLine 版本校正 ───────────────────────────────────────────────────

/// statusLine 校正结果。`changed=false` 表示已指向当前版本、未写盘。
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StatuslineRepair {
    pub changed: bool,
    pub plugin_version: String,
    pub command: String,
}

/// 构造 statusLine 命令字符串。
///
/// 必须与 aib 插件 `hooks/aib-statusline/setup.mjs::buildCommand` 完全一致
/// （`node "<pluginRoot>/bin/aib-statusline.mjs"`），否则两侧会互相覆盖：
/// nezha 写一版、下个会话 hook 再改回去，settings.json 反复抖动。
fn build_statusline_command(plugin_root: &std::path::Path) -> String {
    let launcher = plugin_root.join("bin").join("aib-statusline.mjs");
    format!("node \"{}\"", launcher.to_string_lossy())
}

/// 把 settings.json 里的 statusLine 校正为指向 `command`。
/// 幂等：已一致则返回 false 且不写盘。其它字段一律保留不动。
fn merge_statusline(existing: &mut Value, command: &str) -> bool {
    if !existing.is_object() {
        *existing = Value::Object(Map::new());
    }
    let obj = existing.as_object_mut().unwrap();
    let already = obj
        .get("statusLine")
        .map(|sl| {
            sl.get("type").and_then(|t| t.as_str()) == Some("command")
                && sl.get("command").and_then(|c| c.as_str()) == Some(command)
        })
        .unwrap_or(false);
    if already {
        return false;
    }
    obj.insert(
        "statusLine".to_string(),
        serde_json::json!({ "type": "command", "command": command }),
    );
    true
}

/// 同步实现：解析当前 aib 插件根 → 校正 settings.json 的 statusLine。
/// 须在 `spawn_blocking` 中调用。
fn repair_statusline_inner() -> Result<StatuslineRepair, String> {
    let (plugin_root, plugin_version, _) = crate::skills::resolve_aib_plugin_root("bin")?;
    let launcher = plugin_root.join("bin").join("aib-statusline.mjs");
    // launcher 缺失说明该版本没带 statusline 组件，写进去只会得到一个坏命令
    if !launcher.is_file() {
        return Err(format!(
            "aib {plugin_version} 未包含 bin/aib-statusline.mjs，跳过 statusLine 校正"
        ));
    }
    let command = build_statusline_command(&plugin_root);

    let path = home()?.join(".claude").join("settings.json");
    let mut existing: Value = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("settings.json 解析失败，已中止以保护原配置: {e}"))?
    } else {
        Value::Null
    };

    let changed = merge_statusline(&mut existing, &command);
    if changed {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let raw = serde_json::to_string_pretty(&existing).map_err(|e| e.to_string())?;
        crate::storage::atomic_write(&path, &raw)?;
    }
    Ok(StatuslineRepair {
        changed,
        plugin_version,
        command,
    })
}

/// 把 `~/.claude/settings.json` 的 statusLine 校正到当前安装的 aib 版本。
///
/// 插件升级后旧版本目录会被删除，statusLine 里写死的旧路径随即失效，
/// 而 aib 自身的 SessionStart hook 只能在**下一个会话**才自愈。这里让
/// 「一键应用灵妙配置」和「插件/市场更新」立刻修好，用户无需手动介入。
#[tauri::command]
pub async fn repair_aib_statusline() -> Result<StatuslineRepair, String> {
    tokio::task::spawn_blocking(repair_statusline_inner)
        .await
        .map_err(|e| e.to_string())?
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
    fn test_apply_model_fields_clears_1m_suffix() {
        // 关掉 1M 开关后，旧的 opus[1m] 必须被清掉，而不是残留生效
        let existing = json!({
            "model": "opus[1m]",
            "env": {
                "ANTHROPIC_API_KEY": "sk-keep",
                "ANTHROPIC_DEFAULT_SONNET_MODEL": "sonnet[1m]",
                "ANTHROPIC_DEFAULT_HAIKU_MODEL": "claude-haiku-4-5-20251001"
            },
            "statusLine": { "type": "command" },
            "permissions": { "allow": ["Bash"] }
        });
        let out = apply_model_fields(existing, "opus", "sonnet", "claude-haiku-4-5-20251001");
        assert_eq!(out["model"], "opus");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "sonnet");
        // 鉴权 / statusLine / permissions 不属于本命令职责，必须原样保留
        assert_eq!(out["env"]["ANTHROPIC_API_KEY"], "sk-keep");
        assert_eq!(out["statusLine"]["type"], "command");
        assert_eq!(out["permissions"]["allow"][0], "Bash");
    }

    #[test]
    fn test_apply_model_fields_writes_1m_suffix() {
        let out = apply_model_fields(
            json!({}),
            "opus[1m]",
            "sonnet[1m]",
            "claude-haiku-4-5-20251001",
        );
        assert_eq!(out["model"], "opus[1m]");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "sonnet[1m]");
        assert_eq!(
            out["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"],
            "claude-haiku-4-5-20251001"
        );
    }

    #[test]
    fn test_apply_model_fields_handles_non_object_root() {
        // settings.json 是 null / 标量时不应 panic，退化为新建对象
        let out = apply_model_fields(Value::Null, "opus", "sonnet", "haiku");
        assert_eq!(out["model"], "opus");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "sonnet");
    }

    #[test]
    fn test_apply_model_fields_repairs_non_object_env() {
        let out = apply_model_fields(json!({ "env": "broken" }), "opus", "sonnet", "haiku");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"], "haiku");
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
        assert_eq!(resolve_model("grok-4.7", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, true), "grok-4.7[1m]");
        assert_eq!(resolve_model("gpt-6.1-sol", ALLOWED_OPUS_MODELS, DEFAULT_MODEL, false), "gpt-6.1-sol");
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
        assert_eq!(resolve_model("", ALLOWED_SONNET_MODELS, "claude-sonnet-5-5", true), "claude-sonnet-5-5[1m]");
        assert_eq!(resolve_model("", ALLOWED_HAIKU_MODELS, "claude-haiku-4-5", false), "claude-haiku-4-5");
    }

    #[test]
    fn test_build_statusline_command_matches_aib_hook() {
        // 必须与 aib setup.mjs::buildCommand 逐字节一致，否则两侧反复互相覆盖
        let cmd = build_statusline_command(std::path::Path::new("/u/.claude/plugins/cache/lingmiaoai/aib/2.4.41"));
        assert_eq!(
            cmd,
            "node \"/u/.claude/plugins/cache/lingmiaoai/aib/2.4.41/bin/aib-statusline.mjs\""
        );
    }

    #[test]
    fn test_merge_statusline_upgrades_stale_version() {
        // 复现 bug：statusLine 停留在已被删除的旧版本路径
        let mut existing = json!({
            "model": "opus[1m]",
            "env": {"KEEP": "yes"},
            "statusLine": {
                "type": "command",
                "command": "node \"/u/.claude/plugins/cache/lingmiaoai/aib/2.4.40/bin/aib-statusline.mjs\""
            }
        });
        let target = "node \"/u/.claude/plugins/cache/lingmiaoai/aib/2.4.41/bin/aib-statusline.mjs\"";
        assert!(merge_statusline(&mut existing, target));
        assert_eq!(existing["statusLine"]["command"], target);
        assert_eq!(existing["statusLine"]["type"], "command");
        // 其它字段不受影响
        assert_eq!(existing["model"], "opus[1m]");
        assert_eq!(existing["env"]["KEEP"], "yes");
    }

    #[test]
    fn test_merge_statusline_idempotent() {
        let target = "node \"/u/aib/2.4.41/bin/aib-statusline.mjs\"";
        let mut existing = json!({ "statusLine": { "type": "command", "command": target } });
        // 已一致 → 不写盘
        assert!(!merge_statusline(&mut existing, target));
    }

    #[test]
    fn test_merge_statusline_creates_when_absent() {
        let target = "node \"/u/aib/2.4.41/bin/aib-statusline.mjs\"";
        // 完全没有 statusLine 字段
        let mut existing = json!({ "model": "opus" });
        assert!(merge_statusline(&mut existing, target));
        assert_eq!(existing["statusLine"]["command"], target);

        // 非对象（用户手写坏值 / 文件不存在时的 Null）也要能修
        let mut null_val = Value::Null;
        assert!(merge_statusline(&mut null_val, target));
        assert_eq!(null_val["statusLine"]["command"], target);

        let mut wrong_type = json!({ "statusLine": "node foo.mjs" });
        assert!(merge_statusline(&mut wrong_type, target));
        assert_eq!(wrong_type["statusLine"]["command"], target);
    }

    /// 端到端：真实读写临时 HOME 下的 settings.json，验证版本选择 + 幂等 + 字段保留。
    /// 需改 $HOME，与并行测试冲突，故 ignore；用
    /// `cargo test -- --ignored repair_statusline_end_to_end` 单独跑。
    #[test]
    #[ignore]
    fn repair_statusline_end_to_end() {
        let root = std::path::Path::new("/tmp/slrepair");
        std::env::set_var("HOME", root);

        let r = repair_statusline_inner().expect("校正应成功");
        // fallback 按数值序选版本：2.4.41 > 2.4.9，不能被字典序骗到
        assert_eq!(r.plugin_version, "2.4.41");
        assert!(r.changed, "旧版本路径应被改写");
        assert!(r.command.contains("aib/2.4.41/bin/aib-statusline.mjs"));

        let raw = std::fs::read_to_string(root.join(".claude/settings.json")).unwrap();
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["statusLine"]["command"], r.command);
        // 同文件里的其它字段没被冲掉
        assert_eq!(v["model"], "opus[1m]");

        // 二次调用幂等：不再写盘
        let r2 = repair_statusline_inner().expect("二次校正应成功");
        assert!(!r2.changed, "已正确时不应写盘");
    }

    #[test]
    fn test_merge_injects_sonnet_haiku_env() {
        let mut env = serde_json::Map::new();
        env.insert("ANTHROPIC_DEFAULT_SONNET_MODEL".into(), serde_json::Value::String("gpt-6.1-sol[1m]".into()));
        env.insert("ANTHROPIC_DEFAULT_HAIKU_MODEL".into(), serde_json::Value::String("gpt-6.1-luna".into()));
        let out = merge_claude_settings(json!({}), &env, "opus[1m]");
        assert_eq!(out["model"], "opus[1m]");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_SONNET_MODEL"], "gpt-6.1-sol[1m]");
        assert_eq!(out["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"], "gpt-6.1-luna");
    }
}
