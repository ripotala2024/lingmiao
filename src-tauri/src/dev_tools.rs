use std::net::TcpStream;
use std::time::Duration;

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

use std::process::{Command, Stdio};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub message: String,
    /// 当前监听端口的 worker 进程指向的 aib 版本（无法探测时为 None）
    pub version: Option<String>,
    /// 缓存里可用的最新 aib 版本（无 aib 缓存时为 None）
    pub latest_version: Option<String>,
    /// 运行版本落后于缓存最新版（版本任一未知时为 false）
    pub stale: bool,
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

/// 停旧 worker，再直接 spawn worker-service.cjs --daemon 拉起最新版，返回端口是否就绪。
/// 阻塞，须在 spawn_blocking 内调用。
///
/// worker-service.cjs 既是常驻服务也是 CLI：`stop` 停旧进程、`--daemon` 拉起后台服务，
/// 均由同一文件承载（aib 新版已无独立 worker-cli.js）。
fn stop_start_worker() -> Result<bool, String> {
    let svc = locate_claude_mem_cli()?;
    let runner = if which_ok("bun") { "bun" } else { "node" };
    // 先 stop 停掉旧进程（worker-service.cjs 的 stop 子命令可用）
    let _ = run_shell_wait(&format!("{runner} \"{}\" stop", svc.display()), 10);
    // 直接后台 spawn daemon（不等其退出），随后轮询端口确认就绪
    spawn_worker_daemon(runner, &svc)?;
    Ok(wait_port(claude_mem_port(), 20))
}

/// 后台启动 worker-service.cjs --daemon，进程与父进程解耦（不等待、不继承 stdio）。
///
/// Windows 上必须经 `cmd /C` 启动 runner：`npm install -g bun` 装出的 bun 是
/// `bun.cmd`（批处理垫片）而非 `bun.exe`，而 Rust 的 `Command::new("bun")` 只解析
/// PATHEXT 里的可执行、不会执行 `.cmd`（会报 program not found）。`which_ok` 用的是
/// `cmd /C where bun` 能命中 `.cmd`，二者行为不一致正是「点了 Bun 初始化、worker
/// 却仍 program not found」的根因。走 `cmd /C` 让 shell 按 PATHEXT 解析 .cmd/.exe。
fn spawn_worker_daemon(runner: &str, svc: &std::path::Path) -> Result<(), String> {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.arg("/C")
            .arg(runner)
            .arg(svc)
            .arg("--daemon");
        c
    } else {
        let mut c = Command::new(runner);
        c.arg(svc).arg("--daemon");
        c
    };
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 组装当前状态快照（运行态 + 版本信息），复用于各命令返回。
fn build_status(running: bool, message: String) -> ServiceStatus {
    let port = claude_mem_port();
    let version = if running { worker_running_version() } else { None };
    let latest = latest_cache_version();
    let stale = is_stale(version.as_deref(), latest.as_deref());
    ServiceStatus {
        running,
        port,
        url: format!("http://127.0.0.1:{port}"),
        message,
        version,
        latest_version: latest,
        stale,
    }
}

#[tauri::command]
pub async fn ensure_claude_mem_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let port = claude_mem_port();
        if port_in_use(port) {
            // 端口占用不等于版本正确：校验运行版本，落后则强制重启到最新版
            let running_ver = worker_running_version();
            let latest_ver = latest_cache_version();
            if is_stale(running_ver.as_deref(), latest_ver.as_deref()) {
                let ok = stop_start_worker()?;
                let msg = if ok {
                    format!(
                        "已从旧版 {} 重启到最新版 {}",
                        running_ver.as_deref().unwrap_or("?"),
                        latest_ver.as_deref().unwrap_or("?")
                    )
                } else {
                    "版本落后，重启到最新版失败".into()
                };
                return Ok(build_status(ok || port_in_use(port), msg));
            }
            return Ok(build_status(true, "已在运行".into()));
        }
        // 未运行：直接 stop+start 拉起最新版
        let ok = stop_start_worker()?;
        let msg = if ok {
            "启动成功".into()
        } else {
            "启动超时，请检查".into()
        };
        Ok(build_status(ok, msg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 手动重启：无条件 stop→start 到最新缓存版本（记忆管理页"重启服务"按钮）。
#[tauri::command]
pub async fn restart_claude_mem() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let ok = stop_start_worker()?;
        let msg = if ok {
            "重启成功".into()
        } else {
            "重启失败或启动超时，请检查".into()
        };
        Ok(build_status(ok, msg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 只读状态：查端口 + 版本，不触发启动（供页面显示当前版本 / 是否落后）。
#[tauri::command]
pub async fn claude_mem_status() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let running = port_in_use(claude_mem_port());
        let msg = if running { "运行中".into() } else { "未运行".into() };
        Ok::<ServiceStatus, String>(build_status(running, msg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 供其它模块（如设置页更新 aib 后）联动调用的重启入口。返回人类可读结果串。
pub fn restart_worker_blocking() -> String {
    match stop_start_worker() {
        Ok(true) => {
            let ver = worker_running_version();
            format!("记忆服务已重启到 {}", ver.as_deref().unwrap_or("最新版"))
        }
        Ok(false) => "记忆服务重启失败或启动超时".into(),
        Err(e) => format!("记忆服务重启出错: {e}"),
    }
}

/// 语义化版本排序键：把 "2.4.35" 解析成 [2,4,35] 供数值比较。
/// 非数字段按 0 处理，保证 2.4.9 < 2.4.35（字典序会反过来，是历史 bug）。
fn version_key(name: &str) -> Vec<u64> {
    name.split('.')
        .map(|seg| seg.parse::<u64>().unwrap_or(0))
        .collect()
}

/// 在给定 aib 缓存根目录下取最新版本目录名（语义化版本最大者）。无版本目录时返回 None。
fn latest_version_in(aib_cache_root: &std::path::Path) -> Option<String> {
    std::fs::read_dir(aib_cache_root)
        .ok()?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().map(|s| s.to_string()))
        .max_by(|a, b| version_key(a).cmp(&version_key(b)))
}

/// 缓存里 aib 的最新版本号（用于与运行中 worker 版本比对）。
fn latest_cache_version() -> Option<String> {
    latest_version_in(&aib_cache_root_path()?)
}

/// aib 缓存根目录 ~/.claude/plugins/cache/lingmiaoai/aib。
fn aib_cache_root_path() -> Option<std::path::PathBuf> {
    crate::platform::home_dir().map(|h| {
        h.join(".claude")
            .join("plugins")
            .join("cache")
            .join("lingmiaoai")
            .join("aib")
    })
}

/// 从 ~/.claude-mem/worker.pid 读取 worker 进程 pid。
fn worker_pid() -> Option<u32> {
    let home = crate::platform::home_dir()?;
    let raw = std::fs::read_to_string(home.join(".claude-mem").join("worker.pid")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    v.get("pid").and_then(|p| p.as_u64()).map(|n| n as u32)
}

/// 探测当前监听端口的 worker 进程指向的 aib 版本。
/// 走 worker.pid → `ps` 反查命令行 → 正则提取 `aib/<version>` 段。
/// 无 pid / 进程已死 / 非 aib 缓存路径时返回 None。
fn worker_running_version() -> Option<String> {
    let pid = worker_pid()?;
    // 非 windows 用 ps 读命令行；windows 侧 claude-mem 场景暂不支持版本探测
    if cfg!(windows) {
        return None;
    }
    let out = Command::new("ps")
        .arg("-o")
        .arg("command=")
        .arg("-p")
        .arg(pid.to_string())
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let cmdline = String::from_utf8_lossy(&out.stdout);
    extract_aib_version(&cmdline)
}

/// 从进程命令行里提取 `.../lingmiaoai/aib/<version>/...` 的版本段。
fn extract_aib_version(cmdline: &str) -> Option<String> {
    let marker = "lingmiaoai/aib/";
    let idx = cmdline.find(marker)? + marker.len();
    let rest = &cmdline[idx..];
    let ver: String = rest
        .chars()
        .take_while(|c| *c != '/' && !c.is_whitespace())
        .collect();
    if ver.is_empty() {
        None
    } else {
        Some(ver)
    }
}

/// 运行版本落后于缓存最新版判定：两者都已知且不相等才算 stale。
fn is_stale(running: Option<&str>, latest: Option<&str>) -> bool {
    match (running, latest) {
        (Some(r), Some(l)) => r != l,
        _ => false,
    }
}

/// 在给定 aib 缓存根目录下定位最新版本的 worker-service.cjs。
/// 结构：<aib_cache_root>/<version>/mcp/claude-mem/scripts/worker-service.cjs
///
/// 为什么找 worker-service.cjs 而非旧的 worker-cli.js：aib 新版（≥2.4.4x）已移除
/// worker-cli.js，scripts 目录只剩 worker-service.cjs——它同时是常驻服务与 CLI 入口，
/// 支持 status / stop / start / restart / --daemon 子命令。继续找 worker-cli.js 会在
/// 定位阶段直接失败，导致记忆管理页报红、"重启服务"无效（服务其实在正常运行）。
fn locate_worker_cli_in(aib_cache_root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !aib_cache_root.exists() {
        return Err("未检测到 aib 插件，记忆服务随 aib 自带，请确认 aib 已安装".into());
    }
    // 语义化版本最大者 = 最新版本（字典序会误判 2.4.9 > 2.4.35，故按数值段比较）
    let latest = std::fs::read_dir(aib_cache_root)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .max_by(|a, b| {
            let ka = a.file_name().and_then(|n| n.to_str()).map(version_key).unwrap_or_default();
            let kb = b.file_name().and_then(|n| n.to_str()).map(version_key).unwrap_or_default();
            ka.cmp(&kb)
        })
        .ok_or("aib 缓存无版本目录")?;
    let cli = latest
        .join("mcp")
        .join("claude-mem")
        .join("scripts")
        .join("worker-service.cjs");
    if !cli.exists() {
        return Err(format!(
            "未找到 aib 自带记忆服务的 worker-service.cjs: {}",
            cli.display()
        ));
    }
    Ok(cli)
}

/// 定位 ~/.claude/plugins/cache/lingmiaoai/aib/<最新版本>/mcp/claude-mem/scripts/worker-service.cjs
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
        // 构造 aib 缓存树：<root>/<version>/mcp/claude-mem/scripts/worker-service.cjs
        let v2417 = root.join("2.4.17").join("mcp").join("claude-mem").join("scripts");
        let v2418 = root.join("2.4.18").join("mcp").join("claude-mem").join("scripts");
        fs::create_dir_all(&v2417).unwrap();
        fs::create_dir_all(&v2418).unwrap();
        fs::write(v2417.join("worker-service.cjs"), "// old").unwrap();
        fs::write(v2418.join("worker-service.cjs"), "// new").unwrap();

        // 取语义化最大版本（2.4.18）
        let cli = locate_worker_cli_in(&root).unwrap();
        assert_eq!(cli, v2418.join("worker-service.cjs"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_locate_worker_cli_missing() {
        let nope = std::env::temp_dir().join("lingmiao_no_aib_xyz_987");
        let _ = std::fs::remove_dir_all(&nope);
        assert!(locate_worker_cli_in(&nope).is_err());
    }

    #[test]
    fn test_locate_rejects_legacy_worker_cli_js() {
        // 回归防线：aib 已移除 worker-cli.js。只有旧文件名时必须判为「未找到」，
        // 不能再命中 worker-cli.js（否则记忆管理页会重现报红 + 重启无效）。
        use std::fs;
        let root = std::env::temp_dir().join(format!("lingmiao_legacy_cli_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let scripts = root.join("2.4.45").join("mcp").join("claude-mem").join("scripts");
        fs::create_dir_all(&scripts).unwrap();
        fs::write(scripts.join("worker-cli.js"), "// legacy").unwrap();
        assert!(locate_worker_cli_in(&root).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_extract_aib_version() {
        // 真实进程命令行形态
        let line = "/Users/x/.bun/bin/bun /Users/x/.claude/plugins/cache/lingmiaoai/aib/2.4.29/mcp/claude-mem/scripts/worker-service.cjs --daemon";
        assert_eq!(extract_aib_version(line).as_deref(), Some("2.4.29"));
        // 末尾无斜杠（路径截断）也能取到
        let line2 = "node /a/lingmiaoai/aib/2.4.35";
        assert_eq!(extract_aib_version(line2).as_deref(), Some("2.4.35"));
        // 不含 marker → None
        assert_eq!(extract_aib_version("node /some/other/path"), None);
    }

    #[test]
    fn test_is_stale() {
        // 版本不同 → 落后
        assert!(is_stale(Some("2.4.29"), Some("2.4.35")));
        // 版本相同 → 不落后
        assert!(!is_stale(Some("2.4.35"), Some("2.4.35")));
        // 任一未知 → 不判定为落后（避免误重启）
        assert!(!is_stale(None, Some("2.4.35")));
        assert!(!is_stale(Some("2.4.35"), None));
        assert!(!is_stale(None, None));
    }

    #[test]
    fn test_latest_version_in() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("lingmiao_latest_ver_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("2.4.9")).unwrap();
        fs::create_dir_all(root.join("2.4.35")).unwrap();
        fs::create_dir_all(root.join("2.4.29")).unwrap();
        // 语义化最大：2.4.35 > 2.4.29 > 2.4.9（修复字典序误判 2.4.9 最大的历史 bug）
        assert_eq!(latest_version_in(&root).as_deref(), Some("2.4.35"));
        let _ = fs::remove_dir_all(&root);
    }
}
