use std::fs;
use std::path::Path;

use crate::storage::atomic_write;

const DEFAULT_COMMIT_MESSAGE_TIMEOUT_SECS: u64 = 15;

const DEFAULT_CONFIG: &str = r#"# Lingmiao project configuration

[agent]
# Default agent to use for new tasks: "claude" or "codex"
default = "claude"
# Default permission mode for new tasks: "ask", "auto_edit", or "full_access"
default_permission_mode = "full_access"
# Text automatically prepended (followed by a newline) to every task prompt
prompt_prefix = ""

[git]
# Prompt used when generating commit messages via the AI agent
commit_prompt = "You are a git commit message generator. Based on the provided git diff, write a concise and descriptive commit message. Follow these rules:\n1. Use the imperative mood (e.g., \"Add feature\" not \"Added feature\")\n2. First line: type(scope): short summary (50 chars or less)\n   Types: feat, fix, docs, style, refactor, test, chore\n3. If needed, add a blank line then a brief body explaining what and why\n4. Output ONLY the commit message text, no explanations or markdown formatting"
# Timeout in seconds when generating commit messages via the AI agent
commit_message_timeout_secs = 15

# Run scripts — add entries to configure one-click launch from the Scripts panel.
# mac_command runs on macOS/Linux; win_command runs on Windows.
# Example:
# [[scripts]]
# name = "前端开发"
# mac_command = "pnpm dev"
# win_command = "pnpm dev"
"#;

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct AgentConfig {
    pub default: String,
    #[serde(default = "default_permission_mode")]
    pub default_permission_mode: String,
    #[serde(default)]
    pub prompt_prefix: String,
}

fn default_permission_mode() -> String {
    "full_access".to_string()
}

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct GitConfig {
    pub commit_prompt: String,
    #[serde(default = "default_commit_message_timeout_secs")]
    pub commit_message_timeout_secs: u64,
}

fn default_commit_message_timeout_secs() -> u64 {
    DEFAULT_COMMIT_MESSAGE_TIMEOUT_SECS
}

/// 单条运行脚本配置，mac_command 用于 macOS/Linux，win_command 用于 Windows。
#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, Default)]
pub struct ScriptConfig {
    pub name: String,
    #[serde(default)]
    pub mac_command: String,
    #[serde(default)]
    pub win_command: String,
}

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct ProjectConfig {
    pub agent: AgentConfig,
    pub git: GitConfig,
    #[serde(default)]
    pub scripts: Vec<ScriptConfig>,
}

impl Default for ProjectConfig {
    fn default() -> Self {
        ProjectConfig {
            agent: AgentConfig {
                default: "claude".to_string(),
                default_permission_mode: "full_access".to_string(),
                prompt_prefix: String::new(),
            },
            git: GitConfig {
                commit_prompt: "You are a git commit message generator. Based on the provided git diff, write a concise and descriptive commit message. Follow these rules:\n1. Use the imperative mood (e.g., \"Add feature\" not \"Added feature\")\n2. First line: type(scope): short summary (50 chars or less)\n   Types: feat, fix, docs, style, refactor, test, chore\n3. If needed, add a blank line then a brief body explaining what and why\n4. Output ONLY the commit message text, no explanations or markdown formatting".to_string(),
                commit_message_timeout_secs: default_commit_message_timeout_secs(),
            },
            scripts: Vec::new(),
        }
    }
}

/// 打开项目时把 `<project>/.nezha` 就地迁移到 `<project>/.lingmiao`（单向、幂等）。
/// 目标已存在时逐条合并（已有的不覆盖，缺失的补入），避免老配置被孤立。
/// 失败不阻断流程，仅记录日志。
fn migrate_legacy_project_dir(project_path: &str) {
    let new_dir = Path::new(project_path).join(".lingmiao");
    let legacy = Path::new(project_path).join(".nezha");
    if !legacy.exists() {
        return;
    }
    if !new_dir.exists() {
        if let Err(e) = fs::rename(&legacy, &new_dir) {
            eprintln!("[migrate] 项目目录迁移失败 {legacy:?}: {e}");
        }
        return;
    }
    if let Err(e) = crate::storage::merge_dir_into(&legacy, &new_dir) {
        eprintln!("[migrate] 项目目录合并失败 {legacy:?}: {e}");
        return;
    }
    let _ = fs::remove_dir(&legacy); // 已空则清理，非空保留供核对
}

/// 解析一份已读到内存的 config.toml。
///
/// 这里**不能**退化成 `unwrap_or_default()`：解析失败时静默返回默认值，会让设置面板
/// 用默认值填满表单，用户以为自己的配置没保存上、重填一遍点保存，
/// `write_project_config` 就把磁盘上那份原文件连带没显示出来的字段一起冲掉。
/// 报错换来的是设置面板打不开，但用户本来就得去编辑器改 TOML，
/// 而 toml 的错误自带行列号，比一片默认值有用。
fn parse_project_config(raw: &str, config_path: &Path) -> Result<ProjectConfig, String> {
    toml::from_str(raw).map_err(|e| format!("{} 解析失败：{e}", config_path.display()))
}

/// Creates `.lingmiao/config.toml` in the project directory if it doesn't already exist.
/// Also ensures `.lingmiao/attachments/` exists.
/// Returns the parsed config.
#[tauri::command]
pub fn init_project_config(project_path: String) -> Result<ProjectConfig, String> {
    migrate_legacy_project_dir(&project_path);
    let lingmiao_dir = Path::new(&project_path).join(".lingmiao");
    let config_path = lingmiao_dir.join("config.toml");
    let attachments_dir = lingmiao_dir.join("attachments");

    fs::create_dir_all(&attachments_dir).map_err(|e| e.to_string())?;

    if !config_path.exists() {
        fs::write(&config_path, DEFAULT_CONFIG).map_err(|e| e.to_string())?;
    }

    let raw = fs::read_to_string(&config_path).map_err(|e| e.to_string())?;
    parse_project_config(&raw, &config_path)
}

/// Reads `.lingmiao/config.toml` from the project directory.
/// Returns the default config if the file doesn't exist yet.
#[tauri::command]
pub fn read_project_config(project_path: String) -> Result<ProjectConfig, String> {
    let config_path = Path::new(&project_path).join(".lingmiao").join("config.toml");
    if !config_path.exists() {
        return Ok(ProjectConfig::default());
    }
    let raw = fs::read_to_string(&config_path).map_err(|e| e.to_string())?;
    parse_project_config(&raw, &config_path)
}

/// Writes updated config to `.lingmiao/config.toml`, creating the directory if needed.
#[tauri::command]
pub fn write_project_config(project_path: String, config: ProjectConfig) -> Result<(), String> {
    let lingmiao_dir = Path::new(&project_path).join(".lingmiao");
    fs::create_dir_all(&lingmiao_dir).map_err(|e| e.to_string())?;
    let config_path = lingmiao_dir.join("config.toml");
    let raw = toml::to_string_pretty(&config).map_err(|e| e.to_string())?;
    atomic_write(&config_path, &raw)
}

fn home_dir() -> Result<std::path::PathBuf, String> {
    crate::platform::home_dir()
        .ok_or_else(|| "Cannot find home directory".to_string())
}

fn agent_config_path(agent: &str) -> Result<std::path::PathBuf, String> {
    let home = home_dir()?;
    match agent {
        "claude" => Ok(home.join(".claude").join("settings.json")),
        "codex" => Ok(home.join(".codex").join("config.toml")),
        _ => Err(format!("Unknown agent: {}", agent)),
    }
}

#[tauri::command]
pub fn get_agent_config_file_path(agent: String) -> Result<String, String> {
    Ok(agent_config_path(&agent)?.to_string_lossy().into_owned())
}

/// Reads the local settings file for the given agent ("claude" or "codex").
/// Returns None if the file doesn't exist.
#[tauri::command]
pub fn read_agent_config_file(agent: String) -> Result<Option<String>, String> {
    let path = agent_config_path(&agent)?;
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// Writes raw content back to the agent's local settings file.
#[tauri::command]
pub fn write_agent_config_file(agent: String, content: String) -> Result<(), String> {
    let path = agent_config_path(&agent)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    atomic_write(&path, &content)
}

/// 按脚本名查找并返回当前平台对应的命令字符串。
/// macOS/Linux 返回 mac_command，Windows 返回 win_command。
/// 找不到脚本名或命令为空时返回 Err。
#[tauri::command]
pub fn get_script_command(project_path: String, script_name: String) -> Result<String, String> {
    let config = read_project_config(project_path)?;
    let script = config
        .scripts
        .iter()
        .find(|s| s.name == script_name)
        .ok_or_else(|| format!("未找到脚本: {script_name}"))?;

    let cmd = if std::env::consts::OS == "windows" {
        &script.win_command
    } else {
        &script.mac_command
    };

    if cmd.trim().is_empty() {
        return Err(format!(
            "脚本 \"{}\" 在当前平台（{}）没有配置命令",
            script_name, std::env::consts::OS
        ));
    }
    Ok(cmd.clone())
}

#[cfg(test)]
mod project_config_parse_tests {
    use super::*;
    use std::fs;

    /// 建一个带 .lingmiao/config.toml 的临时项目目录，内容为 raw。
    fn project_with_config(tag: &str, raw: &str) -> std::path::PathBuf {
        let proj = std::env::temp_dir().join(format!(
            "lingmiao_cfg_{}_{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&proj);
        let dir = proj.join(".lingmiao");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.toml"), raw).unwrap();
        proj
    }

    #[test]
    fn reads_complete_config() {
        let proj = project_with_config(
            "complete",
            "[agent]\ndefault = \"codex\"\ndefault_permission_mode = \"ask\"\nprompt_prefix = \"请用中文回答\"\n\n[git]\ncommit_prompt = \"p\"\ncommit_message_timeout_secs = 42\n",
        );

        let cfg = read_project_config(proj.to_str().unwrap().to_string()).unwrap();

        assert_eq!(cfg.agent.default, "codex");
        assert_eq!(cfg.agent.default_permission_mode, "ask");
        assert_eq!(cfg.agent.prompt_prefix, "请用中文回答");
        assert_eq!(cfg.git.commit_prompt, "p");
        assert_eq!(cfg.git.commit_message_timeout_secs, 42);
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn syntax_error_surfaces_instead_of_defaults() {
        // 少一个收尾引号：典型手改打错
        let proj = project_with_config("syntax", "[agent]\nprompt_prefix = \"oops\n");

        let err = read_project_config(proj.to_str().unwrap().to_string())
            .expect_err("语法错误必须冒出来，不能静默回落默认值");

        assert!(
            err.contains("config.toml"),
            "错误消息要带文件路径，用户才知道去哪改：{err}"
        );
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn missing_required_field_surfaces_instead_of_defaults() {
        // 只写 prompt_prefix：缺 agent.default 与整个 [git] 段
        let proj = project_with_config("missing", "[agent]\nprompt_prefix = \"请用中文回答\"\n");

        let err = read_project_config(proj.to_str().unwrap().to_string()).expect_err(
            "缺必填字段必须报错；静默返回默认值会让设置面板把用户原文件覆盖掉",
        );

        assert!(
            err.contains("config.toml"),
            "错误消息要带文件路径：{err}"
        );
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn missing_file_still_returns_default() {
        let proj = std::env::temp_dir().join(format!(
            "lingmiao_cfg_absent_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&proj);
        fs::create_dir_all(&proj).unwrap();

        let cfg = read_project_config(proj.to_str().unwrap().to_string())
            .expect("文件不存在是正常路径（新项目未初始化），不该报错");

        assert_eq!(cfg.agent.default, "claude");
        assert!(cfg.scripts.is_empty());
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn init_surfaces_parse_error_on_existing_broken_file() {
        // init_project_config 不会覆盖已存在的 config.toml，所以坏文件会被读到
        let proj = project_with_config("init_broken", "[agent]\nprompt_prefix = \"oops\n");

        let err = init_project_config(proj.to_str().unwrap().to_string())
            .expect_err("打开项目时也必须暴露解析失败");

        assert!(err.contains("config.toml"), "{err}");
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn broken_config_leaves_file_untouched() {
        // 最该钉住的回归：读失败之后磁盘上的原文件必须原样保留，
        // 后端不得以任何形式把默认值写回去。
        let raw = "[agent]\nprompt_prefix = \"oops\n";
        let proj = project_with_config("untouched", raw);
        let path = proj.join(".lingmiao").join("config.toml");

        let _ = read_project_config(proj.to_str().unwrap().to_string());
        let _ = init_project_config(proj.to_str().unwrap().to_string());

        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            raw,
            "用户原文件被改写了"
        );
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn default_config_template_parses() {
        // 防劣化：内置模板本身必须能被自己的解析器读回来，
        // 否则新项目第一次打开就会报解析失败。
        let proj = std::env::temp_dir().join(format!(
            "lingmiao_cfg_template_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&proj);
        fs::create_dir_all(&proj).unwrap();

        let cfg = init_project_config(proj.to_str().unwrap().to_string())
            .expect("内置 DEFAULT_CONFIG 必须可解析");

        assert_eq!(cfg.agent.default, "claude");
        assert_eq!(cfg.agent.default_permission_mode, "full_access");
        fs::remove_dir_all(&proj).ok();
    }
}

#[cfg(test)]
mod project_migration_tests {
    use super::*;
    use std::fs;

    fn unique_tmp(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("lingmiao_proj_{}_{}", tag, std::process::id()))
    }

    #[test]
    fn migrates_project_dir_preserving_config() {
        let proj = unique_tmp("has_legacy");
        let _ = fs::remove_dir_all(&proj);
        let legacy = proj.join(".nezha");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("config.toml"), b"[agent]\nprompt_prefix = \"hi\"\n").unwrap();

        migrate_legacy_project_dir(proj.to_str().unwrap());

        assert!(!proj.join(".nezha").exists());
        let moved = proj.join(".lingmiao").join("config.toml");
        assert!(moved.exists());
        assert!(fs::read_to_string(&moved).unwrap().contains("hi"));
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn merges_project_dir_into_existing() {
        // 目标已存在：legacy 独有的 config.toml 应补入，目标已有的保留
        let proj = unique_tmp("proj_both");
        let _ = fs::remove_dir_all(&proj);
        fs::create_dir_all(proj.join(".nezha")).unwrap();
        fs::create_dir_all(proj.join(".lingmiao")).unwrap();
        fs::write(proj.join(".nezha").join("config.toml"), b"[agent]\nprompt_prefix = \"hi\"\n").unwrap();
        fs::write(proj.join(".lingmiao").join("keep.txt"), b"x").unwrap();

        migrate_legacy_project_dir(proj.to_str().unwrap());

        let moved = proj.join(".lingmiao").join("config.toml");
        assert!(moved.exists(), "legacy config should be merged in");
        assert!(fs::read_to_string(&moved).unwrap().contains("hi"));
        assert!(proj.join(".lingmiao").join("keep.txt").exists(), "existing data preserved");
        fs::remove_dir_all(&proj).ok();
    }
}
