use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};
use tauri::Emitter;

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

// ─── 进度事件辅助 ────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct StepProgress {
    label: String,
    ok: bool,
    detail: String,
}

fn emit(app: &tauri::AppHandle, event: &str, label: &str, ok: bool, detail: &str) {
    let _ = app.emit(
        event,
        StepProgress { label: label.to_string(), ok, detail: detail.to_string() },
    );
}

// ─── Tauri 命令：插件市场管理 ─────────────────────────────────────────────────

/// 列出已添加市场（返回原始 stdout，前端解析展示）
#[tauri::command]
pub async fn lingmiao_marketplace_list() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| run_shell("claude plugin marketplace list"))
        .await
        .map_err(|e| e.to_string())
}

/// 同步全部市场与插件的内部实现（抽出以降低命令体嵌套深度）。
fn sync_marketplaces_inner(app: &tauri::AppHandle) {
    for (name, url) in MARKETPLACES {
        // add 已存在会失败，紧接着 update 兜底
        let add = run_shell(&format!("claude plugin marketplace add {url}"));
        let upd = run_shell(&format!("claude plugin marketplace update {name}"));
        let ok = upd.ok || add.ok;
        let detail = if upd.ok { &upd.stdout } else { &upd.stderr };
        emit(app, "lingmiao-market-progress", &format!("市场 {name}"), ok, detail);
    }
    for plugin in INSTALL_PLUGINS {
        let r = run_shell(&format!("claude plugin install {plugin}"));
        let detail = if r.ok { &r.stdout } else { &r.stderr };
        emit(app, "lingmiao-market-progress", &format!("安装 {plugin}"), r.ok, detail);
    }
    for plugin in DISABLE_PLUGINS {
        let r = run_shell(&format!("claude plugin disable {plugin}"));
        let detail = if r.ok { &r.stdout } else { &r.stderr };
        emit(app, "lingmiao-market-progress", &format!("禁用 {plugin}"), r.ok, detail);
    }
    emit(app, "lingmiao-market-progress", "完成", true, "全部市场与插件同步结束");
}

/// 添加/更新全部市场 + 安装默认插件 + 禁用清单。进度事件名 "lingmiao-market-progress"
#[tauri::command]
pub async fn lingmiao_sync_marketplaces(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || sync_marketplaces_inner(&app))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct PluginAction {
    pub plugin: String,
    pub action: String, // install | uninstall | enable | disable
}

/// plugin 名只允许 [A-Za-z0-9._@-] 且不以 `-` 开头（防被当 flag 注入），空串返回 false。
pub(crate) fn is_valid_plugin_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c))
}

/// 对单个插件执行 install / uninstall / enable / disable 操作。
/// plugin 名做字符白名单校验，action 做枚举白名单校验，防命令注入。
#[tauri::command]
pub async fn lingmiao_plugin_action(req: PluginAction) -> Result<CmdResult, String> {
    let allowed = ["install", "uninstall", "enable", "disable"];
    if !allowed.contains(&req.action.as_str()) {
        return Err(format!("不支持的操作: {}", req.action));
    }
    // 空串由 is_valid_plugin_name 内部的 !is_empty() 一并拦截
    if !is_valid_plugin_name(&req.plugin) {
        return Err("插件名非法".to_string());
    }
    let line = format!("claude plugin {} {}", req.action, req.plugin);
    tokio::task::spawn_blocking(move || run_shell(&line))
        .await
        .map_err(|e| e.to_string())
}

// ─── Tauri 命令：分步系统初始化 ───────────────────────────────────────────────

const RTK_INSTALL_SCRIPT_URL: &str =
    "https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh";

/// 步骤：清理 ~/.claude 的 git 残留（仅删 .git 目录和 .gitignore，不递归整个 .claude）
#[tauri::command]
pub async fn lingmiao_init_cleanup_git() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let home = match crate::platform::home_dir() {
            Some(h) => h,
            None => return CmdResult { ok: false, stdout: String::new(), stderr: "无 home".into() },
        };
        let claude = home.join(".claude");
        let mut detail = String::new();
        let mut errors = String::new();
        for p in [claude.join(".git"), claude.join(".gitignore")] {
            if p.exists() {
                let res = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                match res {
                    Ok(_) => detail.push_str(&format!("removed {}\n", p.display())),
                    Err(e) => errors.push_str(&format!("failed {}: {}\n", p.display(), e)),
                }
            }
        }
        CmdResult { ok: errors.is_empty(), stdout: detail, stderr: errors }
    })
    .await
    .map_err(|e| e.to_string())
}

/// 选择 npm 命令：已安装则 update，否则 install（抽出以降命令体嵌套深度至 ≤3）。
fn resolve_npm_cmd(pkg: &str) -> String {
    let check = run_shell(&format!("npm list -g {pkg} --depth=0"));
    if check.ok && check.stdout.contains(pkg) {
        format!("npm update -g {pkg}")
    } else {
        format!("npm install -g {pkg}")
    }
}

/// 步骤：检测+安装 npm 全局包（已存在则 update，否则 install）
#[tauri::command]
pub async fn lingmiao_init_npm_packages(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        for pkg in NPM_PACKAGES {
            let r = run_shell(&resolve_npm_cmd(pkg));
            emit(&app, "lingmiao-init-progress", &format!("npm {pkg}"), r.ok,
                 if r.ok { &r.stdout } else { &r.stderr });
        }
        emit(&app, "lingmiao-init-progress", "npm 全局包", true, "完成");
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：agent-browser（npm 安装 + 下载 Chromium）
#[tauri::command]
pub async fn lingmiao_init_agent_browser() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let install = run_shell("npm install -g agent-browser");
        if !install.ok {
            return install;
        }
        run_shell("agent-browser install")
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：RTK Token 压缩 CLI（curl 安装脚本，计划既定行为）
#[tauri::command]
pub async fn lingmiao_init_rtk() -> Result<CmdResult, String> {
    let line = format!("curl -fsSL {RTK_INSTALL_SCRIPT_URL} | sh");
    tokio::task::spawn_blocking(move || run_shell(&line))
        .await
        .map_err(|e| e.to_string())
}

/// 步骤：LSP 环境（TypeScript LSP via npm + Python LSP via pipx/pip）
#[tauri::command]
pub async fn lingmiao_init_lsp(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let ts = run_shell("npm install -g typescript-language-server typescript");
        emit(&app, "lingmiao-init-progress", "TypeScript LSP", ts.ok,
             if ts.ok { &ts.stdout } else { &ts.stderr });
        // macOS PEP 668 externally-managed 环境下 pip 直装会失败，优先 pipx，回退 pip --user
        let py = run_shell("pipx install python-lsp-server || pip install --user python-lsp-server");
        emit(&app, "lingmiao-init-progress", "Python LSP", py.ok,
             if py.ok { &py.stdout } else { &py.stderr });
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::is_valid_plugin_name;

    #[test]
    fn test_plugin_name_validation() {
        assert!(is_valid_plugin_name("aib@lingmiaoai"));
        assert!(is_valid_plugin_name("claude-hud@claude-hud"));
        assert!(!is_valid_plugin_name("foo; rm -rf /"));
        assert!(!is_valid_plugin_name("a && b"));
        assert!(!is_valid_plugin_name("")); // 空串也非法
        assert!(!is_valid_plugin_name("--help")); // 前导 - 视为非法，防 flag 注入
    }
}
