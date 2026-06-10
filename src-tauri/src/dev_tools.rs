use std::net::TcpStream;
use std::time::Duration;

const ACEMCP_PORT: u16 = 34988;
const CLAUDE_MEM_PORT: u16 = 37777;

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

#[tauri::command]
pub async fn ensure_claude_mem_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let url = format!("http://127.0.0.1:{CLAUDE_MEM_PORT}");
        if port_in_use(CLAUDE_MEM_PORT) {
            return Ok(ServiceStatus {
                running: true,
                port: CLAUDE_MEM_PORT,
                url,
                message: "已在运行".into(),
            });
        }
        // 定位 claude-mem 插件缓存里最新版本的 worker-cli.js，用 bun(优先)/node 跑 stop+start
        let cli = locate_claude_mem_cli()?;
        let runner = if which_ok("bun") { "bun" } else { "node" };
        // 先 stop 再 start，避免 restart 超时（照搬插件 claudeMemService.restartWorker）
        let _ = run_shell_wait(&format!("{runner} \"{}\" stop", cli.display()), 10);
        let start = run_shell_wait(&format!("{runner} \"{}\" start", cli.display()), 30);
        if !start {
            return Ok(ServiceStatus {
                running: false,
                port: CLAUDE_MEM_PORT,
                url,
                message: "worker 启动失败".into(),
            });
        }
        let running = wait_port(CLAUDE_MEM_PORT, 20);
        Ok(ServiceStatus {
            running,
            port: CLAUDE_MEM_PORT,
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

/// 找 ~/.claude/plugins/cache/thedotmack/claude-mem/<最新版本>/scripts/worker-cli.js
fn locate_claude_mem_cli() -> Result<std::path::PathBuf, String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let base = home
        .join(".claude")
        .join("plugins")
        .join("cache")
        .join("thedotmack")
        .join("claude-mem");
    if !base.exists() {
        return Err("未安装 claude-mem 插件，请先在「环境初始化」执行插件市场同步".into());
    }
    let mut versions: Vec<_> = std::fs::read_dir(&base)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .collect();
    versions.sort(); // 字典序，取末位作"最新"（与插件 versions[length-1] 一致）
    let latest = versions.last().ok_or("claude-mem 无版本目录")?;
    let cli = latest.join("scripts").join("worker-cli.js");
    if !cli.exists() {
        return Err(format!("未找到 worker-cli.js: {}", cli.display()));
    }
    Ok(cli)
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
