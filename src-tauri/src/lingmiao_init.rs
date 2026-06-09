use serde::Serialize;
use std::process::{Command, Stdio};

/// (市场名, 添加用 URL/repo)
pub const MARKETPLACES: &[(&str, &str)] = &[
    ("lingmiaoai", "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git"),
    ("anthropic-agent-skills", "https://github.com/anthropics/skills.git"),
    ("claude-plugins-official", "https://github.com/anthropics/claude-plugins-official.git"),
    ("claude-code-lsps", "https://github.com/Piebald-AI/claude-code-lsps.git"),
    ("ui-ux-pro-max-skill", "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git"),
    ("thedotmack", "https://github.com/thedotmack/claude-mem.git"),
    ("openai-codex", "https://github.com/openai/codex-plugin-cc.git"),
    ("claude-hud", "jarrodwatts/claude-hud"), // owner/repo 简写，claude CLI 等价于完整 GitHub URL
];

pub const INSTALL_PLUGINS: &[&str] = &[
    "aib@lingmiaoai",
    "document-skills@anthropic-agent-skills",
    "pyright-lsp@claude-plugins-official",
    "typescript-lsp@claude-plugins-official",
    "frontend-design@claude-plugins-official",
    "ui-ux-pro-max@ui-ux-pro-max-skill",
    "claude-mem@thedotmack",
    "codex@openai-codex",
    "claude-hud@claude-hud",
];

pub const DISABLE_PLUGINS: &[&str] = &["example-skills@anthropic-agent-skills"];

pub const NPM_PACKAGES: &[&str] = &[
    "@anthropic-ai/claude-code",
    "@openai/codex",
    "happy",
    "acemcp-node",
];

#[derive(Serialize, Clone)]
pub struct CmdResult {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// 同步执行一条命令：用 sh -c（Windows 用 cmd /C），PATH 注入登录 shell 路径以复用工具链。不抛错，由调用方判断 ok。
/// ⚠️ 阻塞调用：在 Tauri async 命令中必须经 tokio::task::spawn_blocking 包裹。
fn run_shell(cmd_line: &str) -> CmdResult {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    match cmd.output() {
        Ok(out) => CmdResult {
            ok: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        },
        Err(e) => CmdResult { ok: false, stdout: String::new(), stderr: e.to_string() },
    }
}
