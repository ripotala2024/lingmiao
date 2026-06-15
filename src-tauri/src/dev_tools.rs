use std::net::TcpStream;
use std::time::Duration;

const ACEMCP_PORT: u16 = 34988;

/// 从 settings.json 的 CLAUDE_MEM_WORKER_PORT 解析端口（支持字符串/数字两种 JSON 形态）。
fn parse_port_from_settings(v: &serde_json::Value) -> Option<u16> {
    let p = v.get("CLAUDE_MEM_WORKER_PORT")?;
    if let Some(s) = p.as_str() {
        s.parse::<u16>().ok()
    } else {
        p.as_u64().and_then(|n| u16::try_from(n).ok())
    }
}

/// 无 settings 时的端口回退：与 worker 默认值一致（37777）。
fn claude_mem_port_fallback() -> u16 {
    37777
}

/// 解析 aib 自带 claude-mem worker 端口：
/// 1) 优先读 ~/.claude-mem/settings.json 的 CLAUDE_MEM_WORKER_PORT
/// 2) 缺失/解析失败时回退 37777（worker DEFAULTS.CLAUDE_MEM_WORKER_PORT）
fn claude_mem_port() -> u16 {
    if let Some(home) = crate::platform::home_dir() {
        let path = home.join(".claude-mem").join("settings.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(port) = parse_port_from_settings(&v) {
                    return port;
                }
            }
        }
    }
    claude_mem_port_fallback()
}

fn port_in_use(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(300),
    )
    .is_ok()
}

/// 从缓存的 commonConfigs 读 acemcp.baseUrl / acemcp.token
fn read_acemcp_credentials() -> Result<(String, String), String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let path = home.join(".lingmiao").join("common_configs.json");
    if !path.exists() {
        return Err("未找到 common_configs.json，请先在「灵妙账号」页验证并拉取".into());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let acemcp = v.get("acemcp").ok_or("commonConfigs 缺少 acemcp")?;
    let base_url = acemcp
        .get("baseUrl")
        .and_then(|x| x.as_str())
        .ok_or("缺少 acemcp.baseUrl")?;
    let token = acemcp
        .get("token")
        .and_then(|x| x.as_str())
        .ok_or("缺少 acemcp.token")?;
    Ok((base_url.to_string(), token.to_string()))
}

fn write_acemcp_settings(base_url: &str, token: &str) -> Result<(), String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let dir = home.join(".acemcp");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let toml = acemcp_toml(base_url, token);
    crate::storage::atomic_write(&dir.join("settings.toml"), &toml)
}

/// 读当前 acemcp 凭证，缺失时返回空串（用于刷新前后比对，不报错）。
/// pub(crate)：供 common_config 编排取「刷新前/后」基线。
pub(crate) fn current_acemcp_credentials() -> (String, String) {
    read_acemcp_credentials().unwrap_or_default()
}

/// acemcp 凭证(baseUrl, token)是否变化。
fn acemcp_creds_changed(old: &(String, String), new: &(String, String)) -> bool {
    old != new
}

/// 与插件 acemcpSetup.ts 的 TOML_CONFIG 完全一致
fn acemcp_toml(base_url: &str, token: &str) -> String {
    const TEXT_EXTENSIONS: &[&str] = &[
        ".py", ".js", ".ts", ".jsx", ".tsx", ".java", ".go", ".rs", ".cpp", ".c", ".h",
        ".hpp", ".cs", ".rb", ".php", ".md", ".txt", ".json", ".yaml", ".yml", ".toml",
        ".xml", ".html", ".css", ".scss", ".sql", ".sh", ".bash",
    ];
    const EXCLUDE_PATTERNS: &[&str] = &[
        ".venv", "venv", ".env", "env", "node_modules", ".git", ".svn", ".hg", "__pycache__",
        ".pytest_cache", ".mypy_cache", ".tox", ".eggs", "*.egg-info", "dist", "build", ".idea",
        ".vscode", ".DS_Store", "*.pyc", "*.pyo", "*.pyd", ".Python", "pip-log.txt",
        "pip-delete-this-directory.txt", ".coverage", "htmlcov", ".gradle", "target", "bin", "obj",
    ];
    let join = |arr: &[&str]| {
        arr.iter()
            .map(|s| format!("\"{s}\""))
            .collect::<Vec<_>>()
            .join(", ")
    };
    format!(
        "BATCH_SIZE = 10\nMAX_LINES_PER_BLOB = 800\nBASE_URL = \"{base_url}\"\nTOKEN = \"{token}\"\nTEXT_EXTENSIONS = [{}]\nEXCLUDE_PATTERNS = [{}]\n",
        join(TEXT_EXTENSIONS),
        join(EXCLUDE_PATTERNS),
    )
}

use std::process::{Command, Stdio};

#[derive(serde::Serialize)]
pub struct ServiceStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub message: String,
}

fn spawn_background(cmd_line: &str) -> Result<(), String> {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 构造按端口杀监听进程的 shell 命令（跨平台，便于单测）。
fn kill_port_cmd(port: u16) -> String {
    #[cfg(not(windows))]
    {
        format!("lsof -ti tcp:{port} -sTCP:LISTEN | xargs -r kill")
    }
    #[cfg(windows)]
    {
        format!("for /f \"tokens=5\" %a in ('netstat -ano ^| findstr :{port} ^| findstr LISTENING') do taskkill /F /PID %a")
    }
}

/// 杀掉监听指定端口的进程。失败返回 Err，调用方自行决定是否容错。
fn kill_port(port: u16) -> Result<(), String> {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(kill_port_cmd(port))
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|_| ()).map_err(|e| e.to_string())
}

fn wait_port(port: u16, attempts: u32) -> bool {
    for _ in 0..attempts {
        if port_in_use(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    false
}

#[tauri::command]
pub async fn ensure_acemcp_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let url = format!("http://127.0.0.1:{ACEMCP_PORT}");
        if port_in_use(ACEMCP_PORT) {
            return Ok(ServiceStatus {
                running: true,
                port: ACEMCP_PORT,
                url,
                message: "已在运行".into(),
            });
        }
        let (base_url, token) = read_acemcp_credentials()?;
        write_acemcp_settings(&base_url, &token)?;
        spawn_background(&format!("npx acemcp-node --web-port {ACEMCP_PORT}"))?;
        let running = wait_port(ACEMCP_PORT, 20);
        Ok(ServiceStatus {
            running,
            port: ACEMCP_PORT,
            url,
            message: if running {
                "启动成功".into()
            } else {
                "启动超时，请检查".into()
            },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 当 acemcp 正在运行且凭证已变化时，热重启使新凭证生效。
/// - 端口未在运行：不主动启动（保持按需语义），仅在凭证有效时刷新 settings.toml。
/// - 凭证无变化：不打断正在运行的进程。
/// 返回 Ok(true) 表示执行了重启，Ok(false) 表示未重启。
pub(crate) fn reload_acemcp_if_running(
    old: &(String, String),
    new_base_url: &str,
    new_token: &str,
) -> Result<bool, String> {
    let new = (new_base_url.to_string(), new_token.to_string());
    if !acemcp_creds_changed(old, &new) {
        return Ok(false);
    }
    // 凭证已变：始终把新值写入 settings.toml（下次启动也能用上）
    write_acemcp_settings(new_base_url, new_token)?;
    if !port_in_use(ACEMCP_PORT) {
        return Ok(false); // 本来没跑，不主动起
    }
    kill_port(ACEMCP_PORT)?;
    spawn_background(&format!("npx acemcp-node --web-port {ACEMCP_PORT}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn ensure_claude_mem_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let port = claude_mem_port();
        let url = format!("http://127.0.0.1:{port}");
        if port_in_use(port) {
            return Ok(ServiceStatus {
                running: true,
                port,
                url,
                message: "已在运行".into(),
            });
        }
        // 定位 aib 自带 claude-mem 的 worker-cli.js，用 bun(优先)/node 跑 stop+start
        let cli = locate_claude_mem_cli()?;
        let runner = if which_ok("bun") { "bun" } else { "node" };
        // 先 stop 再 start，避免 restart 超时（照搬插件 claudeMemService.restartWorker）
        let _ = run_shell_wait(&format!("{runner} \"{}\" stop", cli.display()), 10);
        let start = run_shell_wait(&format!("{runner} \"{}\" start", cli.display()), 30);
        if !start {
            return Ok(ServiceStatus {
                running: false,
                port,
                url,
                message: "worker 启动失败".into(),
            });
        }
        let running = wait_port(port, 20);
        Ok(ServiceStatus {
            running,
            port,
            url,
            message: if running {
                "启动成功".into()
            } else {
                "启动超时，请检查".into()
            },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 在给定 aib 缓存根目录下定位最新版本的 worker-cli.js。
/// 结构：<aib_cache_root>/<version>/mcp/claude-mem/scripts/worker-cli.js
fn locate_worker_cli_in(aib_cache_root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !aib_cache_root.exists() {
        return Err("未检测到 aib 插件，记忆服务随 aib 自带，请确认 aib 已安装".into());
    }
    let mut versions: Vec<_> = std::fs::read_dir(aib_cache_root)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .collect();
    versions.sort(); // 字典序末位 = 最新版本（与原 thedotmack 逻辑一致）
    let latest = versions.last().ok_or("aib 缓存无版本目录")?;
    let cli = latest
        .join("mcp")
        .join("claude-mem")
        .join("scripts")
        .join("worker-cli.js");
    if !cli.exists() {
        return Err(format!(
            "未找到 aib 自带记忆服务的 worker-cli.js: {}",
            cli.display()
        ));
    }
    Ok(cli)
}

/// 定位 ~/.claude/plugins/cache/lingmiaoai/aib/<最新版本>/mcp/claude-mem/scripts/worker-cli.js
fn locate_claude_mem_cli() -> Result<std::path::PathBuf, String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let aib_cache_root = home
        .join(".claude")
        .join("plugins")
        .join("cache")
        .join("lingmiaoai")
        .join("aib");
    locate_worker_cli_in(&aib_cache_root)
}

/// 检测某命令是否可用（PATH 内）
fn which_ok(bin: &str) -> bool {
    let probe = if cfg!(windows) {
        format!("where {bin}")
    } else {
        format!("command -v {bin}")
    };
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(&probe)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// 同步执行一条命令并等待完成（受 timeout_secs 限制由调用方语义保证；这里阻塞等 output）
fn run_shell_wait(cmd_line: &str, _timeout_secs: u64) -> bool {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_acemcp_creds_changed() {
        let a = ("https://a".to_string(), "tok1".to_string());
        let b = ("https://a".to_string(), "tok2".to_string());
        let c = ("https://a".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &b)); // token 变
        assert!(!acemcp_creds_changed(&a, &c)); // 完全相同
        let d = ("https://x".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &d)); // baseUrl 变
    }

    #[test]
    fn test_kill_port_cmd() {
        let cmd = kill_port_cmd(34988);
        #[cfg(not(windows))]
        assert_eq!(cmd, "lsof -ti tcp:34988 -sTCP:LISTEN | xargs -r kill");
        #[cfg(windows)]
        assert!(cmd.contains("34988") && cmd.contains("taskkill"));
    }

    #[test]
    fn test_port_fallback_default() {
        // 无 settings 时回退 37777，与 worker DEFAULTS 一致
        assert_eq!(claude_mem_port_fallback(), 37777);
    }

    #[test]
    fn test_port_from_settings_json() {
        let json = serde_json::json!({ "CLAUDE_MEM_WORKER_PORT": "37701" });
        assert_eq!(parse_port_from_settings(&json), Some(37701));
        // 数字型也接受
        let json2 = serde_json::json!({ "CLAUDE_MEM_WORKER_PORT": 37705 });
        assert_eq!(parse_port_from_settings(&json2), Some(37705));
        // 缺失 -> None
        let json3 = serde_json::json!({ "OTHER": "x" });
        assert_eq!(parse_port_from_settings(&json3), None);
    }

    #[test]
    fn test_locate_worker_cli_in_aib_cache() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("lingmiao_aib_cli_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        // 构造 aib 缓存树：<root>/<version>/mcp/claude-mem/scripts/worker-cli.js
        let v2417 = root.join("2.4.17").join("mcp").join("claude-mem").join("scripts");
        let v2418 = root.join("2.4.18").join("mcp").join("claude-mem").join("scripts");
        fs::create_dir_all(&v2417).unwrap();
        fs::create_dir_all(&v2418).unwrap();
        fs::write(v2417.join("worker-cli.js"), "// old").unwrap();
        fs::write(v2418.join("worker-cli.js"), "// new").unwrap();

        // 取字典序末位（最新版本 2.4.18）
        let cli = locate_worker_cli_in(&root).unwrap();
        assert_eq!(cli, v2418.join("worker-cli.js"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_locate_worker_cli_missing() {
        let nope = std::env::temp_dir().join("lingmiao_no_aib_xyz_987");
        let _ = std::fs::remove_dir_all(&nope);
        assert!(locate_worker_cli_in(&nope).is_err());
    }
}
