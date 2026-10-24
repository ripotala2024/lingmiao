use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};
use tauri::Emitter;

/// (市场名, 添加用 URL/repo)
pub const MARKETPLACES: &[(&str, &str)] = &[
    (
        "lingmiaoai",
        "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git",
    ),
    (
        "anthropic-agent-skills",
        "https://github.com/anthropics/skills.git",
    ),
    (
        "claude-plugins-official",
        "https://github.com/anthropics/claude-plugins-official.git",
    ),
    (
        "claude-code-lsps",
        "https://github.com/Piebald-AI/claude-code-lsps.git",
    ),
    (
        "openai-codex",
        "https://github.com/openai/codex-plugin-cc.git",
    ),
];

pub const INSTALL_PLUGINS: &[&str] = &[
    "aib@lingmiaoai",
    "document-skills@anthropic-agent-skills",
    "pyright-lsp@claude-plugins-official",
    "typescript-lsp@claude-plugins-official",
    "codex@openai-codex",
];

pub const DISABLE_PLUGINS: &[&str] = &["example-skills@anthropic-agent-skills"];

pub const NPM_PACKAGES: &[&str] = &[
    // 注：@anthropic-ai/claude-code 不再走 npm，改由 lingmiao_init_claude 走官方原生安装脚本
    "@openai/codex",
    // happy 入口已由 src/featureFlags.ts 的 HAPPY_ENABLED 整体下线，不再预装；
    // 开关改回 true 时同步放回本行。
    // "happy",
];

/// ripgrep 兜底二进制锁定版本（GitHub release tag）。手动跟进升级，换取可复现 + 不被 API 限流。
const RG_VERSION: &str = "14.1.1";

#[derive(Serialize, Clone)]
pub struct CmdResult {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// shell 选择：Default = sh -c / cmd /C；PowerShell = Windows 上 powershell（用于 `irm | iex` 等
/// cmd 无法解析的安装脚本），非 Windows 上无 PowerShell 需求统一回退 sh -c。
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ShellKind {
    Default,
    PowerShell,
}

/// 兜底归档解压方式。
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ArchiveKind {
    TarGz,
    Zip,
}

/// 返回 (程序名, 前置参数)。运行时按平台分叉，故两平台分支都参与编译、可被测试覆盖。
fn shell_program_args(kind: ShellKind) -> (&'static str, &'static [&'static str]) {
    if cfg!(windows) {
        match kind {
            ShellKind::PowerShell => ("powershell", &["-NoProfile", "-Command"]),
            ShellKind::Default => ("cmd", &["/C"]),
        }
    } else {
        ("sh", &["-c"])
    }
}

/// 同步执行一条命令，可指定 shell 类型。PATH 注入登录 shell 路径以复用工具链。不抛错，由调用方判断 ok。
/// ⚠️ 阻塞调用：在 Tauri async 命令中必须经 tokio::task::spawn_blocking 包裹。
fn run_shell_with(cmd_line: &str, kind: ShellKind) -> CmdResult {
    let (program, pre_args) = shell_program_args(kind);
    let mut cmd = Command::new(program);
    crate::subprocess::configure_background_command(&mut cmd);
    for arg in pre_args {
        cmd.arg(arg);
    }
    cmd.arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    match cmd.output() {
        Ok(out) => CmdResult {
            ok: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        },
        Err(e) => CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: e.to_string(),
        },
    }
}

/// 默认 shell（sh -c / cmd /C）执行。
fn run_shell(cmd_line: &str) -> CmdResult {
    run_shell_with(cmd_line, ShellKind::Default)
}

/// 在指定工作目录下执行（用于 `bun install` 必须在 worker 的 package.json 目录里跑）。
fn run_shell_in(cmd_line: &str, cwd: &std::path::Path) -> CmdResult {
    let (program, pre_args) = shell_program_args(ShellKind::Default);
    let mut cmd = Command::new(program);
    crate::subprocess::configure_background_command(&mut cmd);
    for arg in pre_args {
        cmd.arg(arg);
    }
    cmd.arg(cmd_line)
        .current_dir(cwd)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    match cmd.output() {
        Ok(out) => CmdResult {
            ok: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        },
        Err(e) => CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: e.to_string(),
        },
    }
}

// ─── 平台/命令决策纯函数（无副作用，便于单测两平台分支）─────────────────────────

/// git 残留清理步骤的展示命令（实际执行走 Rust fs::remove_*，此处仅供详情页展示）。
pub(crate) fn git_cleanup_items(is_windows: bool) -> Vec<StepItem> {
    let it = |name: &str, command: &str| StepItem {
        name: name.into(),
        command: command.into(),
    };
    if is_windows {
        vec![
            it(
                "%USERPROFILE%\\.claude\\.git",
                "rmdir /s /q %USERPROFILE%\\.claude\\.git",
            ),
            it(
                "%USERPROFILE%\\.claude\\.gitignore",
                "del %USERPROFILE%\\.claude\\.gitignore",
            ),
        ]
    } else {
        vec![
            it("~/.claude/.git", "rm -rf ~/.claude/.git"),
            it("~/.claude/.gitignore", "rm -f ~/.claude/.gitignore"),
        ]
    }
}

/// RTK 安装命令：依赖 sh（curl 管道到 sh）。无 sh（典型为未装 Git Bash 的 Windows）时返回错误提示。
pub(crate) fn rtk_command(has_sh: bool) -> Result<String, String> {
    if has_sh {
        Ok(format!("curl -fsSL {RTK_INSTALL_SCRIPT_URL} | sh"))
    } else {
        Err("未检测到 sh：Windows 需先安装 Git for Windows（https://git-scm.com/downloads/win）以提供 bash/sh".into())
    }
}

/// Claude Code 原生安装命令（非 npm）。Windows 走 PowerShell 的 `irm | iex`，其余走 curl | bash。
pub(crate) fn claude_install_command(is_windows: bool) -> (ShellKind, String) {
    if is_windows {
        (
            ShellKind::PowerShell,
            "irm https://claude.ai/install.ps1 | iex".into(),
        )
    } else {
        (
            ShellKind::Default,
            "curl -fsSL https://claude.ai/install.sh | bash".into(),
        )
    }
}

/// rg 包管理器安装命令序列。mac=brew 单条；win=winget 优先 + scoop 兜底。
/// 返回 (shell 类型, 命令序列)。命令序列按顺序执行，任一条让 rg 进 PATH 即成功。
pub(crate) fn rg_pkg_install_command(is_windows: bool) -> (ShellKind, Vec<String>) {
    if is_windows {
        (
            ShellKind::Default,
            vec![
                "winget install --id BurntSushi.ripgrep -e --accept-source-agreements --accept-package-agreements".to_string(),
                "scoop install ripgrep".to_string(),
            ],
        )
    } else {
        (ShellKind::Default, vec!["brew install ripgrep".to_string()])
    }
}

/// 由平台 + 架构算出 ripgrep release 下载 URL 与解压方式。
/// mac 区分 aarch64 / x86_64；win 仅支持 x86_64-msvc，其它架构返回 None。
pub(crate) fn rg_release_asset(is_windows: bool, arch: &str) -> Option<(String, ArchiveKind)> {
    let base =
        format!("https://github.com/BurntSushi/ripgrep/releases/download/{RG_VERSION}");
    if is_windows {
        if arch == "arm64" || arch == "aarch64" {
            return None;
        }
        let asset = format!("ripgrep-{RG_VERSION}-x86_64-pc-windows-msvc.zip");
        Some((format!("{base}/{asset}"), ArchiveKind::Zip))
    } else {
        let triple = if arch == "arm64" || arch == "aarch64" {
            "aarch64-apple-darwin"
        } else {
            "x86_64-apple-darwin"
        };
        let asset = format!("ripgrep-{RG_VERSION}-{triple}.tar.gz");
        Some((format!("{base}/{asset}"), ArchiveKind::TarGz))
    }
}

/// 兜底二进制放置目录。mac=~/.local/bin，win=~/.lingmiao/bin。home 作参数便于单测。
pub(crate) fn rg_bin_dir(home: &std::path::Path, is_windows: bool) -> std::path::PathBuf {
    if is_windows {
        home.join(".lingmiao").join("bin")
    } else {
        home.join(".local").join("bin")
    }
}

/// 由 $SHELL 推断主 rc 文件。zsh→.zshrc，bash→.bashrc，其它回退 .profile。
pub(crate) fn rg_shell_rc(shell: &str, home: &std::path::Path) -> std::path::PathBuf {
    if shell.contains("zsh") {
        home.join(".zshrc")
    } else if shell.contains("bash") {
        home.join(".bashrc")
    } else {
        home.join(".profile")
    }
}

/// 追加进 rc 的 PATH 行，带 lingmiao 标记便于回溯。
pub(crate) fn rg_path_export_line(bin_dir: &str) -> String {
    format!("export PATH=\"{bin_dir}:$PATH\" # added by lingmiao")
}

/// 改名前写入 rc 的旧标记。老用户的 rc 里是这一行，其 PATH 已生效——
/// 不识别它会导致每次兜底安装都追加一行 export，把用户 rc 越写越长。
const RG_LEGACY_RC_MARKER: &str = "# added by nezha";

/// rc 内容是否还需要写入该行（幂等：已含新行或旧标记行则不写）。
pub(crate) fn rg_rc_needs_line(existing: &str, line: &str) -> bool {
    !existing.contains(line) && !existing.contains(RG_LEGACY_RC_MARKER)
}

/// 市场 add 结果判定：成功，或 stderr 表明市场已存在，均视为 ok（claude CLI 无非交互 marketplace update）。
pub(crate) fn marketplace_add_ok(res: &CmdResult) -> bool {
    if res.ok {
        return true;
    }
    let s = res.stderr.to_ascii_lowercase();
    s.contains("already") || s.contains("exist")
}

/// 按市场名回查其 add 用 URL（前端市场列表源自 MARKETPLACES，故必命中）。
pub(crate) fn marketplace_url_for(name: &str) -> Option<&'static str> {
    MARKETPLACES
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, u)| *u)
}

// ─── 进度事件辅助 ────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct StepProgress {
    label: String,
    ok: bool,
    detail: String,
}

/// 同步全部市场/插件后的汇总结果，回传前端做整体反馈（避免前端靠事件流自行统计的竞态）。
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub total: usize,
    pub ok: usize,
    pub failed: usize,
    /// 失败步骤的 label（如 "市场 lingmiaoai"），供前端提示具体哪几项没成
    pub failures: Vec<String>,
}

impl SyncSummary {
    fn record(&mut self, ok: bool, label: &str) {
        self.total += 1;
        if ok {
            self.ok += 1;
        } else {
            self.failed += 1;
            self.failures.push(label.to_string());
        }
    }
}

fn emit(app: &tauri::AppHandle, event: &str, label: &str, ok: bool, detail: &str) {
    let _ = app.emit(
        event,
        StepProgress {
            label: label.to_string(),
            ok,
            detail: detail.to_string(),
        },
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

/// 仅对 cnb.cool 私有源注入 token，其它源原样返回。token 为空也原样返回。
pub(crate) fn inject_git_token(url: &str, token: &str) -> String {
    if token.is_empty() || !url.starts_with("https://cnb.cool/") {
        return url.to_string();
    }
    // cnb.cool 要求 user:token 形式；裸 https://token@host 会被当成无密码用户名导致认证失败（仓库不存在）
    url.replacen("https://", &format!("https://token:{token}@"), 1)
}

/// 把 detail 中出现的 token 替换为 <token> 占位，避免日志泄露。
pub(crate) fn mask_token(detail: &str, token: &str) -> String {
    if token.is_empty() {
        return detail.to_string();
    }
    detail.replace(token, "<token>")
}

/// 同步全部市场与插件的内部实现（抽出以降低命令体嵌套深度）。返回 SyncSummary 供前端做整体反馈。
///
/// force=false（普通）：每个市场先 add 确保存在（已存在视为成功），再 update 拉取最新提交，无破坏。
/// force=true（清缓存重拉）：每个市场 remove + add 重新 clone，并清除 claude 标记的孤儿版本缓存（会卸载该市场插件，随后由插件安装步骤补回）。
fn sync_marketplaces_inner(app: &tauri::AppHandle, token: &str, force: bool) -> SyncSummary {
    let mut summary = SyncSummary::default();
    // 步骤总数：市场 + 安装插件 + 禁用插件，用于进度前缀 [i/total]
    let total = MARKETPLACES.len() + INSTALL_PLUGINS.len() + DISABLE_PLUGINS.len();
    let mut i = 0usize;
    let mut step =
        |app: &tauri::AppHandle, s: &mut SyncSummary, label: &str, ok: bool, detail: &str| {
            i += 1;
            s.record(ok, label);
            emit(
                app,
                "lingmiao-market-progress",
                &format!("[{i}/{total}] {label}"),
                ok,
                detail,
            );
        };

    for (name, url) in MARKETPLACES {
        let real_url = inject_git_token(url, token);
        let (ok, raw_detail) = if force {
            // 清缓存重拉：remove（不存在也无妨）+ add 重新 clone
            let _ = run_shell(&format!("claude plugin marketplace remove {name}"));
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            let ok = marketplace_add_ok(&add);
            let detail = if add.ok { add.stdout } else { add.stderr };
            (ok, detail)
        } else {
            // 普通：add 确保存在（幂等），再 update 拉最新；以 update 结果为准
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            if !marketplace_add_ok(&add) {
                // 连存在都没保证（如 token 失效），直接报 add 失败，不再 update
                (false, add.stderr)
            } else {
                let upd = run_shell(&format!("claude plugin marketplace update {name}"));
                let detail = if upd.ok { upd.stdout } else { upd.stderr };
                (upd.ok, detail)
            }
        };
        let detail = mask_token(&raw_detail, token);
        step(app, &mut summary, &format!("市场 {name}"), ok, &detail);
    }
    // force 模式：市场重拉后、插件重装前，清除 claude 标记为孤儿(.orphaned_at)的旧版本缓存，回收磁盘。
    // 不计入 summary 的成败统计（属清理而非同步项），仅 emit 一条进度告知结果。
    if force {
        if let Some(cache_root) = plugin_cache_root() {
            let (removed, failed) = sweep_orphans_under(&cache_root);
            let ok = failed.is_empty();
            let detail = if ok {
                format!("已清除 {removed} 个孤儿版本缓存")
            } else {
                format!(
                    "清除 {removed} 个，{} 个失败：{}",
                    failed.len(),
                    failed.join("；")
                )
            };
            emit(
                app,
                "lingmiao-market-progress",
                "清理旧版本缓存",
                ok,
                &detail,
            );
        }
    }
    for plugin in INSTALL_PLUGINS {
        // aib 自带 claude-mem 记忆服务，其 worker 依赖 Bun：安装 aib 前先确保
        // Bun 存在，否则插件 Setup hook 无法自动补依赖、worker 起不来（记忆功能
        // 不可用）。仅记进度、不计入成败统计；失败也继续装插件。
        if *plugin == "aib@lingmiaoai" {
            let (ok, detail) = ensure_bun_installed();
            emit(app, "lingmiao-market-progress", "确保 Bun 运行时", ok, &detail);
        }
        // 已安装则 install 会失败，紧接着 update 兜底刷新到最新版
        let inst = run_shell(&format!("claude plugin install {plugin}"));
        let r = if inst.ok {
            inst
        } else {
            run_shell(&format!("claude plugin update {plugin}"))
        };
        let detail = mask_token(if r.ok { &r.stdout } else { &r.stderr }, token);
        step(app, &mut summary, &format!("安装 {plugin}"), r.ok, &detail);
    }
    for plugin in DISABLE_PLUGINS {
        let r = run_shell(&format!("claude plugin disable {plugin}"));
        // 插件不存在/本就未启用时 disable 会"失败"，但语义上已是禁用状态，视为成功
        let ok = r.ok || disable_already_satisfied(&r.stderr);
        let detail = mask_token(if r.ok { &r.stdout } else { &r.stderr }, token);
        step(app, &mut summary, &format!("禁用 {plugin}"), ok, &detail);
    }
    // 清退官版 claude-mem@thedotmack（记忆服务已随 aib 自带，worker 由 dev_tools
    // 指向 aib 缓存内的 worker-cli.js；官版常驻 worker 会赖着旧路径且其子进程不带
    // windowsHide 导致弹窗）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_claude_mem();
        emit(
            app,
            "lingmiao-market-progress",
            "清退 claude-mem@thedotmack",
            ok,
            &detail,
        );
    }
    // 清理过时官版 claude-hud（HUD 已随 aib 自带）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_claude_hud();
        emit(
            app,
            "lingmiao-market-progress",
            "清理过时插件 claude-hud@claude-hud",
            ok,
            &detail,
        );
    }
    // 清退 UIUX Pro Max 市场与插件（已从 MARKETPLACES/INSTALL_PLUGINS 下架）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_ui_ux_pro_max();
        emit(
            app,
            "lingmiao-market-progress",
            "清退 ui-ux-pro-max@ui-ux-pro-max-skill",
            ok,
            &detail,
        );
    }
    emit(
        app,
        "lingmiao-market-progress",
        "完成",
        summary.failed == 0,
        &format!(
            "同步结束：成功 {}/{}，失败 {}",
            summary.ok, summary.total, summary.failed
        ),
    );
    summary
}

/// disable 一个不存在或本就未启用的插件时 CLI 会报错，但其语义目标（处于禁用态）已满足，视为成功。
pub(crate) fn disable_already_satisfied(stderr: &str) -> bool {
    let s = stderr.to_ascii_lowercase();
    s.contains("not found")
        || s.contains("not installed")
        || s.contains("already disabled")
        || s.contains("no such")
        || s.contains("does not exist")
}

/// 清理过时插件时的「语义已满足」判定：本就不存在/未安装均视为成功。复用 disable 规则。
pub(crate) fn legacy_cleanup_satisfied(stderr: &str) -> bool {
    disable_already_satisfied(stderr)
}

/// 卸载官版 claude-hud@claude-hud：uninstall 插件 + remove 市场 + 删插件缓存。
/// 绝不触碰用户配置目录。返回 (ok, detail)。
fn uninstall_legacy_claude_hud() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    // 1) 卸载插件
    let un = run_shell("claude plugin uninstall claude-hud@claude-hud");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    // 2) 移除市场源
    let rm = run_shell("claude plugin marketplace remove claude-hud");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    // 3) 删插件缓存目录（不动用户配置目录）
    if let Some(root) = plugin_cache_root() {
        let dir = root.join("claude-hud").join("claude-hud");
        if dir.exists() {
            match std::fs::remove_dir_all(&dir) {
                Ok(_) => notes.push("插件缓存已清除".into()),
                Err(e) => {
                    ok = false;
                    notes.push(format!("清缓存失败：{e}"));
                }
            }
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}

/// 清退官版 claude-mem@thedotmack：卸载插件 + 移除市场 + 删缓存和市场副本。
/// 记忆服务已由 aib 自带；保留官版会让常驻 worker 赖着 thedotmack 路径，
/// aib 更新后继续运行旧代码，并在 Windows 上反复弹 conhost 黑窗。
fn uninstall_legacy_claude_mem() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    for (label, cmd) in [
        (
            "插件",
            "claude plugin uninstall claude-mem@thedotmack",
        ),
        ("市场", "claude plugin marketplace remove thedotmack"),
    ] {
        let r = run_shell(cmd);
        if r.ok || legacy_cleanup_satisfied(&r.stderr) {
            notes.push(format!("{label}已清退/本就不存在"));
        } else {
            ok = false;
            notes.push(format!("{label}清退失败：{}", r.stderr.trim()));
        }
    }

    if let Some(home) = crate::platform::home_dir() {
        for (label, dir) in [
            (
                "插件缓存",
                home.join(".claude/plugins/cache/thedotmack/claude-mem"),
            ),
            (
                "市场副本",
                home.join(".claude/plugins/marketplaces/thedotmack"),
            ),
        ] {
            if !dir.exists() {
                notes.push(format!("无残留{label}"));
            } else if let Err(e) = std::fs::remove_dir_all(&dir) {
                ok = false;
                notes.push(format!("清理{label}失败：{e}"));
            } else {
                notes.push(format!("{label}已清除"));
            }
        }
    }

    (ok, notes.join("；"))
}

/// 清退 ui-ux-pro-max@ui-ux-pro-max-skill：uninstall 插件 + remove 市场 + 删插件缓存。
/// 该市场与插件已从 MARKETPLACES/INSTALL_PLUGINS 下架，此函数负责幂等清退存量安装。返回 (ok, detail)。
fn uninstall_legacy_ui_ux_pro_max() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    // 1) 卸载插件
    let un = run_shell("claude plugin uninstall ui-ux-pro-max@ui-ux-pro-max-skill");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    // 2) 移除市场源
    let rm = run_shell("claude plugin marketplace remove ui-ux-pro-max-skill");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    // 3) 删插件缓存目录（<cache_root>/ui-ux-pro-max-skill/ui-ux-pro-max，与 market/plugin 两级约定一致）
    if let Some(root) = plugin_cache_root() {
        let dir = root.join("ui-ux-pro-max-skill").join("ui-ux-pro-max");
        if dir.exists() {
            match std::fs::remove_dir_all(&dir) {
                Ok(_) => notes.push("插件缓存已清除".into()),
                Err(e) => {
                    ok = false;
                    notes.push(format!("清缓存失败：{e}"));
                }
            }
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}

/// 插件缓存根目录 ~/.claude/plugins/cache。找不到 home 时返回 None。
fn plugin_cache_root() -> Option<std::path::PathBuf> {
    crate::platform::home_dir().map(|h| h.join(".claude").join("plugins").join("cache"))
}

/// 从 root 递归收集所有含 `.orphaned_at` 标记文件的目录。
/// `.orphaned_at` 由 claude CLI 在版本被取代时打上，删除安全（激活版本无此标记）。
/// 返回路径已排序，保证确定性（便于测试与日志稳定）。
fn find_orphan_dirs(root: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    collect_orphan_dirs(root, &mut out);
    out.sort();
    out
}

/// 递归助手：当前目录含 `.orphaned_at` 则收录（不再深入），否则继续下钻子目录。
fn collect_orphan_dirs(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    if dir.join(".orphaned_at").is_file() {
        out.push(dir.to_path_buf());
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_orphan_dirs(&p, out);
        }
    }
}

/// 删除 root 子树下所有孤儿目录，返回 (删除成功数, 失败标签列表)。
/// 仅删 claude 标记 .orphaned_at 的目录，不碰激活版本。
fn sweep_orphans_under(root: &std::path::Path) -> (usize, Vec<String>) {
    let mut removed = 0usize;
    let mut failed = Vec::new();
    for dir in find_orphan_dirs(root) {
        let label = dir
            .strip_prefix(root)
            .unwrap_or(&dir)
            .to_string_lossy()
            .to_string();
        match std::fs::remove_dir_all(&dir) {
            Ok(_) => removed += 1,
            Err(e) => failed.push(format!("{label}: {e}")),
        }
    }
    (removed, failed)
}

/// 添加/更新全部市场 + 安装默认插件 + 禁用清单。进度事件名 "lingmiao-market-progress"，
/// 返回汇总结果供前端做整体反馈（成功/失败计数 + 失败项）。
/// force=true 时清除本地缓存重新拉取（remove+add），否则普通刷新（add+update）。
#[tauri::command]
pub async fn lingmiao_sync_marketplaces(
    app: tauri::AppHandle,
    force: Option<bool>,
) -> Result<SyncSummary, String> {
    let force = force.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        sync_marketplaces_inner(&app, &token, force)
    })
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
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c))
}

/// 拆分插件 id "aib@lingmiaoai" -> Some(("aib","lingmiaoai"))。
/// 恰好一个 `@` 且两段非空才合法；否则 None（驱动 cache/{market}/{plugin}/ 路径）。
pub(crate) fn parse_plugin_id(id: &str) -> Option<(&str, &str)> {
    let mut parts = id.split('@');
    let plugin = parts.next()?;
    let market = parts.next()?;
    if plugin.is_empty() || market.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((plugin, market))
}

/// 检测插件名段或市场名段是否含路径穿越段（`.` 或 `..`）。
/// 返回 true 表示含非法段，调用方应拒绝该请求。
pub(crate) fn reject_path_traversal(plugin: &str, market: &str) -> bool {
    plugin == "." || plugin == ".." || market == "." || market == ".."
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

/// 单插件刷新。hard=false：claude plugin update {plugin}，再清该插件孤儿缓存。
/// hard=true：uninstall + 整删 cache/{market}/{plugin}/ + install。
/// 插件名走白名单 + parse_plugin_id 校验，输出 mask_token 脱敏。
#[tauri::command]
pub async fn lingmiao_plugin_refresh(plugin: String, hard: bool) -> Result<CmdResult, String> {
    if !is_valid_plugin_name(&plugin) {
        return Err("插件名非法".to_string());
    }
    let (p, market) = parse_plugin_id(&plugin)
        .map(|(p, m)| (p.to_string(), m.to_string()))
        .ok_or_else(|| format!("插件 id 缺少市场段: {plugin}"))?;
    // 防路径穿越：拒绝 "." 或 ".." 段，否则 cache_dir 会逃出缓存根子树
    if reject_path_traversal(&p, &market) {
        return Err(format!("插件 id 含非法路径段: {plugin}"));
    }
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        let cache_dir = plugin_cache_root().map(|r| r.join(&market).join(&p));
        let r = if hard {
            let _ = run_shell(&format!("claude plugin uninstall {plugin}"));
            let mut cache_warn = String::new();
            if let Some(dir) = &cache_dir {
                if dir.exists() {
                    if let Err(e) = std::fs::remove_dir_all(dir) {
                        cache_warn = format!("\n[warn] 清理缓存目录失败: {e}");
                    }
                }
            }
            let mut r = run_shell(&format!("claude plugin install {plugin}"));
            if !cache_warn.is_empty() {
                r.stderr.push_str(&cache_warn);
            }
            r
        } else {
            let upd = run_shell(&format!("claude plugin update {plugin}"));
            if let Some(dir) = &cache_dir {
                let _ = sweep_orphans_under(dir);
            }
            upd
        };
        let mut stdout = mask_token(&r.stdout, &token);
        // 更新 aib 后，记忆服务(claude-mem)随 aib 自带，需重启指向最新版本，否则旧 worker 常驻会赖着不切
        if r.ok && p == "aib" {
            let restart = crate::dev_tools::restart_worker_blocking();
            stdout.push_str(&format!("\n[claude-mem] {restart}"));
        }
        CmdResult {
            ok: r.ok,
            stdout,
            stderr: mask_token(&r.stderr, &token),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

// ─── Tauri 命令：插件/市场状态（读文件合成） ──────────────────────────────────

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub name: String,
    pub installed: bool,
    pub enabled: bool,
    pub version: String,
    pub last_updated: String,
    pub is_default: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MarketInfo {
    pub name: String,
    pub url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceStatus {
    pub marketplaces: Vec<MarketInfo>,
    pub plugins: Vec<PluginInfo>,
}

/// 合成插件状态：以 INSTALL_PLUGINS 为展示全集，从两份 json 读取安装/启用态。
pub(crate) fn merge_plugin_status(
    installed: &serde_json::Value,
    settings: &serde_json::Value,
) -> Vec<PluginInfo> {
    let installed_map = installed.get("plugins").and_then(|v| v.as_object());
    let enabled_map = settings.get("enabledPlugins").and_then(|v| v.as_object());
    INSTALL_PLUGINS
        .iter()
        .map(|name| {
            let entry = installed_map
                .and_then(|m| m.get(*name))
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let installed = entry.is_some();
            let version = entry
                .and_then(|e| e.get("version"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let last_updated = entry
                .and_then(|e| e.get("lastUpdated"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let enabled = enabled_map
                .and_then(|m| m.get(*name))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            PluginInfo {
                name: (*name).to_string(),
                installed,
                enabled,
                version,
                last_updated,
                is_default: true,
            }
        })
        .collect()
}

/// 读取 claude 状态文件合成插件/市场状态。单文件缺失降级为空，不整体报错。
#[tauri::command]
pub async fn lingmiao_plugin_status() -> Result<MarketplaceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let home = crate::platform::home_dir().ok_or("找不到用户目录")?;
        let read_json = |p: std::path::PathBuf| -> serde_json::Value {
            std::fs::read_to_string(&p)
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or(serde_json::Value::Null)
        };
        let installed = read_json(home.join(".claude/plugins/installed_plugins.json"));
        let settings = read_json(home.join(".claude/settings.json"));
        let plugins = merge_plugin_status(&installed, &settings);
        let marketplaces = MARKETPLACES
            .iter()
            .map(|(name, url)| MarketInfo {
                name: (*name).to_string(),
                url: (*url).to_string(),
            })
            .collect();
        Ok(MarketplaceStatus {
            marketplaces,
            plugins,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ─── Tauri 命令：步骤详情（只读预览）+ 单市场更新 ─────────────────────────────

#[derive(Serialize, Clone)]
pub struct StepItem {
    pub name: String,
    pub command: String,
}

#[derive(Serialize, Clone)]
pub struct StepDetail {
    pub key: String,
    pub label: String,
    pub description: String,
    pub items: Vec<StepItem>,
}

/// 构造步骤详情（只读预览，不执行任何子进程）。未知 key 返回 None。
pub(crate) fn build_step_detail(key: &str) -> Option<StepDetail> {
    let item = |name: String, command: String| StepItem { name, command };
    match key {
        "git" => Some(StepDetail {
            key: "git".into(),
            label: "Git 残留清理".into(),
            description: "删除 ~/.claude 下的 .git 目录与 .gitignore（不递归整个 .claude）".into(),
            items: git_cleanup_items(cfg!(windows)),
        }),
        "claude" => Some(StepDetail {
            key: "claude".into(),
            label: "Claude Code（原生安装）".into(),
            description: "使用官方原生安装脚本安装/更新 Claude Code（非 npm，含后台自动更新）"
                .into(),
            items: vec![item(
                "安装脚本".into(),
                claude_install_command(cfg!(windows)).1,
            )],
        }),
        "npm" => Some(StepDetail {
            key: "npm".into(),
            label: "npm 全局包".into(),
            description: "已安装则 update，否则 install -g".into(),
            items: NPM_PACKAGES
                .iter()
                .map(|p| item((*p).to_string(), format!("npm install/update -g {p}")))
                .collect(),
        }),
        "bun" => Some(StepDetail {
            key: "bun".into(),
            label: "Bun 运行时（记忆服务依赖）".into(),
            description: "aib 自带的 claude-mem 记忆服务 worker 依赖 Bun 及其缓存中的 zod。已装则跳过 Bun 安装；随后强制重建 worker 依赖，修复 zod 缓存损坏导致的会话启动 ENOENT / 记忆管理 program not found。"
                .into(),
            items: vec![
                item(
                    "安装 Bun".into(),
                    "已装则跳过，否则 npm install -g bun".into(),
                ),
                item(
                    "修复 worker 依赖".into(),
                    "在 claude-mem 目录执行 bun install --force（失败回退 --no-cache）".into(),
                ),
            ],
        }),
        "market" => Some(StepDetail {
            key: "market".into(),
            label: "插件市场 + 默认插件".into(),
            description: "添加/更新全部市场，安装默认插件，禁用清单插件".into(),
            items: MARKETPLACES
                .iter()
                .map(|(n, u)| {
                    item(
                        format!("市场 {n}"),
                        format!("claude plugin marketplace add {u}"),
                    )
                })
                .chain(
                    INSTALL_PLUGINS
                        .iter()
                        .map(|p| item(format!("安装 {p}"), format!("claude plugin install {p}"))),
                )
                .chain(
                    DISABLE_PLUGINS
                        .iter()
                        .map(|p| item(format!("禁用 {p}"), format!("claude plugin disable {p}"))),
                )
                .collect(),
        }),
        "browser" => Some(StepDetail {
            key: "browser".into(),
            label: "agent-browser".into(),
            description: "npm 安装 agent-browser + 下载 Chromium".into(),
            items: vec![
                item("安装".into(), "npm install -g agent-browser".into()),
                item("下载浏览器".into(), "agent-browser install".into()),
            ],
        }),
        "rtk" => Some(StepDetail {
            key: "rtk".into(),
            label: "RTK Token 压缩".into(),
            description: "curl 安装脚本（依赖 sh；Windows 需 Git for Windows 提供 bash/sh）".into(),
            items: vec![item(
                "安装脚本".into(),
                rtk_command(rtk_has_sh()).unwrap_or_else(|e| e),
            )],
        }),
        "lsp" => Some(StepDetail {
            key: "lsp".into(),
            label: "LSP 环境".into(),
            description: "TypeScript LSP（npm）+ Python LSP（pipx/pip）".into(),
            items: vec![
                item(
                    "TypeScript LSP".into(),
                    "npm install -g typescript-language-server typescript".into(),
                ),
                item(
                    "Python LSP".into(),
                    "pipx install python-lsp-server || pip install --user python-lsp-server".into(),
                ),
            ],
        }),
        "rg" => {
            let is_win = cfg!(windows);
            let (_, pkg_cmds) = rg_pkg_install_command(is_win);
            let mut items: Vec<StepItem> = pkg_cmds
                .iter()
                .map(|c| item("包管理器".into(), c.clone()))
                .collect();
            items.push(item(
                "兜底".into(),
                format!("无包管理器时从官方 release 下载 ripgrep {RG_VERSION} 静态二进制并写入 PATH"),
            ));
            Some(StepDetail {
                key: "rg".into(),
                label: "ripgrep (rg)".into(),
                description: "检测 rg；缺失则包管理器优先安装，无包管理器时下载官方二进制兜底（写入用户 PATH）".into(),
                items,
            })
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn lingmiao_init_step_detail(step: String) -> Result<StepDetail, String> {
    build_step_detail(&step).ok_or_else(|| format!("未知步骤: {step}"))
}

/// 单市场刷新。hard=false：marketplace add（幂等）+ update {name}，不卸插件，再清该市场孤儿缓存。
/// hard=true：remove + add 重新 clone，并整删 cache/{name}/ 子树（会卸载该市场插件，随后由同步/使用重装）。
/// 市场名走白名单 + marketplace_url_for 校验，输出 mask_token 脱敏。
#[tauri::command]
pub async fn lingmiao_marketplace_refresh(name: String, hard: bool) -> Result<CmdResult, String> {
    if !is_valid_plugin_name(&name) {
        return Err("市场名非法".to_string());
    }
    let url = marketplace_url_for(&name).ok_or_else(|| format!("未知市场: {name}"))?;
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        let real_url = inject_git_token(url, &token);
        let res = if hard {
            let _ = run_shell(&format!("claude plugin marketplace remove {name}"));
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            let mut cache_warn = String::new();
            if let Some(root) = plugin_cache_root() {
                let dir = root.join(&name);
                if dir.exists() {
                    if let Err(e) = std::fs::remove_dir_all(&dir) {
                        cache_warn = format!("\n[warn] 清理缓存目录失败: {e}");
                    }
                }
            }
            let masked_stderr = mask_token(&add.stderr, &token) + &cache_warn;
            CmdResult {
                ok: marketplace_add_ok(&add),
                stdout: mask_token(&add.stdout, &token),
                stderr: masked_stderr,
            }
        } else {
            let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
            if !marketplace_add_ok(&add) {
                CmdResult { ok: false, stdout: String::new(), stderr: mask_token(&add.stderr, &token) }
            } else {
                let upd = run_shell(&format!("claude plugin marketplace update {name}"));
                if let Some(root) = plugin_cache_root() {
                    let _ = sweep_orphans_under(&root.join(&name));
                }
                CmdResult {
                    ok: upd.ok,
                    stdout: mask_token(&upd.stdout, &token),
                    stderr: mask_token(&upd.stderr, &token),
                }
            }
        };
        res
    })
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
            None => {
                return CmdResult {
                    ok: false,
                    stdout: String::new(),
                    stderr: "无 home".into(),
                }
            }
        };
        let claude = home.join(".claude");
        let mut detail = String::new();
        let mut errors = String::new();
        for p in [claude.join(".git"), claude.join(".gitignore")] {
            if p.exists() {
                let res = if p.is_dir() {
                    std::fs::remove_dir_all(&p)
                } else {
                    std::fs::remove_file(&p)
                };
                match res {
                    Ok(_) => detail.push_str(&format!("removed {}\n", p.display())),
                    Err(e) => errors.push_str(&format!("failed {}: {}\n", p.display(), e)),
                }
            }
        }
        CmdResult {
            ok: errors.is_empty(),
            stdout: detail,
            stderr: errors,
        }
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

/// 检测 Bun 是否可用（PATH 上有 bun）。claude-mem 的 worker 依赖 Bun 运行，
/// 其插件 Setup hook 只在检测到 Bun 时才自动 `bun install` 补依赖并拉起 worker，
/// 缺 Bun 时静默放弃。故安装 claude-mem 前需确保 Bun 存在。
fn bun_available() -> bool {
    !crate::platform::detect_path("bun").is_empty()
}

/// 确保 Bun 已安装：已有则返回 (true, 提示)，否则用 npm 全局安装。
/// 用 `npm install -g bun` 而非官方脚本：跨平台统一、复用登录 shell PATH 注入，
/// npm 全局 bin 已在 PATH 上，`version-check.js` 的 findBun() 可通过 where/which 定位到。
/// 失败不阻断后续（claude-mem 插件仍会装上，仅 worker 暂不可用，与改动前行为一致）。
fn ensure_bun_installed() -> (bool, String) {
    if bun_available() {
        return (true, "Bun 已安装".to_string());
    }
    let r = run_shell("npm install -g bun");
    if r.ok || bun_available() {
        (true, "已通过 npm 安装 Bun".to_string())
    } else {
        (
            false,
            format!(
                "Bun 安装失败，claude-mem 记忆功能暂不可用（可手动运行 `npm install -g bun`）：{}",
                r.stderr.trim()
            ),
        )
    }
}

/// 定位最新 aib 的 claude-mem 目录（含 package.json，用于 bun install）。
/// 与 dev_tools::locate_worker_cli_in 同一套「按版本号数值段取最新」策略，
/// 但这里只需目录、不校验 worker-cli.js，故独立实现避免耦合。
fn locate_claude_mem_dir() -> Option<std::path::PathBuf> {
    let home = crate::platform::home_dir()?;
    let root = home
        .join(".claude")
        .join("plugins")
        .join("cache")
        .join("lingmiaoai")
        .join("aib");
    if !root.exists() {
        return None;
    }
    // 版本号按数值段比较，避免字典序把 2.4.9 误判为大于 2.4.38
    let ver_key = |name: &str| -> Vec<u64> {
        name.split(|c: char| !c.is_ascii_digit())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<u64>().ok())
            .collect()
    };
    let latest = std::fs::read_dir(&root)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .max_by(|a, b| {
            let ka = a.file_name().and_then(|n| n.to_str()).map(ver_key).unwrap_or_default();
            let kb = b.file_name().and_then(|n| n.to_str()).map(ver_key).unwrap_or_default();
            ka.cmp(&kb)
        })?;
    let dir = latest.join("mcp").join("claude-mem");
    if dir.join("package.json").exists() {
        Some(dir)
    } else {
        None
    }
}

/// 修复/重建 claude-mem worker 的依赖。
///
/// 背景：worker-service.cjs 运行时 `require("zod/v3")` 等子路径，依赖解析到
/// Bun 全局缓存 `~/.bun/install/cache/zod@x@@@1/`。若该缓存条目损坏或不完整
/// （部分下载、跨机拷贝、旧版残留），worker 首次会话即报
/// `ENOENT reading ...\.bun\install\cache\zod@4.4.3@@@1\v3\index.cjs`，
/// 侧边记忆管理随之 "program not found"。而 version-check.js 的既有重试只在
/// `bun install` 本身非零退出时触发，对「缓存损坏但 install 成功」无能为力。
///
/// 修复策略：在 worker 目录用 `bun install --force` 强制从 registry 重拉全部
/// 依赖、覆盖损坏缓存条目。比手删缓存目录更稳（缓存名带 registry 变体后缀，
/// 手删易漏）。--force 后仍失败则回退 --no-cache 完全绕开缓存。
/// 返回 (是否执行了修复动作, 面向用户的说明)。幂等：可反复运行。
fn repair_worker_deps() -> (bool, String) {
    let Some(dir) = locate_claude_mem_dir() else {
        return (false, "未找到 aib 自带记忆服务目录，跳过依赖修复".into());
    };
    if !bun_available() {
        return (false, "Bun 不可用，跳过 worker 依赖修复".into());
    }
    // 先杀掉占用文件的 worker，否则 Windows 上 --force 重写 node_modules 会被锁
    let _ = crate::dev_tools::restart_worker_blocking();

    // worker 真正运行时需要的核心依赖：zod 及其 v3 子路径。判定成败以「zod/v3
    // 是否就位」为准，而非 bun 退出码。
    let zod_ok = || dir.join("node_modules").join("zod").join("v3").join("index.cjs").exists();

    // 主路径：--ignore-scripts 跳过所有 postinstall。tree-sitter-* 这些包的
    // postinstall 会连 GitHub 编译/下载原生二进制，国内网络必超时（实测
    // ETIMEDOUT），且它们的纯 JS 部分仍会装上、原生二进制缺失只影响代码结构
    // 解析增强、不影响记忆核心（存取观察依赖的是 zod）。跳过后 7s 装完、稳定退出。
    let ignore = run_shell_in("bun install --force --ignore-scripts", &dir);
    if ignore.ok || zod_ok() {
        return (true, "已通过 `bun install --force --ignore-scripts` 重建 worker 依赖（记忆核心就绪）".into());
    }
    // 回退一：完全绕开缓存重拉（仍跳过脚本）
    let nocache = run_shell_in("bun install --no-cache --force --ignore-scripts", &dir);
    if nocache.ok || zod_ok() {
        return (true, "已通过 `bun install --no-cache --ignore-scripts` 重建 worker 依赖".into());
    }
    // 回退二：不跳脚本硬装一次（网络好时能把 tree-sitter 二进制也装上）
    let full = run_shell_in("bun install --force", &dir);
    if full.ok || zod_ok() {
        (true, "已通过 `bun install --force` 重建 worker 依赖".into())
    } else {
        (
            true,
            format!(
                "worker 依赖修复未成功（可在 {} 手动运行 `bun install --force --ignore-scripts`）：{}",
                dir.display(),
                full.stderr.trim()
            ),
        )
    }
}

/// 步骤：检测+安装 npm 全局包（已存在则 update，否则 install）
#[tauri::command]
pub async fn lingmiao_init_npm_packages(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        for pkg in NPM_PACKAGES {
            let r = run_shell(&resolve_npm_cmd(pkg));
            emit(
                &app,
                "lingmiao-init-progress",
                &format!("npm {pkg}"),
                r.ok,
                if r.ok { &r.stdout } else { &r.stderr },
            );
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

/// 探测 sh 是否可用：非 Windows 恒为 true；Windows 检查 PATH 上是否有 sh/bash（Git for Windows）。
fn rtk_has_sh() -> bool {
    if !cfg!(windows) {
        return true;
    }
    !crate::platform::detect_path("sh").is_empty()
        || !crate::platform::detect_path("bash").is_empty()
}

/// 步骤：RTK Token 压缩 CLI（curl 安装脚本，依赖 sh）。Windows 无 sh 时给出安装 Git for Windows 提示。
#[tauri::command]
pub async fn lingmiao_init_rtk() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| match rtk_command(rtk_has_sh()) {
        Ok(line) => run_shell(&line),
        Err(msg) => CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: msg,
        },
    })
    .await
    .map_err(|e| e.to_string())
}

/// 探测 mac CPU 架构（uname -m）。返回 "arm64" / "x86_64"，失败默认 x86_64。
fn rg_detect_arch() -> String {
    let out = run_shell("uname -m");
    let s = out.stdout.trim();
    if s.contains("arm64") || s.contains("aarch64") {
        "arm64".to_string()
    } else {
        "x86_64".to_string()
    }
}

/// mac：curl 下 tar.gz 到临时目录，tar 解出 rg 二进制到 bin_dir。
fn rg_download_extract_unix(url: &str, bin_dir: &str) -> CmdResult {
    let cmd = format!(
        "set -e; tmp=$(mktemp -d); curl -fsSL '{url}' -o \"$tmp/rg.tar.gz\"; \
         tar -xzf \"$tmp/rg.tar.gz\" -C \"$tmp\"; \
         f=$(find \"$tmp\" -type f -name rg | head -n1); \
         cp \"$f\" '{bin_dir}/rg'; chmod +x '{bin_dir}/rg'; rm -rf \"$tmp\""
    );
    run_shell(&cmd)
}

/// win：PowerShell 下 zip 解压取 rg.exe 到 bin_dir。
fn rg_download_extract_win(url: &str, bin_dir: &str) -> CmdResult {
    let cmd = format!(
        "$ErrorActionPreference='Stop'; $tmp=Join-Path $env:TEMP ([guid]::NewGuid()); \
         New-Item -ItemType Directory -Path $tmp | Out-Null; \
         Invoke-WebRequest -Uri '{url}' -OutFile \"$tmp\\rg.zip\"; \
         Expand-Archive -Path \"$tmp\\rg.zip\" -DestinationPath $tmp -Force; \
         $f=Get-ChildItem -Path $tmp -Recurse -Filter rg.exe | Select-Object -First 1; \
         Copy-Item $f.FullName -Destination '{bin_dir}\\rg.exe' -Force; \
         Remove-Item -Recurse -Force $tmp"
    );
    run_shell_with(&cmd, ShellKind::PowerShell)
}

/// 写 PATH（失败不致命，返回提示文案）。mac 幂等追加 rc；win 改用户级 PATH。
fn rg_write_path(home: &std::path::Path, bin_dir: &str, is_win: bool) -> String {
    if is_win {
        // 读改写用户级 PATH（不用 setx，规避截断）；已含则跳过
        let cmd = format!(
            "$p=[Environment]::GetEnvironmentVariable('PATH','User'); \
             if ($p -notlike '*{bin_dir}*') {{ \
               [Environment]::SetEnvironmentVariable('PATH', $p + ';{bin_dir}', 'User') }}"
        );
        let r = run_shell_with(&cmd, ShellKind::PowerShell);
        if r.ok {
            "已写入用户 PATH，需重开终端生效".into()
        } else {
            format!("PATH 未写入，请手动把 {bin_dir} 加入用户 PATH")
        }
    } else {
        let shell = std::env::var("SHELL").unwrap_or_default();
        let rc = rg_shell_rc(&shell, home);
        let line = rg_path_export_line(bin_dir);
        let existing = std::fs::read_to_string(&rc).unwrap_or_default();
        if !rg_rc_needs_line(&existing, &line) {
            return "PATH 已在 shell 配置中".into();
        }
        let new = format!("{existing}\n{line}\n");
        if std::fs::write(&rc, new).is_ok() {
            format!("已写入 {}，需重开终端生效", rc.to_string_lossy())
        } else {
            format!("PATH 未写入，请手动把 {bin_dir} 加入 PATH")
        }
    }
}

/// 二进制兜底：下载 release 解压到 bin 目录并尝试写 PATH。
/// 返回 (二进制是否就位, detail 文案)。PATH 写入失败不影响第一项。
fn rg_fallback_binary() -> (bool, String) {
    let is_win = cfg!(windows);
    let Some(home) = crate::platform::home_dir() else {
        return (false, "找不到用户目录，无法兜底安装".into());
    };
    let arch = if is_win {
        "x86_64".to_string()
    } else {
        rg_detect_arch()
    };
    let Some((url, _kind)) = rg_release_asset(is_win, &arch) else {
        return (
            false,
            format!("当前平台/架构（{arch}）无官方 rg 二进制，请手动安装：https://github.com/BurntSushi/ripgrep/releases"),
        );
    };
    let bin_dir = rg_bin_dir(&home, is_win);
    let bin_dir_str = bin_dir.to_string_lossy().to_string();
    if std::fs::create_dir_all(&bin_dir).is_err() {
        return (false, format!("无法创建目录 {bin_dir_str}"));
    }

    let dl = if is_win {
        rg_download_extract_win(&url, &bin_dir_str)
    } else {
        rg_download_extract_unix(&url, &bin_dir_str)
    };
    if !dl.ok {
        return (
            false,
            format!("下载/解压失败：{}。可手动安装：{url}", dl.stderr.trim()),
        );
    }

    // PATH 写入失败不致命
    let path_note = rg_write_path(&home, &bin_dir_str, is_win);
    (true, format!("已安装到 {bin_dir_str}。{path_note}"))
}

/// 步骤：预装 ripgrep（rg）。已装跳过；否则包管理器优先，无包管理器则二进制兜底（写用户 PATH）。
#[tauri::command]
pub async fn lingmiao_init_rg() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        // 1. 已装跳过
        if !crate::platform::detect_path("rg").is_empty() {
            return CmdResult {
                ok: true,
                stdout: "rg 已安装，跳过".into(),
                stderr: String::new(),
            };
        }
        // 2. 包管理器优先
        let (kind, cmds) = rg_pkg_install_command(cfg!(windows));
        for c in &cmds {
            let _ = run_shell_with(c, kind);
            if !crate::platform::detect_path("rg").is_empty() {
                return CmdResult {
                    ok: true,
                    stdout: format!("已通过包管理器安装：{c}"),
                    stderr: String::new(),
                };
            }
        }
        // 3. 二进制兜底
        let (ok, detail) = rg_fallback_binary();
        if ok {
            CmdResult {
                ok: true,
                stdout: detail,
                stderr: String::new(),
            }
        } else {
            CmdResult {
                ok: false,
                stdout: String::new(),
                stderr: detail,
            }
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lingmiao_init_claude() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let (kind, line) = claude_install_command(cfg!(windows));
        run_shell_with(&line, kind)
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：Bun 运行时。aib 自带的 claude-mem 记忆服务 worker 依赖 Bun，缺失时
/// worker 起不来、记忆功能不可用。作为独立步骤单列，便于用户单独触发/排查。
/// 复用 ensure_bun_installed：已装跳过，否则 npm 全局安装；幂等。
#[tauri::command]
pub async fn lingmiao_init_bun() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let (bun_ok, bun_detail) = ensure_bun_installed();
        if !bun_ok {
            // Bun 没装成功，后续依赖修复无从谈起，直接返回失败
            return CmdResult {
                ok: false,
                stdout: String::new(),
                stderr: bun_detail,
            };
        }
        // Bun 就绪后，主动重建/修复 worker 依赖缓存，
        // 解决 zod 缓存损坏导致的会话启动 ENOENT / 记忆管理 program not found
        let (_repaired, repair_detail) = repair_worker_deps();
        CmdResult {
            ok: true,
            stdout: format!("{bun_detail}\n{repair_detail}"),
            stderr: String::new(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：LSP 环境（TypeScript LSP via npm + Python LSP via pipx/pip）
#[tauri::command]
pub async fn lingmiao_init_lsp(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let ts = run_shell("npm install -g typescript-language-server typescript");
        emit(
            &app,
            "lingmiao-init-progress",
            "TypeScript LSP",
            ts.ok,
            if ts.ok { &ts.stdout } else { &ts.stderr },
        );
        // macOS PEP 668 externally-managed 环境下 pip 直装会失败，优先 pipx，回退 pip --user
        let py =
            run_shell("pipx install python-lsp-server || pip install --user python-lsp-server");
        emit(
            &app,
            "lingmiao-init-progress",
            "Python LSP",
            py.ok,
            if py.ok { &py.stdout } else { &py.stderr },
        );
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::is_valid_plugin_name;

    /// 只断言清单非空且含 codex。不断言「不含 happy」——后端没有 HAPPY_ENABLED
    /// 可联动，锁死缺席会让恢复 happy 的 PR 必然 CI 红。
    #[test]
    fn npm_packages_lists_codex() {
        use super::NPM_PACKAGES;
        assert!(NPM_PACKAGES.contains(&"@openai/codex"));
        assert!(!NPM_PACKAGES.is_empty());
    }

    #[test]
    fn test_reject_path_traversal() {
        use super::reject_path_traversal;
        // 含 ".." 段必须被拒绝
        assert!(reject_path_traversal("..", "lingmiaoai"));
        assert!(reject_path_traversal("aib", ".."));
        assert!(reject_path_traversal("..", ".."));
        // 含 "." 段也必须被拒绝
        assert!(reject_path_traversal(".", "lingmiaoai"));
        assert!(reject_path_traversal("aib", "."));
        // 合法段不应被拒绝
        assert!(!reject_path_traversal("aib", "lingmiaoai"));
        assert!(!reject_path_traversal("codex", "openai-codex"));
    }

    #[test]
    fn test_plugin_name_validation() {
        assert!(is_valid_plugin_name("aib@lingmiaoai"));
        assert!(is_valid_plugin_name("claude-hud@claude-hud"));
        assert!(!is_valid_plugin_name("foo; rm -rf /"));
        assert!(!is_valid_plugin_name("a && b"));
        assert!(!is_valid_plugin_name("")); // 空串也非法
        assert!(!is_valid_plugin_name("--help")); // 前导 - 视为非法，防 flag 注入
    }

    #[test]
    fn test_parse_plugin_id() {
        use super::parse_plugin_id;
        assert_eq!(parse_plugin_id("aib@lingmiaoai"), Some(("aib", "lingmiaoai")));
        assert_eq!(parse_plugin_id("codex@openai-codex"), Some(("codex", "openai-codex")));
        assert_eq!(parse_plugin_id("noatsign"), None);
        assert_eq!(parse_plugin_id("@lingmiaoai"), None); // 插件段空
        assert_eq!(parse_plugin_id("aib@"), None);        // 市场段空
        assert_eq!(parse_plugin_id("a@b@c"), None);       // 多个 @ 视为非法
    }

    #[test]
    fn test_merge_plugin_status() {
        let installed = serde_json::json!({
            "plugins": {
                "aib@lingmiaoai": [{ "installPath": "/x/aib/2.4.16", "version": "2.4.16", "lastUpdated": "2026-06-04T09:25:30Z" }]
            }
        });
        let settings = serde_json::json!({
            "enabledPlugins": { "aib@lingmiaoai": true, "codex@openai-codex": false }
        });
        let plugins = super::merge_plugin_status(&installed, &settings);
        let aib = plugins.iter().find(|p| p.name == "aib@lingmiaoai").unwrap();
        assert!(aib.installed && aib.enabled);
        assert_eq!(aib.version, "2.4.16");
        assert!(aib.is_default); // 在 INSTALL_PLUGINS 内
                                 // codex 在 INSTALL_PLUGINS 但不在 installed -> installed=false
        let other = plugins
            .iter()
            .find(|p| p.name == "codex@openai-codex")
            .unwrap();
        assert!(!other.installed && !other.enabled);
    }

    #[test]
    fn test_sweep_orphans_under_scoped() {
        use std::fs;
        let tmp = std::env::temp_dir().join(format!("lingmiao_sweep_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        // cache/m1/p1/v_old/.orphaned_at（孤儿）, cache/m1/p1/v_active（激活、无标记）
        let old = tmp.join("m1").join("p1").join("v_old");
        let active = tmp.join("m1").join("p1").join("v_active");
        let other = tmp.join("m2").join("p2").join("v_old");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&active).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(old.join(".orphaned_at"), b"1").unwrap();
        fs::write(other.join(".orphaned_at"), b"1").unwrap();

        // 作用域限定到 m1/p1：只删 v_old，不碰 v_active 与 m2
        let (removed, failed) = super::sweep_orphans_under(&tmp.join("m1").join("p1"));
        assert_eq!(removed, 1);
        assert!(failed.is_empty());
        assert!(!old.exists());
        assert!(active.exists());
        assert!(other.exists()); // 作用域外未受影响

        // 全局根：清掉剩余 m2 的孤儿
        let (removed2, _) = super::sweep_orphans_under(&tmp);
        assert_eq!(removed2, 1);
        assert!(!other.exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_market_name_validation_reuses_plugin_rule() {
        assert!(is_valid_plugin_name("lingmiaoai"));
        assert!(!is_valid_plugin_name("foo; rm -rf /"));
        assert!(!is_valid_plugin_name("-evil"));
    }

    #[test]
    fn test_step_detail_npm_lists_packages() {
        let d = super::build_step_detail("npm").unwrap();
        assert_eq!(d.key, "npm");
        // claude-code 已移除（改走原生安装），codex 仍在
        assert!(d.items.iter().any(|i| i.name == "@openai/codex"));
        assert!(!d
            .items
            .iter()
            .any(|i| i.name == "@anthropic-ai/claude-code"));
        assert_eq!(d.items.len(), super::NPM_PACKAGES.len());
    }

    #[test]
    fn test_step_detail_bun() {
        let d = super::build_step_detail("bun").unwrap();
        assert_eq!(d.key, "bun");
        assert!(!d.items.is_empty());
        // market 步骤已不再把 claude-mem@thedotmack 列入安装项（记忆服务随 aib 自带）
        let m = super::build_step_detail("market").unwrap();
        assert!(!m
            .items
            .iter()
            .any(|i| i.command.contains("claude-mem@thedotmack")));
    }

    #[test]
    fn test_step_detail_unknown_key() {
        assert!(super::build_step_detail("nope").is_none());
    }

    #[test]
    fn test_inject_token_only_private_source() {
        // 私有源注入 user:token 形式（cnb.cool 要求）
        let u = super::inject_git_token(
            "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git",
            "TOK",
        );
        assert_eq!(
            u,
            "https://token:TOK@cnb.cool/lingmiaoai/lingmiao-marketplace.git"
        );
        // 公开 github 源不动
        let g = super::inject_git_token("https://github.com/anthropics/skills.git", "TOK");
        assert_eq!(g, "https://github.com/anthropics/skills.git");
        // owner/repo 简写不动
        let s = super::inject_git_token("jarrodwatts/claude-hud", "TOK");
        assert_eq!(s, "jarrodwatts/claude-hud");
        // 空 token 不动
        let e = super::inject_git_token("https://cnb.cool/x.git", "");
        assert_eq!(e, "https://cnb.cool/x.git");
    }

    #[test]
    fn test_mask_token_in_detail() {
        let masked = super::mask_token("clone https://TOK@cnb.cool/x.git ok", "TOK");
        assert_eq!(masked, "clone https://<token>@cnb.cool/x.git ok");
        // 空 token 原样返回
        assert_eq!(super::mask_token("nothing", ""), "nothing");
    }

    #[test]
    fn test_git_cleanup_items_per_platform() {
        let unix = super::git_cleanup_items(false);
        assert!(unix[0].command.contains("rm -rf"));
        assert!(unix[0].command.contains("~/.claude/.git"));
        let win = super::git_cleanup_items(true);
        assert!(win[0].command.contains("rmdir"));
        assert!(win[0].command.contains("%USERPROFILE%"));
        assert!(win[1].command.contains("del "));
    }

    #[test]
    fn test_rtk_command_requires_sh() {
        // 有 sh：返回 curl|sh
        let ok = super::rtk_command(true).unwrap();
        assert!(ok.contains("curl -fsSL"));
        assert!(ok.trim_end().ends_with("| sh"));
        // 无 sh：返回错误提示，含 Git for Windows
        let err = super::rtk_command(false).unwrap_err();
        assert!(err.contains("Git for Windows"));
    }

    #[test]
    fn test_claude_install_command_per_platform() {
        // 非 Windows：curl | bash，Default shell
        let (kind, line) = super::claude_install_command(false);
        assert_eq!(kind, super::ShellKind::Default);
        assert!(line.contains("install.sh"));
        assert!(line.contains("| bash"));
        // Windows：irm | iex，PowerShell
        let (kind, line) = super::claude_install_command(true);
        assert_eq!(kind, super::ShellKind::PowerShell);
        assert!(line.contains("install.ps1"));
        assert!(line.contains("iex"));
    }

    #[test]
    fn test_marketplace_add_ok_treats_existing_as_success() {
        let ok = super::CmdResult {
            ok: true,
            stdout: "added".into(),
            stderr: String::new(),
        };
        assert!(super::marketplace_add_ok(&ok));
        // 已存在视为成功
        let exists = super::CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: "marketplace already added".into(),
        };
        assert!(super::marketplace_add_ok(&exists));
        let exists2 = super::CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: "Already exists".into(),
        };
        assert!(super::marketplace_add_ok(&exists2));
        // 真失败仍为 false
        let fail = super::CmdResult {
            ok: false,
            stdout: String::new(),
            stderr: "network error".into(),
        };
        assert!(!super::marketplace_add_ok(&fail));
    }

    #[test]
    fn test_marketplace_url_for_known_and_unknown() {
        assert_eq!(
            super::marketplace_url_for("lingmiaoai"),
            Some("https://cnb.cool/lingmiaoai/lingmiao-marketplace.git")
        );
        assert_eq!(super::marketplace_url_for("nonexistent"), None);
    }

    #[test]
    fn test_sync_summary_record() {
        let mut s = super::SyncSummary::default();
        s.record(true, "市场 a");
        s.record(false, "市场 b");
        s.record(true, "安装 c");
        assert_eq!(s.total, 3);
        assert_eq!(s.ok, 2);
        assert_eq!(s.failed, 1);
        assert_eq!(s.failures, vec!["市场 b".to_string()]);
    }

    #[test]
    fn test_disable_already_satisfied() {
        assert!(super::disable_already_satisfied("Plugin not found"));
        assert!(super::disable_already_satisfied("error: already disabled"));
        assert!(super::disable_already_satisfied("Plugin is not installed"));
        assert!(super::disable_already_satisfied("No such plugin: x"));
        // 真实失败不应被误判为成功
        assert!(!super::disable_already_satisfied("network timeout"));
        assert!(!super::disable_already_satisfied(""));
    }

    #[test]
    fn test_legacy_cleanup_satisfied_reuses_disable_rule() {
        // 不存在视为满足
        assert!(super::legacy_cleanup_satisfied("Plugin is not installed"));
        assert!(super::legacy_cleanup_satisfied("error: not found"));
        // 真实失败不满足
        assert!(!super::legacy_cleanup_satisfied("network timeout"));
    }

    #[test]
    fn test_find_orphan_dirs() {
        use std::fs;
        // 构造临时缓存树：cache/{market}/{plugin}/{version}/[.orphaned_at]
        let root = std::env::temp_dir().join(format!("lingmiao_orphan_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let mk = |market: &str, plugin: &str, version: &str, orphan: bool| {
            let dir = root.join(market).join(plugin).join(version);
            fs::create_dir_all(&dir).unwrap();
            if orphan {
                fs::write(dir.join(".orphaned_at"), "1780565130063").unwrap();
            }
            dir
        };
        // aib：2.4.15 孤儿、2.4.16 当前
        let orphan_old = mk("lingmiaoai", "aib", "2.4.15", true);
        mk("lingmiaoai", "aib", "2.4.16", false);
        // 另一个市场的孤儿
        let orphan_other = mk("thedotmack", "claude-mem", "13.3.0", true);
        mk("thedotmack", "claude-mem", "14.0.0", false);

        let found = super::find_orphan_dirs(&root);
        assert_eq!(found.len(), 2, "应只找到 2 个带 .orphaned_at 的目录");
        assert!(found.contains(&orphan_old));
        assert!(found.contains(&orphan_other));
        // 结果有序，确定性
        let mut sorted = found.clone();
        sorted.sort();
        assert_eq!(found, sorted);

        // sweep 应删掉这 2 个、不碰当前版本
        let (removed, failed) = super::sweep_orphans_under(&root);
        assert_eq!(removed, 2);
        assert!(failed.is_empty());
        assert!(!orphan_old.exists());
        assert!(
            root.join("lingmiaoai/aib/2.4.16").exists(),
            "当前版本不应被删"
        );
        assert!(root.join("thedotmack/claude-mem/14.0.0").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_find_orphan_dirs_missing_root() {
        // 缓存根不存在时返回空，不 panic
        let nope = std::env::temp_dir().join("lingmiao_no_such_cache_xyz_123");
        let _ = std::fs::remove_dir_all(&nope);
        assert!(super::find_orphan_dirs(&nope).is_empty());
    }

    #[test]
    fn test_step_detail_claude_native_install() {
        let d = super::build_step_detail("claude").unwrap();
        assert_eq!(d.key, "claude");
        assert_eq!(d.items.len(), 1);
        // 命令随当前编译平台分叉
        let expected = super::claude_install_command(cfg!(windows)).1;
        assert_eq!(d.items[0].command, expected);
    }

    #[test]
    fn test_npm_packages_excludes_claude_code() {
        // claude 改走原生安装，不应再出现在 npm 列表
        assert!(!super::NPM_PACKAGES.contains(&"@anthropic-ai/claude-code"));
        assert!(super::NPM_PACKAGES.contains(&"@openai/codex"));
    }

    #[test]
    fn test_rg_pkg_command_per_platform() {
        // mac: 单条 brew
        let (kind, cmds) = super::rg_pkg_install_command(false);
        assert_eq!(kind, super::ShellKind::Default);
        assert_eq!(cmds, vec!["brew install ripgrep".to_string()]);

        // win: winget 在前，scoop 兜底在后
        let (kind, cmds) = super::rg_pkg_install_command(true);
        assert_eq!(kind, super::ShellKind::Default);
        assert_eq!(cmds.len(), 2);
        assert!(cmds[0].contains("winget install"));
        assert!(cmds[0].contains("BurntSushi.ripgrep"));
        assert!(cmds[1].contains("scoop install ripgrep"));
    }

    #[test]
    fn test_rg_release_asset_per_platform_arch() {
        // mac Apple Silicon
        let (url, kind) = super::rg_release_asset(false, "arm64").unwrap();
        assert!(url.contains("14.1.1"));
        assert!(url.ends_with("ripgrep-14.1.1-aarch64-apple-darwin.tar.gz"));
        assert_eq!(kind, super::ArchiveKind::TarGz);

        // mac Intel
        let (url, kind) = super::rg_release_asset(false, "x86_64").unwrap();
        assert!(url.ends_with("ripgrep-14.1.1-x86_64-apple-darwin.tar.gz"));
        assert_eq!(kind, super::ArchiveKind::TarGz);

        // win x64
        let (url, kind) = super::rg_release_asset(true, "x86_64").unwrap();
        assert!(url.ends_with("ripgrep-14.1.1-x86_64-pc-windows-msvc.zip"));
        assert_eq!(kind, super::ArchiveKind::Zip);

        // win arm64 不支持 → None
        assert!(super::rg_release_asset(true, "arm64").is_none());
    }

    #[test]
    fn test_rg_bin_dir_per_platform() {
        let home = std::path::Path::new("/home/u");
        // mac: ~/.local/bin
        let d = super::rg_bin_dir(home, false);
        assert!(d.ends_with(".local/bin"));
        // win: ~/.lingmiao/bin
        let d = super::rg_bin_dir(home, true);
        assert!(d.ends_with(".lingmiao/bin"));
    }

    #[test]
    fn test_rg_shell_rc_selection() {
        let home = std::path::Path::new("/home/u");
        assert!(super::rg_shell_rc("/bin/zsh", home).ends_with(".zshrc"));
        assert!(super::rg_shell_rc("/usr/bin/bash", home).ends_with(".bashrc"));
        // 未知 shell 回退 .profile
        assert!(super::rg_shell_rc("/usr/bin/fish", home).ends_with(".profile"));
    }

    #[test]
    fn test_rg_path_export_line_and_idempotency() {
        let line = super::rg_path_export_line("/home/u/.local/bin");
        assert!(line.contains("/home/u/.local/bin"));
        assert!(line.contains("# added by lingmiao"));

        // 已含该行 → 不需再写
        let existing = format!("export A=1\n{line}\n");
        assert!(!super::rg_rc_needs_line(&existing, &line));
        // 不含 → 需要写
        assert!(super::rg_rc_needs_line("export A=1\n", &line));
    }

    #[test]
    fn rg_rc_line_is_idempotent_against_legacy_marker() {
        let line = super::rg_path_export_line("/home/u/.local/bin");
        assert!(line.contains("# added by lingmiao"));
        // 老用户 rc 里是旧标记行:PATH 已生效,重复追加只会污染 rc
        let legacy_rc = "export PATH=\"/home/u/.local/bin:$PATH\" # added by nezha\n";
        assert!(!super::rg_rc_needs_line(legacy_rc, &line));
        assert!(super::rg_rc_needs_line("", &line));
    }

    #[test]
    fn test_step_detail_rg() {
        let d = super::build_step_detail("rg").unwrap();
        assert_eq!(d.key, "rg");
        // 预览须含包管理器命令与兜底说明
        let all: String = d.items.iter().map(|i| i.command.clone()).collect();
        assert!(all.contains("ripgrep") || all.contains("rg"));
        assert!(!d.items.is_empty());
    }

    #[test]
    fn test_ui_ux_pro_max_cleanup_satisfied() {
        // ui-ux-pro-max 已从 MARKETPLACES 和 INSTALL_PLUGINS 中移除
        assert!(!super::MARKETPLACES.iter().any(|(name, _)| *name == "ui-ux-pro-max-skill"));
        assert!(!super::INSTALL_PLUGINS.contains(&"ui-ux-pro-max@ui-ux-pro-max-skill"));
        // acemcp-node 已从 NPM_PACKAGES 中移除
        assert!(!super::NPM_PACKAGES.contains(&"acemcp-node"));
        // legacy_cleanup_satisfied 幂等判定：本就不存在视为成功
        assert!(super::legacy_cleanup_satisfied("Plugin is not installed"));
        assert!(super::legacy_cleanup_satisfied("error: not found"));
        assert!(!super::legacy_cleanup_satisfied("network timeout"));
    }

    #[test]
    fn test_frontend_design_delisted_but_market_kept() {
        // frontend-design 已从 INSTALL_PLUGINS 下架：不再自动安装、不再在市场面板展示
        assert!(!super::INSTALL_PLUGINS.contains(&"frontend-design@claude-plugins-official"));
        // claude-plugins-official 市场须保留——仍托管 pyright-lsp / typescript-lsp
        assert!(super::MARKETPLACES.iter().any(|(name, _)| *name == "claude-plugins-official"));
        assert!(super::INSTALL_PLUGINS.contains(&"pyright-lsp@claude-plugins-official"));
        assert!(super::INSTALL_PLUGINS.contains(&"typescript-lsp@claude-plugins-official"));
    }
}
