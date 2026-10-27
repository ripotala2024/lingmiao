use std::collections::HashMap;
use std::fs;
// Path 仅被 #[cfg(windows)] 的 npm 包路径解析用到，非 Windows 平台会 unused import
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use crate::storage::{atomic_write, lingmiao_dir};
use crate::TaskManager;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

fn default_send_shortcut() -> String {
    "mod_enter".to_string()
}

fn normalize_send_shortcut(value: String) -> String {
    match value.as_str() {
        "enter" | "mod_enter" => value,
        _ => default_send_shortcut(),
    }
}

fn default_shift_enter_newline() -> bool {
    true
}

fn default_fable5_mode() -> String {
    "append".to_string()
}

fn default_claude_force_default_tui() -> bool {
    true
}

fn default_terminal_scrollback() -> u32 {
    1000
}

fn default_true() -> bool {
    true
}

fn default_use_sideloaded_conpty() -> bool {
    true
}

fn default_claude_opus_model() -> String {
    "opus".to_string()
}

fn default_claude_sonnet_model() -> String {
    "claude-sonnet-5-5".to_string()
}

fn default_claude_haiku_model() -> String {
    "claude-haiku-4-5-20251001".to_string()
}

/// scrollback 必须在 [500, 5000] 之间且为 500 的倍数；越界或非整步则就近 snap。
fn clamp_terminal_scrollback(value: u32) -> u32 {
    let clamped = value.clamp(500, 5000);
    ((clamped + 250) / 500) * 500
}

static CACHED_CLAUDE_VERSION: OnceLock<Mutex<Option<Option<String>>>> = OnceLock::new();
static CACHED_CODEX_VERSION: OnceLock<Mutex<Option<Option<String>>>> = OnceLock::new();
static SETTINGS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

const MAX_MODEL_OPTIONS: usize = 100;
const MAX_MODEL_ID_BYTES: usize = 1024;
const MAX_MODEL_LABEL_BYTES: usize = 256;
const MAX_REASONING_EFFORTS: usize = 32;
const MAX_REASONING_EFFORT_BYTES: usize = 128;

pub fn get_login_shell_env() -> &'static [(String, String)] {
    crate::platform::login_shell_env()
}

pub fn get_login_shell_path() -> &'static str {
    crate::platform::login_shell_path()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct AgentModelOption {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(rename = "reasoningEfforts", default)]
    pub reasoning_efforts: Vec<String>,
    #[serde(
        rename = "defaultReasoningEffort",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub default_reasoning_effort: Option<String>,
    /// 该模型是否支持 1M 上下文（Claude 把 1M 编码成 `<model>[1m]` 后缀，
    /// 不是独立 flag）。只影响任务级选择器是否渲染 1M 开关。
    #[serde(rename = "supports1m", default)]
    pub supports_1m: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentModelCatalog {
    #[serde(default)]
    pub models: Vec<AgentModelOption>,
    #[serde(default)]
    pub initialized: bool,
    #[serde(
        rename = "initializedAt",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub initialized_at: Option<i64>,
    #[serde(
        rename = "sourceVersion",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub source_version: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct AppSettings {
    #[serde(default)]
    pub claude_path: String,
    #[serde(default)]
    pub codex_path: String,
    #[serde(default = "default_send_shortcut")]
    pub send_shortcut: String,
    #[serde(default = "default_shift_enter_newline")]
    pub terminal_shift_enter_newline: bool,
    #[serde(default)]
    pub claude_long_context_1m: bool,
    /// Opus 档默认模型基名（如 "opus"、"gpt-6.1-sol"、"grok-4.7" 或自定义 ID）
    #[serde(default = "default_claude_opus_model")]
    pub claude_default_model: String,
    /// Sonnet 档默认模型（写入 ANTHROPIC_DEFAULT_SONNET_MODEL env）
    #[serde(default = "default_claude_sonnet_model")]
    pub claude_sonnet_model: String,
    /// Sonnet 档 1M 长上下文开关
    #[serde(default)]
    pub claude_sonnet_1m: bool,
    /// Haiku 档默认模型（写入 ANTHROPIC_DEFAULT_HAIKU_MODEL env）
    #[serde(default = "default_claude_haiku_model")]
    pub claude_haiku_model: String,
    #[serde(default)]
    pub claude_fable5_enabled: bool,
    #[serde(default = "default_fable5_mode")]
    pub claude_fable5_mode: String,
    #[serde(default)]
    pub happy_server_url: String,
    #[serde(default)]
    pub happy_webapp_url: String,
    /// 强制 Claude TUI 走 default（classic 主屏渲染）模式：通过 `--settings` 注入
    /// `{"tui":"default"}` 覆盖用户 ~/.claude/settings.json 中的 tui 字段，
    /// 避免 fullscreen 渲染下的部分终端副作用（如 CJK 复制乱码、滚轮被劫持等）。
    #[serde(default = "default_claude_force_default_tui")]
    pub claude_force_default_tui: bool,
    #[serde(default = "default_terminal_scrollback")]
    pub terminal_scrollback: u32,
    /// 项目打开时是否默认展开右侧文件面板（FileExplorer）。全局 UI 偏好，缺字段默认 true。
    #[serde(default = "default_true")]
    pub open_file_panel_on_project_open: bool,
    /// 终端框选松手后自动把选区复制到剪贴板（copy-on-select）。默认关闭：
    /// 每次框选都会覆盖剪贴板，对部分用户是反直觉行为。
    #[serde(default)]
    pub terminal_copy_on_select: bool,
    /// Windows：优先使用随包侧载的新版 ConPTY（修复部分系统全屏 TUI 输出不进
    /// scrollback、滚轮无法回滚）。侧载版异常时的手动兜底：改为 false 并重启，
    /// 回到系统内置 ConPTY。详见 platform/windows.rs::preload_sideloaded_conpty。
    #[serde(default = "default_use_sideloaded_conpty")]
    pub use_sideloaded_conpty: bool,
    /// 右栏 CloudCLI 入口的打开方式：true = 内建 webview 窗口（注入 token、免登录），
    /// false = 系统浏览器（要手动登录，但 JWT 7 天有效，实际是 7 天一次）。
    ///
    /// 这是 Spec A §7.1 的退路开关：webview 窗口与灵妙主窗口共处一个进程家族，
    /// 若实测发现它干扰终端选区/IME，摘掉的只是这个开关的默认值而不是整条功能。
    /// 默认 true——默认值应当是设计意图，退路是「发现干扰后能切」而非「默认先退」。
    #[serde(default = "default_true")]
    pub cloudcli_open_in_webview: bool,
    #[serde(default)]
    pub claude_model_catalog: AgentModelCatalog,
    #[serde(default)]
    pub codex_model_catalog: AgentModelCatalog,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            claude_path: String::new(),
            codex_path: String::new(),
            send_shortcut: default_send_shortcut(),
            terminal_shift_enter_newline: default_shift_enter_newline(),
            claude_long_context_1m: false,
            claude_default_model: default_claude_opus_model(),
            claude_sonnet_model: default_claude_sonnet_model(),
            claude_sonnet_1m: false,
            claude_haiku_model: default_claude_haiku_model(),
            claude_fable5_enabled: false,
            claude_fable5_mode: default_fable5_mode(),
            happy_server_url: String::new(),
            happy_webapp_url: String::new(),
            claude_force_default_tui: default_claude_force_default_tui(),
            terminal_scrollback: default_terminal_scrollback(),
            open_file_panel_on_project_open: default_true(),
            terminal_copy_on_select: false,
            use_sideloaded_conpty: default_use_sideloaded_conpty(),
            cloudcli_open_in_webview: default_true(),
            claude_model_catalog: AgentModelCatalog::default(),
            codex_model_catalog: AgentModelCatalog::default(),
        }
    }
}
pub struct AgentLaunchSpec {
    pub program: String,
    pub extra_env: Vec<(String, String)>,
}

fn get_agent_configured_path(settings: &AppSettings, agent: &str) -> String {
    match agent {
        "codex" => {
            if settings.codex_path.is_empty() {
                "codex".to_string()
            } else {
                settings.codex_path.clone()
            }
        }
        _ => {
            if settings.claude_path.is_empty() {
                "claude".to_string()
            } else {
                settings.claude_path.clone()
            }
        }
    }
}

fn clear_cached_versions() {
    *CACHED_CLAUDE_VERSION
        .get_or_init(|| Mutex::new(None))
        .lock() = None;
    *CACHED_CODEX_VERSION
        .get_or_init(|| Mutex::new(None))
        .lock() = None;
}

fn settings_lock() -> &'static Mutex<()> {
    SETTINGS_LOCK.get_or_init(|| Mutex::new(()))
}

fn settings_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("settings.json"))
}

/// ConPTY 预加载 crash-loop 标记的唯一路径来源:platform/windows.rs 的预加载
/// 与下方 save_use_sideloaded_conpty 的清除必须指向同一文件,不要各自拼路径。
pub(crate) fn conpty_preload_marker_path() -> Option<PathBuf> {
    crate::storage::lingmiao_dir().ok().map(|dir| dir.join(".conpty-preload-inflight"))
}

fn detect_path(binary: &str) -> String {
    crate::platform::detect_path(binary)
}

fn resolve_input_path(path: &str, binary: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return detect_path(binary);
    }

    let detected = detect_path(trimmed);
    if detected.is_empty() {
        trimmed.to_string()
    } else {
        detected
    }
}

#[cfg(not(windows))]
fn resolve_agent_launch_spec_from_path(agent: &str, path: &str) -> AgentLaunchSpec {
    AgentLaunchSpec {
        program: resolve_input_path(path, agent),
        extra_env: Vec::new(),
    }
}

#[cfg(windows)]
fn path_file_name_eq(path: &Path, expected: &str) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(expected))
}

#[cfg(windows)]
fn find_scoped_package_root(path: &Path, scope: &str, package: &str) -> Option<PathBuf> {
    let mut current = if path.is_dir() { Some(path) } else { path.parent() };
    while let Some(dir) = current {
        let parent = dir.parent()?;
        if path_file_name_eq(dir, package) && path_file_name_eq(parent, scope) {
            return Some(dir.to_path_buf());
        }
        current = dir.parent();
    }
    None
}

#[cfg(windows)]
fn npm_package_root_from_shim(path: &Path, scope: &str, package: &str) -> Option<PathBuf> {
    let shim_dir = path.parent()?;
    let candidate = shim_dir.join("node_modules").join(scope).join(package);
    candidate.is_dir().then_some(candidate)
}

#[cfg(windows)]
fn candidate_from_ancestors(path: &Path, scope: &str, package: &str, relative: &[&str]) -> Option<PathBuf> {
    let package_root = find_scoped_package_root(path, scope, package)
        .or_else(|| npm_package_root_from_shim(path, scope, package))?;
    let mut candidate = package_root;
    for segment in relative {
        candidate.push(segment);
    }
    candidate.is_file().then_some(candidate)
}

#[cfg(windows)]
fn codex_vendor_artifact_from_vendor_root(vendor_root: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    if !vendor_root.is_dir() {
        return None;
    }

    let mut arch_roots = fs::read_dir(vendor_root)
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.is_dir())
        .collect::<Vec<_>>();
    arch_roots.sort();

    for arch_root in arch_roots {
        let exe = arch_root.join("codex").join("codex.exe");
        if exe.is_file() {
            let path_dir = arch_root.join("path");
            return Some((exe, path_dir.is_dir().then_some(path_dir)));
        }
    }

    None
}

#[cfg(windows)]
fn resolve_codex_vendor_artifact(path: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    if path_file_name_eq(path, "codex.exe") && path.parent().is_some_and(|parent| path_file_name_eq(parent, "codex")) {
        let arch_root = path.parent()?.parent()?;
        let path_dir = arch_root.join("path");
        return Some((path.to_path_buf(), path_dir.is_dir().then_some(path_dir)));
    }

    if let Some(package_root) = find_scoped_package_root(path, "@openai", "codex")
        .or_else(|| npm_package_root_from_shim(path, "@openai", "codex"))
    {
        if let Some(found) = codex_vendor_artifact_from_vendor_root(&package_root.join("vendor")) {
            return Some(found);
        }

        let openai_dir = package_root.join("node_modules").join("@openai");
        if openai_dir.is_dir() {
            let mut package_dirs = fs::read_dir(&openai_dir)
                .ok()?
                .filter_map(|entry| entry.ok().map(|entry| entry.path()))
                .filter(|candidate| {
                    candidate.is_dir()
                        && candidate
                            .file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.starts_with("codex-win32-"))
                })
                .collect::<Vec<_>>();
            package_dirs.sort();

            for package_dir in package_dirs {
                if let Some(found) = codex_vendor_artifact_from_vendor_root(&package_dir.join("vendor")) {
                    return Some(found);
                }
            }
        }
    }

    None
}

#[cfg(windows)]
fn prepend_to_path(entries: &[PathBuf]) -> Option<String> {
    let prefixes = entries
        .iter()
        .filter(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    if prefixes.is_empty() {
        return None;
    }

    let existing = get_login_shell_path();
    let mut combined = prefixes.join(";");
    if !existing.is_empty() {
        combined.push(';');
        combined.push_str(existing);
    }
    Some(combined)
}

#[cfg(windows)]
fn resolve_agent_launch_spec_from_path(agent: &str, path: &str) -> AgentLaunchSpec {
    let resolved = resolve_input_path(path, agent);
    let resolved_path = Path::new(&resolved);

    match agent {
        "claude" => {
            let program = if let Some(exe) = candidate_from_ancestors(
                resolved_path,
                "@anthropic-ai",
                "claude-code",
                &["bin", "claude.exe"],
            ) {
                exe.to_string_lossy().into_owned()
            } else {
                resolved
            };
            AgentLaunchSpec {
                program,
                extra_env: Vec::new(),
            }
        }
        "codex" => {
            if let Some((program, path_dir)) = resolve_codex_vendor_artifact(resolved_path) {
                let mut extra_env = Vec::new();
                if let Some(path_value) = prepend_to_path(&path_dir.into_iter().collect::<Vec<_>>()) {
                    extra_env.push(("PATH".to_string(), path_value));
                }
                extra_env.push(("CODEX_MANAGED_BY_NPM".to_string(), "1".to_string()));
                AgentLaunchSpec {
                    program: program.to_string_lossy().into_owned(),
                    extra_env,
                }
            } else {
                AgentLaunchSpec {
                    program: resolved,
                    extra_env: Vec::new(),
                }
            }
        }
        _ => AgentLaunchSpec {
            program: resolved,
            extra_env: Vec::new(),
        },
    }
}

fn get_agent_launch_spec_from_settings(settings: &AppSettings, agent: &str) -> AgentLaunchSpec {
    let mut spec =
        resolve_agent_launch_spec_from_path(agent, &get_agent_configured_path(settings, agent));
    if agent == "happy" {
        // 始终注入 resolve 后的值（settings > env > nexus 默认），确保未配置的机器
        // 也能自动补到 nexus 默认地址，而非依赖进程已有的环境变量。
        spec.extra_env
            .push(("HAPPY_SERVER_URL".to_string(), crate::happy::resolve_server_url()));
        spec.extra_env
            .push(("HAPPY_WEBAPP_URL".to_string(), crate::happy::resolve_webapp_url()));
    }
    spec
}

fn normalize_optional_catalog_value(
    value: Option<String>,
    field: &str,
    max_bytes: usize,
) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    validate_catalog_value(trimmed, field, max_bytes)?;
    Ok(Some(trimmed.to_string()))
}

fn validate_catalog_value(value: &str, field: &str, max_bytes: usize) -> Result<(), String> {
    if value.len() > max_bytes {
        return Err(format!("{field} is too long (maximum {max_bytes} bytes)."));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{field} cannot contain control characters."));
    }
    Ok(())
}

fn normalize_model_options(models: Vec<AgentModelOption>) -> Result<Vec<AgentModelOption>, String> {
    if models.len() > MAX_MODEL_OPTIONS {
        return Err(format!(
            "Too many model options (maximum {MAX_MODEL_OPTIONS})."
        ));
    }

    let mut normalized = Vec::with_capacity(models.len());
    for option in models {
        let model = option.model.trim();
        if model.is_empty() {
            return Err("Model identifier cannot be empty.".to_string());
        }
        validate_catalog_value(model, "Model identifier", MAX_MODEL_ID_BYTES)?;
        if normalized
            .iter()
            .any(|existing: &AgentModelOption| existing.model == model)
        {
            return Err(format!("Duplicate model identifier: {model}"));
        }

        let label =
            normalize_optional_catalog_value(option.label, "Model label", MAX_MODEL_LABEL_BYTES)?;
        if option.reasoning_efforts.len() > MAX_REASONING_EFFORTS {
            return Err(format!(
                "Too many reasoning efforts for {model} (maximum {MAX_REASONING_EFFORTS})."
            ));
        }
        let mut reasoning_efforts = Vec::with_capacity(option.reasoning_efforts.len());
        for effort in option.reasoning_efforts {
            let effort = effort.trim();
            if effort.is_empty() {
                continue;
            }
            validate_catalog_value(
                effort,
                "Reasoning effort",
                MAX_REASONING_EFFORT_BYTES,
            )?;
            if !reasoning_efforts.iter().any(|existing| existing == effort) {
                reasoning_efforts.push(effort.to_string());
            }
        }
        let default_reasoning_effort = normalize_optional_catalog_value(
            option.default_reasoning_effort,
            "Default reasoning effort",
            MAX_REASONING_EFFORT_BYTES,
        )?;
        if let Some(default_effort) = default_reasoning_effort.as_ref() {
            if !reasoning_efforts.iter().any(|effort| effort == default_effort) {
                reasoning_efforts.push(default_effort.clone());
            }
        }

        normalized.push(AgentModelOption {
            model: model.to_string(),
            label,
            reasoning_efforts,
            default_reasoning_effort,
            supports_1m: option.supports_1m,
        });
    }
    Ok(normalized)
}

fn normalize_catalog(mut catalog: AgentModelCatalog) -> AgentModelCatalog {
    catalog.models = normalize_model_options(catalog.models).unwrap_or_default();
    catalog
}

fn normalize_settings(settings: AppSettings) -> AppSettings {
    AppSettings {
        claude_path: resolve_agent_launch_spec_from_path("claude", &settings.claude_path).program,
        codex_path: resolve_agent_launch_spec_from_path("codex", &settings.codex_path).program,
        send_shortcut: normalize_send_shortcut(settings.send_shortcut),
        terminal_shift_enter_newline: settings.terminal_shift_enter_newline,
        claude_long_context_1m: settings.claude_long_context_1m,
        claude_default_model: if settings.claude_default_model.is_empty() {
            default_claude_opus_model()
        } else {
            settings.claude_default_model
        },
        claude_sonnet_model: if settings.claude_sonnet_model.is_empty() {
            default_claude_sonnet_model()
        } else {
            settings.claude_sonnet_model
        },
        claude_sonnet_1m: settings.claude_sonnet_1m,
        claude_haiku_model: if settings.claude_haiku_model.is_empty() {
            default_claude_haiku_model()
        } else {
            settings.claude_haiku_model
        },
        claude_fable5_enabled: settings.claude_fable5_enabled,
        claude_fable5_mode: if settings.claude_fable5_mode == "replace" {
            "replace".to_string()
        } else {
            default_fable5_mode()
        },
        happy_server_url: settings.happy_server_url.trim().to_string(),
        happy_webapp_url: settings.happy_webapp_url.trim().to_string(),
        claude_force_default_tui: settings.claude_force_default_tui,
        terminal_scrollback: clamp_terminal_scrollback(settings.terminal_scrollback),
        open_file_panel_on_project_open: settings.open_file_panel_on_project_open,
        terminal_copy_on_select: settings.terminal_copy_on_select,
        use_sideloaded_conpty: settings.use_sideloaded_conpty,
        cloudcli_open_in_webview: settings.cloudcli_open_in_webview,
        claude_model_catalog: normalize_catalog(settings.claude_model_catalog),
        codex_model_catalog: normalize_catalog(settings.codex_model_catalog),
    }
}

fn load_settings_unlocked() -> AppSettings {
    let path = match settings_path() {
        Ok(p) => p,
        Err(_) => return AppSettings::default(),
    };

    if !path.exists() {
        let settings = normalize_settings(AppSettings {
            claude_path: detect_path("claude"),
            codex_path: detect_path("codex"),
            send_shortcut: default_send_shortcut(),
            terminal_shift_enter_newline: default_shift_enter_newline(),
            claude_long_context_1m: false,
            claude_default_model: default_claude_opus_model(),
            claude_sonnet_model: default_claude_sonnet_model(),
            claude_sonnet_1m: false,
            claude_haiku_model: default_claude_haiku_model(),
            claude_fable5_enabled: false,
            claude_fable5_mode: default_fable5_mode(),
            happy_server_url: String::new(),
            happy_webapp_url: String::new(),
            claude_force_default_tui: default_claude_force_default_tui(),
            terminal_scrollback: default_terminal_scrollback(),
            open_file_panel_on_project_open: default_true(),
            terminal_copy_on_select: false,
            use_sideloaded_conpty: default_use_sideloaded_conpty(),
            cloudcli_open_in_webview: default_true(),
            claude_model_catalog: AgentModelCatalog::default(),
            codex_model_catalog: AgentModelCatalog::default(),
        });
        if let Ok(dir) = crate::storage::lingmiao_dir() {
            let _ = fs::create_dir_all(&dir);
        }
        if let Ok(raw) = serde_json::to_string_pretty(&settings) {
            let _ = atomic_write(&path, &raw);
        }
        return settings;
    }

    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(_) => return AppSettings::default(),
    };
    let settings: AppSettings = serde_json::from_str(&raw).unwrap_or_default();
    let normalized = normalize_settings(settings.clone());
    if normalized != settings {
        if let Ok(raw) = serde_json::to_string_pretty(&normalized) {
            let _ = atomic_write(&path, &raw);
        }
    }
    normalized
}

pub fn load_settings_internal() -> AppSettings {
    let _guard = settings_lock().lock();
    load_settings_unlocked()
}

pub fn get_agent_launch_spec(agent: &str) -> AgentLaunchSpec {
    get_agent_launch_spec_from_settings(&load_settings_internal(), agent)
}

#[tauri::command]
pub async fn load_app_settings() -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(load_settings_internal)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_app_settings(settings: AppSettings) -> Result<(), String> {
    {
        let _guard = settings_lock().lock();
        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
    }
    clear_cached_versions();
    crate::hooks::regenerate_claude_settings()?;
    Ok(())
}

/// 调用灵妙网关 GET /v1/models，检查指定 model_id 是否在可用列表中。
/// 返回 Ok(true) = 找到，Ok(false) = 不在列表，Err = 请求失败。
#[tauri::command]
pub async fn check_model_available(model_id: String) -> Result<bool, String> {
    // 从 ~/.claude/settings.json env 读取 BASE_URL，缺省用灵妙默认网关
    let base_url = {
        let claude_settings_path = crate::platform::home_dir()
            .ok_or("找不到用户目录")?
            .join(".claude")
            .join("settings.json");
        if claude_settings_path.exists() {
            let raw = std::fs::read_to_string(&claude_settings_path)
                .map_err(|e| e.to_string())?;
            let val: serde_json::Value =
                serde_json::from_str(&raw).unwrap_or(serde_json::Value::Null);
            val.get("env")
                .and_then(|e| e.get("ANTHROPIC_BASE_URL"))
                .and_then(|v| v.as_str())
                .unwrap_or("https://api.nexus.lingmiaoai.com")
                .to_string()
        } else {
            "https://api.nexus.lingmiaoai.com".to_string()
        }
    };
    // API key 从灵妙凭证读取
    let creds = crate::common_config::load_lingmiao_credentials()
        .await
        .map_err(|e| e.to_string())?;
    if creds.api_key.is_empty() {
        return Err("API key 未配置".to_string());
    }

    let url = format!("{}/v1/models", base_url.trim_end_matches('/'));
    let resp = reqwest::Client::new()
        .get(&url)
        .header("x-api-key", &creds.api_key)
        .send()
        .await
        .map_err(|e| format!("请求 /v1/models 失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("网关返回 HTTP {}", resp.status()));
    }

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 /v1/models 响应失败: {e}"))?;

    let found = body
        .get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .any(|m| m.get("id").and_then(|id| id.as_str()) == Some(model_id.as_str()))
        })
        .unwrap_or(false);

    Ok(found)
}

#[tauri::command]
pub async fn save_agent_paths(claude_path: String, codex_path: String) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let normalized = {
            let _guard = settings_lock().lock();
            let mut settings = load_settings_unlocked();
            settings.claude_path = claude_path;
            settings.codex_path = codex_path;

            let dir = crate::storage::lingmiao_dir()?;
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let path = settings_path()?;
            let normalized = normalize_settings(settings);
            let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
            atomic_write(&path, &raw)?;
            normalized
        };
        clear_cached_versions();
        // 路径变化会改写 claude_version_gte 的判定结果(tui 字段是否写入),需要重新生成
        // 灵妙自有 settings 文件,否则下次启动任务会拿到与新路径版本不匹配的旧文件。
        crate::hooks::regenerate_claude_settings()?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn catalog_mut<'a>(
    settings: &'a mut AppSettings,
    agent: &str,
) -> Result<&'a mut AgentModelCatalog, String> {
    match agent {
        "claude" => Ok(&mut settings.claude_model_catalog),
        "codex" => Ok(&mut settings.codex_model_catalog),
        _ => Err("Unsupported agent. Expected \"claude\" or \"codex\".".to_string()),
    }
}

fn save_settings_unlocked(settings: AppSettings) -> Result<AppSettings, String> {
    let dir = lingmiao_dir()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = settings_path()?;
    let normalized = normalize_settings(settings);
    let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    atomic_write(&path, &raw)?;
    Ok(normalized)
}

#[tauri::command]
pub async fn save_agent_model_catalog(
    agent: String,
    models: Vec<AgentModelOption>,
) -> Result<AppSettings, String> {
    let models = normalize_model_options(models)?;
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        catalog_mut(&mut settings, &agent)?.models = models;
        save_settings_unlocked(settings)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn parse_codex_model_option(value: &Value) -> Option<AgentModelOption> {
    let model = value
        .get("model")
        .or_else(|| value.get("id"))
        .and_then(Value::as_str)?
        .trim();
    if model.is_empty() {
        return None;
    }

    let label = value
        .get("displayName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|label| !label.is_empty() && *label != model)
        .map(str::to_string);
    let reasoning_efforts = value
        .get("supportedReasoningEfforts")
        .and_then(Value::as_array)
        .map(|efforts| {
            efforts
                .iter()
                .filter_map(|effort| {
                    effort
                        .as_str()
                        .or_else(|| effort.get("reasoningEffort").and_then(Value::as_str))
                })
                .map(str::trim)
                .filter(|effort| !effort.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let default_reasoning_effort = value
        .get("defaultReasoningEffort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|effort| !effort.is_empty())
        .map(str::to_string);

    Some(AgentModelOption {
        model: model.to_string(),
        label,
        reasoning_efforts,
        default_reasoning_effort,
        supports_1m: false,
    })
}

fn discover_codex_model_options(
    codex_rpc: Arc<Mutex<Option<crate::usage::CodexRpcClient>>>,
) -> Result<Vec<AgentModelOption>, String> {
    let mut models = Vec::new();
    let mut cursor: Option<String> = None;

    for _ in 0..10 {
        let params = match cursor.as_ref() {
            Some(cursor) => json!({ "limit": 100, "cursor": cursor }),
            None => json!({ "limit": 100 }),
        };
        let result = crate::usage::call_codex_rpc_with_client(
            Arc::clone(&codex_rpc),
            "model/list",
            params,
            Duration::from_secs(10),
        )?;
        let page = result
            .get("data")
            .and_then(Value::as_array)
            .ok_or_else(|| "Codex model/list response did not include a data array.".to_string())?;
        models.extend(page.iter().filter_map(parse_codex_model_option));

        cursor = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|cursor| !cursor.is_empty())
            .map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }

    normalize_model_options(models)
}

#[tauri::command]
pub async fn initialize_agent_model_catalog(
    agent: String,
    task_manager: State<'_, TaskManager>,
) -> Result<AppSettings, String> {
    if agent != "codex" {
        return Err(
            "Automatic model discovery is not available for this agent; add models manually."
                .to_string(),
        );
    }
    let settings = load_settings_internal();
    if settings.codex_model_catalog.initialized {
        return Ok(settings);
    }

    // 初始化应严格使用刚保存的 Codex 路径；丢弃可能由用量面板基于旧路径启动的实例。
    // 先从锁内 take，再在锁外 drop（Drop 会 kill + wait，不能持锁做进程 I/O）。
    let stale_rpc = task_manager.codex_rpc.lock().take();
    drop(stale_rpc);
    let codex_rpc = Arc::clone(&task_manager.codex_rpc);
    let discovered =
        tokio::task::spawn_blocking(move || discover_codex_model_options(codex_rpc))
            .await
            .map_err(|e| e.to_string())??;
    if discovered.is_empty() {
        return Err("Codex returned no models; the catalog was left unchanged.".to_string());
    }
    let source_version =
        tokio::task::spawn_blocking(detect_codex_version).await.unwrap_or_default();

    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        let catalog = catalog_mut(&mut settings, "codex")?;
        if catalog.initialized {
            return Ok(settings);
        }

        let mut merged = catalog.models.clone();
        for option in discovered {
            if !merged.iter().any(|existing| existing.model == option.model) {
                merged.push(option);
            }
        }
        catalog.models = normalize_model_options(merged)?;
        catalog.initialized = true;
        catalog.initialized_at = Some(chrono::Utc::now().timestamp_millis());
        catalog.source_version = source_version;
        save_settings_unlocked(settings)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_send_shortcut(send_shortcut: String) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.send_shortcut = normalize_send_shortcut(send_shortcut);

        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_shift_enter_newline(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.terminal_shift_enter_newline = enabled;

        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_terminal_scrollback(scrollback: u32) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.terminal_scrollback = clamp_terminal_scrollback(scrollback);

        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_open_file_panel_on_project_open(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.open_file_panel_on_project_open = enabled;

        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Spec A §7.1 的退路开关。偏好存这里而不是 `~/.lingmiao/cloudcli.json`：
/// 那个文件装的是凭据（0600，含明文密码），改一个 UI 开关不该重写含密码的文件。
#[tauri::command]
pub async fn save_cloudcli_open_in_webview(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.cloudcli_open_in_webview = enabled;

        let dir = lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_terminal_copy_on_select(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.terminal_copy_on_select = enabled;

        let dir = lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_claude_force_default_tui(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let normalized = {
            let _guard = settings_lock().lock();
            let mut settings = load_settings_unlocked();
            settings.claude_force_default_tui = enabled;

            let dir = crate::storage::lingmiao_dir()?;
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let path = settings_path()?;
            let normalized = normalize_settings(settings);
            let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
            atomic_write(&path, &raw)?;
            normalized
        };
        crate::hooks::regenerate_claude_settings()?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 侧载 ConPTY 开关(仅 Windows 有实际效果)。切换后需重启应用才会生效:
/// portable-pty 的 CONPTY 是 lazy_static,进程内首次创建 PTY 后无法再切换实现。
#[tauri::command]
pub async fn save_use_sideloaded_conpty(enabled: bool) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        // 切换视为显式重试:清除 crash-loop 标记(见 platform/windows.rs),
        // 让下次启动重新尝试预加载。非 Windows 上文件不存在,删除是无操作。
        if let Some(marker) = conpty_preload_marker_path() {
            let _ = fs::remove_file(marker);
        }
        let _guard = settings_lock().lock();
        let mut settings = load_settings_unlocked();
        settings.use_sideloaded_conpty = enabled;

        let dir = crate::storage::lingmiao_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = settings_path()?;
        let normalized = normalize_settings(settings);
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        atomic_write(&path, &raw)?;
        Ok::<AppSettings, String>(normalized)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 读取侧载 ConPTY 开关(仅 Windows 预加载后台线程使用,见 platform/windows.rs)。
#[cfg(windows)]
pub(crate) fn use_sideloaded_conpty_enabled() -> bool {
    load_settings_internal().use_sideloaded_conpty
}

#[tauri::command]
pub async fn detect_agent_paths() -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(|| {
        let mut settings = load_settings_internal();
        settings.claude_path = detect_path("claude");
        settings.codex_path = detect_path("codex");
        Ok(normalize_settings(settings))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn detect_version(launch: &AgentLaunchSpec) -> Option<String> {
    let mut cmd = Command::new(&launch.program);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg("--version")
        .env("PATH", get_login_shell_path())
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    for (key, value) in &launch.extra_env {
        cmd.env(key, value);
    }
    let output = cmd.output().ok()?;

    if !output.status.success() {
        return None;
    }

    let text = String::from_utf8_lossy(&output.stdout);
    text.split_whitespace()
        .find(|s| s.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .map(|s| s.to_string())
}

fn detect_versions_for_settings(settings: &AppSettings) -> AgentVersions {
    AgentVersions {
        claude_version: detect_version(&get_agent_launch_spec_from_settings(settings, "claude"))
            .unwrap_or_default(),
        codex_version: detect_version(&get_agent_launch_spec_from_settings(settings, "codex"))
            .unwrap_or_default(),
    }
}

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let parts: Vec<&str> = v.split('.').collect();
    (
        parts.first().and_then(|s| s.parse().ok()).unwrap_or(0),
        parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(0),
        parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(0),
    )
}

/// agent 名 → npm 包名映射。用于查最新版与拼升级命令。
///
/// **cloudcli 不在这里**：它的发布源是灵妙自己的 OSS，不是 npm registry
/// （见 `latest_version_source`）。留在这里会让它继续查到上游官版的版本号，
/// 而那个号永远是三段、永远比本机四段"旧"，于是更新提示永不出现。
fn agent_npm_package(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "happy" => Some("happy-coder"),
        _ => None,
    }
}

/// 查 latest 的来源。两种形状不能混：npm registry 的 `<pkg>/latest` 响应里
/// 版本在顶层 `version`，而灵妙 OSS 的 `versions.json` 在顶层 `latest`。
enum LatestSource {
    /// npm registry（走 npmmirror 镜像）
    Npm(&'static str),
    /// 灵妙私有发布清单（OSS）
    Manifest(&'static str),
}

fn latest_version_source(agent: &str) -> Option<LatestSource> {
    // CloudCLI 不是 agent，但 CloudCliPanel 复用这条通路查 latest——
    // 这样直接继承 LATEST_VERSION_CACHE 的 15 分钟缓存与 8s 超时。
    if agent == "cloudcli" {
        return Some(LatestSource::Manifest(crate::cloudcli::CLOUDCLI_VERSIONS_JSON));
    }
    agent_npm_package(agent).map(LatestSource::Npm)
}

/// 从 npm registry `<pkg>/latest` 响应 JSON 解析 version 字段。
fn parse_npm_latest_version(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value.get("version")?.as_str().map(|s| s.to_string())
}

/// 从灵妙 OSS `versions.json` 解析 `latest` 字段。
///
/// 字段名是 `latest` 而非 `version`（产地：claudecodeui 的 release 流程写出
/// 的 `.release-artifacts/versions.json`）。读错字段会得到 `None`，而调用方
/// 把 `None` 当成"离线"，于是更新提示静默消失而不报错。
fn parse_manifest_latest_version(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value.get("latest")?.as_str().map(|s| s.to_string())
}

static LATEST_VERSION_CACHE: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
const LATEST_VERSION_TTL: Duration = Duration::from_secs(15 * 60);

/// 查某个工具的最新版本（15min 内存缓存，8s 超时）。
///
/// 来源分两种（`latest_version_source`）：agent 走 npm registry 镜像，
/// cloudcli 走灵妙自己的 OSS 发布清单——后者是因为 npm 上同名的那个包是
/// 上游官版，拿它的版本号跟本机私有版比毫无意义。
#[tauri::command]
pub async fn fetch_latest_agent_version(agent: String) -> Result<String, String> {
    let source = latest_version_source(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;

    {
        let cache = LATEST_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let guard = cache.lock();
        if let Some((v, at)) = guard.get(&agent) {
            if at.elapsed() < LATEST_VERSION_TTL {
                return Ok(v.clone());
            }
        }
    }

    let url = match source {
        LatestSource::Npm(pkg) => format!("https://registry.npmmirror.com/{pkg}/latest"),
        LatestSource::Manifest(u) => u.to_string(),
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let body = client
        .get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let version = match source {
        LatestSource::Npm(_) => parse_npm_latest_version(&body),
        LatestSource::Manifest(_) => parse_manifest_latest_version(&body),
    }
    .ok_or_else(|| "failed to parse latest version".to_string())?;

    let cache = LATEST_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    cache.lock().insert(agent, (version.clone(), Instant::now()));
    Ok(version)
}

/// 依据 claude 可执行真实路径判定安装方式："native" | "npm"。
fn classify_claude_install(resolved_path: &str) -> &'static str {
    let p = resolved_path.replace('\\', "/");
    // node_modules 出现 → npm（优先级最高，避免 ~/.local 误判）
    if p.contains("/node_modules/") {
        return "npm";
    }
    if p.contains("/.claude/local/") || p.contains("/.local/bin/") {
        return "native";
    }
    // 兜底 npm：重装命令幂等、安全
    "npm"
}

/// 解析可执行文件真实路径（跟随 symlink）。绝对路径直接 canonicalize；
/// 否则用登录 shell PATH 里的 `command -v` 定位后再 canonicalize。
fn which_resolve(program: &str) -> Option<String> {
    let candidate = std::path::Path::new(program);
    if candidate.is_absolute() {
        return std::fs::canonicalize(candidate)
            .ok()
            .map(|p| p.to_string_lossy().to_string());
    }
    let mut cmd = Command::new("sh");
    let out = cmd
        .arg("-c")
        .arg(format!("command -v {program}"))
        .env("PATH", get_login_shell_path())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if path.is_empty() {
        return None;
    }
    std::fs::canonicalize(&path)
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .or(Some(path))
}

/// 判定 claude 是 native 还是 npm 安装，供前端选择升级命令。
#[tauri::command]
pub async fn detect_claude_install_method(settings: AppSettings) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let configured = get_agent_configured_path(&settings, "claude");
        let resolved = which_resolve(&configured).unwrap_or(configured);
        classify_claude_install(&resolved).to_string()
    })
    .await
    .map_err(|e| e.to_string())
}

pub fn detect_claude_version() -> Option<String> {
    let cache = CACHED_CLAUDE_VERSION.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock();
    if let Some(version) = guard.clone() {
        return version;
    }

    let detected = detect_version(&get_agent_launch_spec("claude"));
    *guard = Some(detected.clone());
    detected
}

pub fn detect_codex_version() -> Option<String> {
    let cache = CACHED_CODEX_VERSION.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock();
    if let Some(version) = guard.clone() {
        return version;
    }

    let detected = detect_version(&get_agent_launch_spec("codex"));
    *guard = Some(detected.clone());
    detected
}

pub fn codex_available() -> bool {
    detect_codex_version().is_some()
}

/// 版本号统一走全局带缓存的探测；探测失败视为不满足。
pub fn claude_version_gte(min_version: &str) -> bool {
    match detect_claude_version() {
        Some(v) => parse_semver(&v) >= parse_semver(min_version),
        None => false,
    }
}

/// 版本号统一走全局带缓存的探测；探测失败视为不满足。
pub fn codex_version_gte(min_version: &str) -> bool {
    match detect_codex_version() {
        Some(v) => parse_semver(&v) >= parse_semver(min_version),
        None => false,
    }
}

#[tauri::command]
pub async fn detect_agent_versions_for_settings(settings: AppSettings) -> Result<AgentVersions, String> {
    tokio::task::spawn_blocking(move || detect_versions_for_settings(&settings))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct AgentVersions {
    pub claude_version: String,
    pub codex_version: String,
}

static SYSTEM_FONTS: OnceLock<Vec<String>> = OnceLock::new();

#[tauri::command]
pub async fn get_system_fonts() -> Vec<String> {
    tokio::task::spawn_blocking(|| {
        SYSTEM_FONTS
            .get_or_init(|| {
                let source = font_kit::source::SystemSource::new();
                match source.all_families() {
                    Ok(mut families) => {
                        families.sort();
                        families
                    }
                    Err(_) => Vec::new(),
                }
            })
            .clone()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_in_webview_defaults_to_true_for_settings_written_before_this_field() {
        // 存量用户的 settings.json 里没有这个字段。缺字段默认 false 的话，
        // 升级后入口会静默从 webview 变成外部浏览器——自动登录消失，
        // 而用户什么都没改过。
        let s: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(s.cloudcli_open_in_webview);
        assert!(AppSettings::default().cloudcli_open_in_webview);
    }

    #[test]
    fn an_explicit_false_survives_a_round_trip() {
        // 这个 false 是 §7.1 的退路。序列化丢掉它 = 用户关掉 webview 后重启又开回来。
        let mut s = AppSettings::default();
        s.cloudcli_open_in_webview = false;
        let back: AppSettings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert!(!back.cloudcli_open_in_webview);
    }

    #[test]
    fn test_agent_npm_package_maps_known_agents() {
        assert_eq!(agent_npm_package("claude"), Some("@anthropic-ai/claude-code"));
        assert_eq!(agent_npm_package("codex"), Some("@openai/codex"));
        assert_eq!(agent_npm_package("happy"), Some("happy-coder"));
        assert_eq!(agent_npm_package("unknown"), None);
    }

    /// CloudCLI **不能**出现在 npm 映射里：npm 上同名的那个包是上游官版，
    /// 它的版本号永远是三段、永远比本机私有版的四段「旧」，于是更新提示
    /// 永不出现。它的 latest 必须来自灵妙自己的 OSS 发布清单。
    #[test]
    fn cloudcli_latest_comes_from_the_private_manifest_not_npm() {
        assert_eq!(
            agent_npm_package("cloudcli"),
            None,
            "cloudcli 不该走 npm registry"
        );
        match latest_version_source("cloudcli") {
            Some(LatestSource::Manifest(url)) => {
                assert!(
                    url.contains("oss-cn-beijing.aliyuncs.com") && url.ends_with("versions.json"),
                    "应指向灵妙私有发布清单，实际 {url}"
                );
            }
            _ => panic!("cloudcli 的 latest 来源必须是私有清单"),
        }
        // agent 仍走 npm registry
        assert!(matches!(
            latest_version_source("codex"),
            Some(LatestSource::Npm("@openai/codex"))
        ));
        assert!(latest_version_source("unknown").is_none());
    }

    /// 两种响应形状的字段名不同：npm 是顶层 `version`，灵妙清单是顶层
    /// `latest`。读错字段得到 `None`，而调用方把 `None` 当成「离线」——
    /// 于是更新提示静默消失而不报错。
    #[test]
    fn the_manifest_latest_field_is_not_the_npm_version_field() {
        let manifest = r#"{"name":"@cloudcli-ai/cloudcli","latest":"1.37.5.4","versions":[]}"#;
        assert_eq!(
            parse_manifest_latest_version(manifest).as_deref(),
            Some("1.37.5.4")
        );
        // 用 npm 的读法去读清单 → None（字段名不同）
        assert_eq!(parse_npm_latest_version(manifest), None);
        // 反向同理
        let npm = r#"{"name":"@openai/codex","version":"0.144.4"}"#;
        assert_eq!(parse_manifest_latest_version(npm), None);
    }

    #[test]
    fn test_parse_npm_latest_version_extracts_version() {
        let json = r#"{"name":"@openai/codex","version":"0.144.4","dist":{}}"#;
        assert_eq!(parse_npm_latest_version(json).as_deref(), Some("0.144.4"));
    }

    #[test]
    fn test_parse_npm_latest_version_rejects_missing_field() {
        assert_eq!(parse_npm_latest_version(r#"{"name":"x"}"#), None);
        assert_eq!(parse_npm_latest_version("not json"), None);
    }

    #[test]
    fn test_classify_claude_install_native_paths() {
        assert_eq!(classify_claude_install("/Users/u/.claude/local/claude"), "native");
        assert_eq!(classify_claude_install("/Users/u/.local/bin/claude"), "native");
    }

    #[test]
    fn test_classify_claude_install_npm_paths() {
        assert_eq!(classify_claude_install("/usr/local/lib/node_modules/.bin/claude"), "npm");
        assert_eq!(
            classify_claude_install("/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
            "npm"
        );
    }

    #[test]
    fn test_classify_claude_install_defaults_npm() {
        assert_eq!(classify_claude_install("/some/unknown/path/claude"), "npm");
    }

    #[test]
    fn normalize_keeps_happy_urls_trimmed() {
        let s = AppSettings {
            happy_server_url: "  https://my.server  ".to_string(),
            happy_webapp_url: "  ".to_string(),
            ..AppSettings::default()
        };
        let n = normalize_settings(s);
        assert_eq!(n.happy_server_url, "https://my.server");
        assert_eq!(n.happy_webapp_url, ""); // 纯空白 → 空串
    }

    #[test]
    fn happy_launch_spec_always_injects_resolved_urls() {
        // 即使 settings 里 webapp_url 为空，也应始终注入 resolve 后的值（nexus 默认）。
        let s = AppSettings {
            happy_server_url: "".to_string(),
            happy_webapp_url: "".to_string(),
            ..AppSettings::default()
        };
        let spec = get_agent_launch_spec_from_settings(&s, "happy");
        // 两个 key 都必须存在，且值非空（resolve 后至少返回 nexus 默认地址）
        let server = spec
            .extra_env
            .iter()
            .find(|(k, _)| k == "HAPPY_SERVER_URL")
            .map(|(_, v)| v.as_str());
        let webapp = spec
            .extra_env
            .iter()
            .find(|(k, _)| k == "HAPPY_WEBAPP_URL")
            .map(|(_, v)| v.as_str());
        assert!(server.is_some(), "HAPPY_SERVER_URL must always be injected");
        assert!(!server.unwrap().is_empty(), "HAPPY_SERVER_URL must not be empty");
        assert!(webapp.is_some(), "HAPPY_WEBAPP_URL must always be injected");
        assert!(!webapp.unwrap().is_empty(), "HAPPY_WEBAPP_URL must not be empty");
    }
}

#[cfg(test)]
mod model_catalog_tests {
    use super::*;

    #[test]
    fn parses_codex_model_list_metadata() {
        let value = json!({
            "model": "gpt-example",
            "displayName": "GPT Example",
            "supportedReasoningEfforts": [
                { "reasoningEffort": "low", "description": "Fast" },
                { "reasoningEffort": "high", "description": "Deep" }
            ],
            "defaultReasoningEffort": "high"
        });

        let parsed = parse_codex_model_option(&value).expect("model should parse");
        assert_eq!(parsed.model, "gpt-example");
        assert_eq!(parsed.label.as_deref(), Some("GPT Example"));
        assert_eq!(parsed.reasoning_efforts, vec!["low", "high"]);
        assert_eq!(parsed.default_reasoning_effort.as_deref(), Some("high"));
    }

    #[test]
    fn accepts_provider_specific_model_identifiers() {
        let normalized = normalize_model_options(vec![AgentModelOption {
            model: "arn:aws:bedrock:region:account:inference-profile/custom/model".to_string(),
            label: Some("  Production  ".to_string()),
            reasoning_efforts: vec!["low".to_string(), "high".to_string()],
            default_reasoning_effort: None,
            supports_1m: false,
        }])
        .expect("provider model should be accepted");

        assert_eq!(
            normalized[0].model,
            "arn:aws:bedrock:region:account:inference-profile/custom/model"
        );
        assert_eq!(normalized[0].label.as_deref(), Some("Production"));
    }

    #[test]
    fn rejects_duplicate_models_and_control_characters() {
        let duplicate = AgentModelOption {
            model: "same".to_string(),
            label: None,
            reasoning_efforts: vec![],
            default_reasoning_effort: None,
            supports_1m: false,
        };
        assert!(normalize_model_options(vec![duplicate.clone(), duplicate]).is_err());
        assert!(normalize_model_options(vec![AgentModelOption {
            model: "bad\nmodel".to_string(),
            label: None,
            reasoning_efforts: vec![],
            default_reasoning_effort: None,
            supports_1m: false,
        }])
        .is_err());
    }

    #[test]
    fn preserves_the_1m_capability_flag_through_normalization() {
        // supports_1m 决定任务选择器是否渲染 1M 开关，normalize 不能把它吃掉
        let normalized = normalize_model_options(vec![
            AgentModelOption {
                model: "opus".to_string(),
                label: Some("Opus".to_string()),
                reasoning_efforts: vec!["max".to_string()],
                default_reasoning_effort: None,
                supports_1m: true,
            },
            AgentModelOption {
                model: "haiku".to_string(),
                label: None,
                reasoning_efforts: vec![],
                default_reasoning_effort: None,
                supports_1m: false,
            },
        ])
        .expect("models should normalize");

        assert!(normalized[0].supports_1m);
        assert!(!normalized[1].supports_1m);
    }
}
