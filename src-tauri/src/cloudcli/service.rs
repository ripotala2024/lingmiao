//! CloudCLI 本机服务的发现与启停。
//!
//! 服务发现读服务自己写的 marker `~/.cloudcli/local-server.json`（实测字段
//! `pid` / `host` / `port` / `url` / `installMode` / `appRoot` / `updatedAt`）。
//!
//! **只停灵妙自己起的进程**（Spec A §3.8）：marker 里的 pid 不是本进程记录的子进程
//! → 只读展示，不给停止按钮。用户自己在终端起的服务或官方桌面版起的服务，停它属于越界。

#[cfg(any(not(target_os = "macos"), test))]
use chrono::Utc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
#[cfg(not(target_os = "macos"))]
use uuid::Uuid;

#[cfg(target_os = "macos")]
#[path = "launchd.rs"]
mod launchd;

static SERVICE_LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// 本进程启动的服务子进程。`None` 表示本进程没起过（或已退出）。
///
/// 存 `Child` 而非裸 pid 可以验证归属，避免服务退出后 pid 被系统复用时
/// 误把别的进程当成我们启动的服务。服务句柄关闭时不自动终止子进程，
/// 因此 APP 退出不会影响 CloudCLI，显式停止仍通过 `terminate_service_child` 完成。
static SERVICE_CHILD: Mutex<Option<tokio::process::Child>> = Mutex::new(None);

/// D05 服务生命周期契约：APP 负责启动和显式停止，APP 退出不应杀掉 CloudCLI。
/// 显式停止/重启仍由 `cloudcli_stop_service` 通过 owned-by-us 校验后执行。
const SERVICE_KILL_ON_APP_EXIT: bool = false;

/// 服务自己写的 marker，含实际监听地址。
///
/// 全字段 `Option`：marker 是别人写的文件，字段缺失要能降级而不是解析失败
/// （解析失败会把「服务在跑但 marker 格式变了」变成「服务没跑」）。
#[derive(Clone, Deserialize, Debug, Default)]
pub(super) struct LocalServerMarker {
    pub(super) pid: Option<u32>,
    pub(super) host: Option<String>,
    pub(super) port: Option<u16>,
    pub(super) url: Option<String>,
    pub(super) app_root: Option<String>,
    pub(super) install_mode: Option<String>,
    pub(super) updated_at: Option<String>,
}

const OWNER_TOKEN_ENV: &str = "LINGMIAO_CLOUDCLI_OWNER_TOKEN";
const OWNERSHIP_SCHEMA_VERSION: u8 = 1;

#[derive(Clone, Deserialize, Serialize, Debug, PartialEq, Eq)]
struct ServiceOwnershipLease {
    #[serde(rename = "schemaVersion")]
    schema_version: u8,
    pid: u32,
    #[serde(rename = "markerSha256")]
    marker_sha256: String,
    executable: String,
    #[serde(rename = "ownerToken")]
    owner_token: String,
    #[serde(rename = "startedAt")]
    started_at: String,
}

/// 前端渲染卡片三所需的全部状态。
/// Stable service-state JSON returned to the APP.
///
/// D05 requires `running` to describe reachability and `ownedByUs` to gate
/// destructive actions. An external service remains visible and read-only.
#[derive(Serialize, Debug, PartialEq)]
pub struct CloudCliServiceStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub url: Option<String>,
    /// 绑 `0.0.0.0` 时的局域网可访问地址（方便手机输入）；绑回环时为空。
    #[serde(rename = "lanUrls")]
    pub lan_urls: Vec<String>,
    /// 是否由本进程启动。false 时前端不得给停止按钮。
    #[serde(rename = "ownedByUs")]
    pub owned_by_us: bool,
    /// A registered macOS LaunchAgent can be stopped even while restarting.
    pub supervised: bool,
    /// 取自 `GET /health`，服务不可达时为 `None`。
    pub version: Option<String>,
}

fn cloudcli_home() -> Option<PathBuf> {
    crate::platform::home_dir().map(|h| h.join(".cloudcli"))
}

fn marker_path() -> Option<PathBuf> {
    cloudcli_home().map(|d| d.join("local-server.json"))
}

pub(super) fn read_marker() -> Option<LocalServerMarker> {
    marker_snapshot().map(|(marker, _)| marker)
}

fn ownership_path() -> Option<PathBuf> {
    cloudcli_home().map(|d| d.join("lingmiao-service-owner.json"))
}

fn marker_snapshot() -> Option<(LocalServerMarker, String)> {
    let raw = std::fs::read_to_string(marker_path()?).ok()?;
    let marker = serde_json::from_str(&raw).ok()?;
    let mut digest = Sha256::new();
    digest.update(raw.as_bytes());
    Some((marker, format!("{:x}", digest.finalize())))
}

fn read_ownership_lease() -> Option<ServiceOwnershipLease> {
    let raw = std::fs::read_to_string(ownership_path()?).ok()?;
    let lease: ServiceOwnershipLease = serde_json::from_str(&raw).ok()?;
    if lease.schema_version != OWNERSHIP_SCHEMA_VERSION
        || lease.pid == 0
        || lease.marker_sha256.len() != 64
        || lease.owner_token.trim().is_empty()
        || lease.executable.trim().is_empty()
    {
        return None;
    }
    Some(lease)
}

fn write_ownership_lease(lease: &ServiceOwnershipLease) -> Result<(), String> {
    let Some(path) = ownership_path() else {
        return Err("cloudcli.service.ownerPathUnavailable".into());
    };
    let Some(parent) = path.parent() else {
        return Err("cloudcli.service.ownerPathUnavailable".into());
    };
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = path.with_extension(format!("json.{}.tmp", lease.pid));
    let payload = serde_json::to_vec_pretty(lease).map_err(|e| e.to_string())?;
    std::fs::write(&temporary, payload).map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, &path).map_err(|e| e.to_string())?;
    Ok(())
}

fn clear_ownership_lease() {
    if let Some(path) = ownership_path() {
        let _ = std::fs::remove_file(path);
    }
}

fn lease_identity_matches(
    marker: &LocalServerMarker,
    marker_sha256: &str,
    lease: &ServiceOwnershipLease,
) -> bool {
    marker.pid == Some(lease.pid)
        && marker_sha256 == lease.marker_sha256
        && marker.app_root.as_deref().map(str::trim).filter(|value| !value.is_empty()).is_some()
}

fn process_has_owner_token(pid: u32, token: &str) -> Option<bool> {
    #[cfg(target_os = "linux")]
    {
        let environment = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
        let expected = format!("{OWNER_TOKEN_ENV}={token}");
        return Some(environment
            .split(|byte| *byte == 0)
            .any(|entry| entry == expected.as_bytes()));
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("ps")
            .args(["eww", "-p", &pid.to_string(), "-o", "command="])
            .output()
            .ok()?;
        let command = String::from_utf8_lossy(&output.stdout);
        if command.trim().is_empty() {
            return None;
        }
        return Some(command.contains(token));
    }
    #[cfg(windows)]
    {
        let _ = (pid, token);
        // Windows does not expose another process's environment through a
        // stable standard API. The marker fingerprint and PID lease below
        // remain the ownership proof on this platform.
        return None;
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (pid, token);
        None
    }
}

fn lease_proves_ownership(
    marker: &LocalServerMarker,
    marker_sha256: &str,
    lease: &ServiceOwnershipLease,
) -> bool {
    if !lease_identity_matches(marker, marker_sha256, lease) || !pid_alive(lease.pid) {
        return false;
    }
    process_has_owner_token(lease.pid, &lease.owner_token).unwrap_or(true)
}

/// pid 探活。
///
/// **Windows 必须真查进程**（批次 4 修）。旧实现在非 unix 上恒返回 `true`，而它有四个
/// 调用点，每一个在 Windows 上都坏：
///
/// | 调用点 | Windows 上的实际行为 |
/// |---|---|
/// | `service_status_from_marker` | marker 一存在就报「运行中」，给一个停不掉的停止按钮 |
/// | `cloudcli_start_service` | 残留 marker 被当成「外部服务在跑」→ **启动按钮永久失效** |
/// | 启动轮询 | marker 刚写出来就算 ready，不验 pid 活着（影响较小） |
/// | `wait_service_gone` | 恒 false → **清空重置必然 `stopTimeout`** |
///
/// unix 侧用 `kill(pid, 0)`（signal 0 不投递，只做存在性与权限检查），但**必须先挡住
/// 非正 pid**：`kill` 对 0 / 负数有特殊语义（0 = 本进程组，-1 = 所有有权限的进程，
/// 负值 = 进程组），那些调用会返回 0 而把「不存在的 pid」判成存活。marker 里的 pid
/// 来自一个我们不写的 json 文件，垃圾值是可达的。
fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // pid 超出 i32 正数范围时转换会得到 0 或负数，撞上 kill 的特殊语义。
        let Ok(raw) = i32::try_from(pid) else {
            return false;
        };
        if raw <= 0 {
            return false;
        }
        // SAFETY: signal 0 不投递信号，只做权限与存在性检查，无副作用。
        unsafe { libc::kill(raw, 0) == 0 }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };

        // SAFETY: OpenProcess 失败返回 null；成功得到的句柄在本块内用完即 Close。
        // GetExitCodeProcess 只写我们栈上的 code。
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            // **`STILL_ACTIVE`（259）的已知陷阱**：一个进程真的以 259 作为退出码退出时
            // 会被误判成存活。CloudCLI 的 server 不会以 259 退出（它用 0 / 1），而误判的
            // 代价只是「多等一轮轮询」，不是数据损坏。不为它加额外机制。
            ok != 0 && code == STILL_ACTIVE as u32
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        true
    }
}

/// 绑定地址是否面向所有网卡。只有这种情况下局域网地址才有意义。
fn binds_all_interfaces(host: &str) -> bool {
    matches!(host.trim(), "0.0.0.0" | "::" | "[::]" | "*")
}

/// 本机非回环 IPv4 地址。多网卡（Wi-Fi + 以太网 + VPN）全部列出——
/// 只给默认路由那一条会在「手机在 Wi-Fi 上、默认路由走以太网」时给出连不上的地址。
#[cfg(unix)]
fn local_ipv4_addrs() -> Vec<std::net::Ipv4Addr> {
    let mut out = Vec::new();
    let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs 成功时分配链表写入 ifap，必须与 freeifaddrs 配对释放；
    // 遍历期间只读 ifa_addr 指向的 sockaddr，且已先判空与 family。
    unsafe {
        if libc::getifaddrs(&mut ifap) != 0 {
            return out;
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            let is_up = ifa.ifa_flags & libc::IFF_UP as u32 != 0;
            if is_up && !ifa.ifa_addr.is_null() && (*ifa.ifa_addr).sa_family as i32 == libc::AF_INET
            {
                let sin = ifa.ifa_addr as *const libc::sockaddr_in;
                let ip = std::net::Ipv4Addr::from(u32::from_be((*sin).sin_addr.s_addr));
                if !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified() {
                    out.push(ip);
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    out
}

/// Windows 无 `getifaddrs`。用「UDP connect 取本地地址」拿默认路由对应的网卡地址：
/// UDP connect 不发包，只让内核查一次路由表，所以目标地址无需可达。
/// 代价是只拿到一条（默认路由那条），多网卡时可能不是手机所在的那个网段。
#[cfg(not(unix))]
fn local_ipv4_addrs() -> Vec<std::net::Ipv4Addr> {
    let probe = || -> Option<std::net::Ipv4Addr> {
        let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
        sock.connect("203.0.113.1:80").ok()?;
        match sock.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(v4),
            _ => None,
        }
    };
    probe().into_iter().collect()
}

/// 绑 `0.0.0.0` 时枚举局域网可访问地址；绑回环时返回空。
///
/// 回环地址一律排除：手机连不上，列出来是误导。
pub(super) fn lan_urls(host: &str, port: u16) -> Vec<String> {
    if !binds_all_interfaces(host) {
        return Vec::new();
    }
    local_ipv4_addrs()
        .into_iter()
        .map(|ip| format!("http://{ip}:{port}"))
        .collect()
}

/// 由 marker 与「本进程子进程 pid」推导服务状态。
///
/// `our_pid` 为 `None` 表示本进程没起过服务 → 任何在跑的服务都是外部的。
///
/// `running` 要求 marker 里有**活着**的 pid：服务被 `kill -9` 后 marker 会留在磁盘上，
/// 只看文件存在会误报运行中，用户点停止则打到一个不存在的 pid。
pub(super) fn service_status_from_marker(
    marker: Option<LocalServerMarker>,
    our_pid: Option<u32>,
) -> CloudCliServiceStatus {
    let marker = marker.unwrap_or_default();
    let live_pid = marker.pid.filter(|p| pid_alive(*p));
    let running = live_pid.is_some();
    let owned_by_us = match (live_pid, our_pid) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    };
    let host = marker.host.clone();
    let lan = match (running, host.as_deref(), marker.port) {
        (true, Some(h), Some(p)) => lan_urls(h, p),
        _ => Vec::new(),
    };
    CloudCliServiceStatus {
        running,
        pid: live_pid,
        host,
        port: marker.port,
        url: marker.url,
        lan_urls: lan,
        owned_by_us,
        supervised: false,
        version: None,
    }
}

/// 本进程记录的服务子进程 pid；进程已退出则顺手清掉句柄。
fn our_service_pid() -> Option<u32> {
    let mut guard = SERVICE_CHILD.lock();
    let child = guard.as_mut()?;
    match child.try_wait() {
        // 已退出：句柄作废，清掉，避免 pid 复用后误判归属。
        Ok(Some(_)) => {
            *guard = None;
            None
        }
        Ok(None) => child.id(),
        // try_wait 失败属异常，保守当作「不是我们的」而非去 kill 一个不确定的 pid。
        Err(_) => None,
    }
}

/// macOS launchd belongs to the real login account, not an overridden HOME.
/// Never register a persistent job from a disposable preview/test environment.
#[cfg(target_os = "macos")]
fn login_home() -> Option<PathBuf> {
    use std::{ffi::CStr, os::unix::ffi::OsStrExt};
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut result = std::ptr::null_mut();
    let mut buffer = vec![0u8; 64 * 1024];
    let code = unsafe { libc::getpwuid_r(libc::geteuid(), entry.as_mut_ptr(),
        buffer.as_mut_ptr().cast(), buffer.len(), &mut result) };
    if code != 0 || result.is_null() { return None; }
    let entry = unsafe { entry.assume_init() };
    if entry.pw_dir.is_null() { return None; }
    let bytes = unsafe { CStr::from_ptr(entry.pw_dir) }.to_bytes();
    if bytes.is_empty() { return None; }
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(bytes)))
}
#[cfg(not(target_os = "macos"))]
fn login_home() -> Option<PathBuf> { crate::platform::home_dir() }

pub(super) fn home_is_native() -> bool {
    match (crate::platform::home_dir(), login_home()) {
        (Some(actual), Some(expected)) => {
            match (std::fs::canonicalize(actual), std::fs::canonicalize(expected)) {
                (Ok(actual), Ok(expected)) => actual == expected,
                _ => false,
            }
        }
        _ => false,
    }
}

pub(super) fn require_native_home() -> Result<(), String> {
    if home_is_native() { Ok(()) } else { Err("cloudcli.startup.isolatedHome".into()) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupContext {
    data_dir: String,
    login_home: Option<String>,
    native_home: bool,
    credentials_saved: bool,
    base_url: String,
    account_username: Option<String>,
}

#[tauri::command]
pub fn cloudcli_startup_context() -> Result<StartupContext, String> {
    let cfg = super::load_config();
    Ok(StartupContext {
        data_dir: crate::storage::lingmiao_dir()?.to_string_lossy().into_owned(),
        login_home: login_home().map(|path| path.to_string_lossy().into_owned()),
        native_home: home_is_native(),
        credentials_saved: cfg.is_some(),
        base_url: safe_diagnostic_address(&super::resolve_base_url(cfg.as_ref())),
        account_username: cfg.as_ref().map(|c| c.local_username().to_string()),
    })
}

fn safe_diagnostic_address(raw: &str) -> String {
    reqwest::Url::parse(raw).ok().filter(|url| matches!(url.scheme(), "http" | "https") &&
        url.host_str().is_some() && url.username().is_empty() && url.password().is_none() &&
        url.query().is_none() && url.fragment().is_none())
        .map(|url| url.to_string().trim_end_matches('/').to_string()).unwrap_or_else(|| "—".into())
}

pub(super) async fn verify_supervisor_before_reset() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { tokio::task::spawn_blocking(launchd::inspect).await.map_err(|e| e.to_string())??; }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudCliHealth {
    status: String,
    version: String,
    install_mode: String,
}

fn health_identity(body: CloudCliHealth) -> Option<String> {
    (body.status == "ok" && !body.version.trim().is_empty()
        && !body.install_mode.trim().is_empty()).then_some(body.version)
}

async fn fetch_health_version(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty()
        || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() { return None; }
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(2)).build().ok()?;
    let resp = client.get(format!("{}/health", url.trim_end_matches('/'))).send().await.ok()?;
    if !resp.status().is_success() { return None; }
    health_identity(resp.json::<CloudCliHealth>().await.ok()?)
}

/// A listener without a recognized CloudCLI health response is still a port
/// conflict. Never start a competing server or reset its potentially live DB.
pub(super) async fn local_port_occupied(port: u16) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        use std::net::{SocketAddr, TcpStream};
        [SocketAddr::from(([127, 0, 0, 1], port)), SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port))]
            .iter().any(|addr| TcpStream::connect_timeout(addr, std::time::Duration::from_millis(300)).is_ok())
    }).await.map_err(|e| e.to_string())
}

fn selected_port(port: Option<u16>) -> u16 {
    port.or_else(|| ["SERVER_PORT", "PORT"].iter().find_map(|key|
        std::env::var(key).ok().and_then(|v| v.parse::<u16>().ok())))
        .filter(|p| *p > 0).unwrap_or(3001)
}

fn observed_external(port: u16, host: &str, version: String) -> CloudCliServiceStatus {
    CloudCliServiceStatus {
        running: true, pid: None, host: Some(host.to_string()), port: Some(port),
        url: Some(format!("http://{host}:{port}")), lan_urls: Vec::new(),
        owned_by_us: false, supervised: false, version: Some(version),
    }
}

async fn probe_local_service(port: u16) -> Option<CloudCliServiceStatus> {
    for host in ["127.0.0.1", "[::1]"] {
        if let Some(version) = fetch_health_version(&format!("http://{host}:{port}")).await {
            return Some(observed_external(port, host, version));
        }
    }
    None
}

/// 要注入给服务进程的 claude 可执行路径：应用设置优先，空则回退全局探测。
///
/// 抽成函数是为了让「回退链」可测——`ps eww` 在 macOS 上读不到其他进程的环境
/// （SIP 限制），所以注入内容只能在构造处验证。
fn resolve_claude_cli_path(configured: &str, detect: impl FnOnce() -> String) -> String {
    if configured.trim().is_empty() {
        detect()
    } else {
        configured.trim().to_string()
    }
}

/// 服务子进程的环境变量。
///
/// **`CLAUDE_CLI_PATH` 是关键**（Spec A §5.1 卡片三）：claude 走原生安装在
/// `~/.local/bin/claude`，而 CloudCLI 缺省用 PATH 里的 `claude`。不注入的失败态是
/// 「服务起来了但 web 里点不动 claude」，没有任何报错指向真因。
///
/// claude 路径为空时**不设**该变量，而不是设成空串——空串会让 CloudCLI 去 spawn
/// 一个空路径，比回退到 PATH 查找更糟。
fn spawn_env(path: &str, claude_path: &str) -> Vec<(String, String)> {
    let mut env = vec![("PATH".to_string(), path.to_string())];
    let claude = claude_path.trim();
    if !claude.is_empty() {
        env.push(("CLAUDE_CLI_PATH".to_string(), claude.to_string()));
    }
    env
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

/// 服务状态。**服务没跑不是错误**（Review Focus 1）：返回 `running=false` 的正常状态，
/// 面板据此显示「未运行 + 启动按钮」。
#[tauri::command]
pub async fn cloudcli_service_status() -> Result<CloudCliServiceStatus, String> {
    let marker_snapshot = tokio::task::spawn_blocking(marker_snapshot)
        .await
        .map_err(|e| e.to_string())?;
    let (marker, marker_sha256) = marker_snapshot
        .clone()
        .map(|(marker, digest)| (Some(marker), Some(digest)))
        .unwrap_or((None, None));
    let mut status = service_status_from_marker(marker.clone(), our_service_pid());
    if !status.owned_by_us {
        if let (Some(marker), Some(marker_sha256), Some(lease)) =
            (marker.as_ref(), marker_sha256.as_deref(), read_ownership_lease())
        {
            status.owned_by_us = lease_proves_ownership(marker, marker_sha256, &lease);
        }
    }
    #[cfg(target_os = "macos")]
    if home_is_native() {
        // A foreign or inaccessible launchd job must not conceal a reachable
        // server. Do not grant ownership when inspection failed.
        if let Ok(Ok(job)) = tokio::task::spawn_blocking(launchd::inspect).await {
            status.supervised = job.registered;
            if job.loaded && job.pid.is_some() && job.pid == status.pid {
                status.owned_by_us = true;
            }
        }
    }
    if let (true, Some(url)) = (status.running, status.url.clone()) {
        status.version = fetch_health_version(&url).await;
    }
    if !status.running || (!status.owned_by_us && status.version.is_none()) {
        if let Some(external) = probe_local_service(selected_port(None)).await {
            return Ok(external);
        }
        if selected_port(None) != 3001 {
            if let Some(external) = probe_local_service(3001).await { return Ok(external); }
        }
    }
    Ok(status)
}

/// 启动服务。注入 `CLAUDE_CLI_PATH`——claude 走原生安装在 `~/.local/bin/claude`，
/// CloudCLI 缺省用 PATH 里的 `claude`，不注入的失败态是「服务起来了但 web 里点不动
/// claude」，没有任何报错指向真因（Spec A §5.1 卡片三）。
///
/// APP 负责启动与显式停止，服务与 APP 退出解耦（D05）。服务句柄不启用
/// `kill_on_drop`，APP 退出后 CloudCLI 继续运行；显式停止仍走 TERM→超时硬杀。
#[tauri::command]
pub async fn cloudcli_start_service(port: Option<u16>) -> Result<(), String> {
    let _guard = SERVICE_LIFECYCLE.lock().await;
    require_native_home()?;
    if read_marker().and_then(|m| m.pid).is_some_and(pid_alive)
        || probe_local_service(selected_port(port)).await.is_some() {
        return Err("cloudcli.service.externalRunning".into());
    }
    if local_port_occupied(selected_port(port)).await? {
        return Err("cloudcli.service.portOccupied".into());
    }
    #[cfg(target_os = "macos")]
    { return start_supervised(port, true).await; }
    #[cfg(not(target_os = "macos"))]
    start_legacy_service(port).await
}

#[tauri::command]
pub async fn cloudcli_ensure_service() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _guard = SERVICE_LIFECYCLE.lock().await;
        require_native_home()?;
        if probe_local_service(selected_port(None)).await.is_some()
            || (selected_port(None) != 3001 && probe_local_service(3001).await.is_some()) { return Ok(()); }
        if local_port_occupied(selected_port(None)).await? { return Err("cloudcli.service.portOccupied".into()); }
        if tokio::task::spawn_blocking(launchd::paused).await.map_err(|e| e.to_string())?? { return Ok(()); }
        if read_marker().and_then(|marker| marker.pid).is_some_and(pid_alive) { return Ok(()); }
        return start_supervised(None, false).await;
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[cfg(target_os = "macos")]
async fn start_supervised(port: Option<u16>, explicit: bool) -> Result<(), String> {
    tokio::task::spawn_blocking(move || launchd::start(port, explicit)).await.map_err(|e| e.to_string())??;
    // Return when the actual server marker belongs to the launchd job, not just when bootstrap succeeds.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let job = tokio::task::spawn_blocking(launchd::inspect).await.map_err(|e| e.to_string())??;
        let marker = read_marker().and_then(|m| m.pid).filter(|pid| pid_alive(*pid));
        if job.loaded && job.pid.is_some() && job.pid == marker {
            if let Some(url) = read_marker().and_then(|m| m.url) {
                if fetch_health_version(&url).await.is_some() { return Ok(()); }
            }
        }
        if !job.loaded && !explicit && marker.is_some() { return Ok(()); }
        if std::time::Instant::now() >= deadline { return Err("cloudcli.service.startTimeout".into()); }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

#[cfg(not(target_os = "macos"))]
async fn start_legacy_service(port: Option<u16>) -> Result<(), String> {
    use std::time::{Duration, Instant};

    if our_service_pid().is_some() {
        return Err("cloudcli.service.alreadyRunning".into());
    }
    // 外部已占着服务时不要再起一个——两个实例抢同一个 auth.db 与端口。
    if let Some(m) = tokio::task::spawn_blocking(read_marker)
        .await
        .map_err(|e| e.to_string())?
    {
        if m.pid.map(pid_alive).unwrap_or(false) {
            return Err("cloudcli.service.externalRunning".into());
        }
    }

    let program = tokio::task::spawn_blocking(|| crate::platform::detect_path("cloudcli"))
        .await
        .map_err(|e| e.to_string())?;
    if program.is_empty() {
        return Err("cloudcli.service.notInstalled".into());
    }
    let claude_path = tokio::task::spawn_blocking(|| {
        let settings = crate::app_settings::load_settings_internal();
        resolve_claude_cli_path(&settings.claude_path, || {
            crate::platform::detect_path("claude")
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    let owner_token = Uuid::new_v4().to_string();

    let mut cmd = tokio::process::Command::new(&program);
    if let Some(p) = port {
        cmd.arg("--port").arg(p.to_string());
    }
    for (k, v) in spawn_env(crate::platform::login_shell_path(), &claude_path) {
        cmd.env(k, v);
    }
    cmd.env(OWNER_TOKEN_ENV, &owner_token);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // D05: dropping the APP's Child handle must not terminate CloudCLI.
        .kill_on_drop(SERVICE_KILL_ON_APP_EXIT);
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    *SERVICE_CHILD.lock() = Some(child);

    // 轮询 marker 直到服务写出自己的监听地址（最多 20s：首次启动要开 14MB 的 SQLite）。
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let ready = tokio::task::spawn_blocking(|| {
            read_marker()
                .and_then(|m| m.pid)
                .map(pid_alive)
                .unwrap_or(false)
        })
        .await
        .map_err(|e| e.to_string())?;
        if ready {
            let (marker, marker_sha256) = tokio::task::spawn_blocking(marker_snapshot)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "cloudcli.service.markerUnavailable".to_string())?;
            let pid = child_pid_from_marker(&marker)
                .ok_or_else(|| "cloudcli.service.markerPidUnavailable".to_string())?;
            if Some(pid) != our_service_pid() {
                return Err("cloudcli.service.markerOwnershipMismatch".into());
            }
            let lease = ServiceOwnershipLease {
                schema_version: OWNERSHIP_SCHEMA_VERSION,
                pid,
                marker_sha256,
                executable: program.clone(),
                owner_token: owner_token.clone(),
                started_at: Utc::now().to_rfc3339(),
            };
            write_ownership_lease(&lease)?;
            return Ok(());
        }
        if our_service_pid().is_none() {
            return Err("cloudcli.service.startExited".into());
        }
        if Instant::now() > deadline {
            return Err("cloudcli.service.startTimeout".into());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

fn child_pid_from_marker(marker: &LocalServerMarker) -> Option<u32> {
    marker.pid.filter(|pid| *pid > 0)
}

/// 优雅终止服务子进程：先 SIGTERM，轮询等它自己退，超时才硬杀。
///
/// **不能直接 `Child::kill()`**——那是 SIGKILL（tokio 文档明确），而上游只注册了
/// `SIGTERM` / `SIGINT` 的 `shutdownRuntimeServices()`（`server/index.ts:403`），
/// 里面做三件事：停 browser-use 会话、`stopAllPlugins()`、删 marker。硬杀全绕过，
/// 后果是 cloudcli 的 chromium 与 plugin 子进程变成孤儿留在系统里——它们是 cloudcli
/// 的子进程，不在灵妙的进程树里，`kill_on_drop` 管不到。
///
/// 这与 `AGENTS.md`「终止信号与 PTY 消费」的纪律同源：优雅终止发 TERM，
/// 只有「丢弃并重建」语义才用硬杀。
/// 返回子进程的退出状态（没有子进程时为 `None`）。返回它是为了让测试能断言
/// 「进程是被 TERM 而不是 KILL 结束的」——退出状态里的信号号是内核给的事实，
/// 比靠 shell trap 写标记文件可靠（非交互 `sh -c` 的 trap 行为在不同 spawn
/// 环境下不一致，实测踩过）。
async fn terminate_service_child(
    grace_ms: u64,
) -> Result<Option<std::process::ExitStatus>, String> {
    use std::time::{Duration, Instant};

    // 先把句柄移出锁再 await——持 parking_lot 锁跨 await 会把锁带进其他线程。
    let Some(mut child) = SERVICE_CHILD.lock().take() else {
        return Ok(None);
    };
    let Some(pid) = child.id() else {
        // 没有 pid 说明已经被 wait 回收了，无需终止。
        return Ok(None);
    };

    #[cfg(unix)]
    // SAFETY: pid 来自本进程持有的子进程句柄，尚未被 wait 回收，不会误伤他人。
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
    #[cfg(not(unix))]
    {
        // Windows 无 SIGTERM。taskkill 不带 /F 会先请求正常关闭。
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T"])
            .status();
    }

    // 等它跑完 cleanup。等不到就硬杀——「停止服务」不能变成无限等待，
    // 否则 UI 卡住且端口一直被占。
    let deadline = Instant::now() + Duration::from_millis(grace_ms);
    loop {
        match child.try_wait() {
            Ok(Some(st)) => return Ok(Some(st)),
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
        if Instant::now() > deadline {
            child.kill().await.map_err(|e| e.to_string())?;
            return child.wait().await.map(Some).map_err(|e| e.to_string());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// 停止服务。**必须先查归属**：不是本进程起的就拒绝，不杀进程（Review Focus 5）。
async fn terminate_service_pid(pid: u32, grace_ms: u64) -> Result<(), String> {
    use std::time::{Duration, Instant};

    #[cfg(unix)]
    // SAFETY: the pid was checked against a persisted ownership lease and live marker.
    unsafe {
        libc::kill(i32::try_from(pid).map_err(|_| "cloudcli.service.invalidPid")?, libc::SIGTERM);
    }
    #[cfg(not(unix))]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T"])
            .status();
    }

    let deadline = Instant::now() + Duration::from_millis(grace_ms);
    loop {
        if !pid_alive(pid) {
            return Ok(());
        }
        if Instant::now() > deadline {
            #[cfg(unix)]
            // SAFETY: ownership was checked before entering this helper.
            unsafe {
                libc::kill(i32::try_from(pid).map_err(|_| "cloudcli.service.invalidPid")?, libc::SIGKILL);
            }
            #[cfg(windows)]
            {
                let _ = std::process::Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .status();
            }
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tauri::command]
pub async fn cloudcli_stop_service() -> Result<(), String> {
    let _guard = SERVICE_LIFECYCLE.lock().await;
    require_native_home()?;
    let status = cloudcli_service_status().await?;
    if status.running && !status.owned_by_us { return Err("cloudcli.service.notOurs".into()); }
    #[cfg(target_os = "macos")]
    {
        if tokio::task::spawn_blocking(launchd::stop).await.map_err(|e| e.to_string())?? {
            clear_ownership_lease();
            return Ok(());
        }
    }
    if our_service_pid().is_some() {
        let result = terminate_service_child(3_000).await.map(|_| ());
        if result.is_ok() {
            clear_ownership_lease();
            #[cfg(target_os = "macos")]
            launchd::set_paused()?;
        }
        return result;
    }

    let snapshot = tokio::task::spawn_blocking(marker_snapshot)
        .await
        .map_err(|e| e.to_string())?;
    let Some((marker, marker_sha256)) = snapshot else {
        return Err("cloudcli.service.notOurs".into());
    };
    let Some(lease) = read_ownership_lease() else {
        return Err("cloudcli.service.notOurs".into());
    };
    let Some(pid) = marker.pid else {
        return Err("cloudcli.service.notOurs".into());
    };
    if !lease_proves_ownership(&marker, &marker_sha256, &lease) || pid != lease.pid {
        return Err("cloudcli.service.notOurs".into());
    }
    terminate_service_pid(pid, 3_000).await?;
    clear_ownership_lease();
    #[cfg(target_os = "macos")]
    launchd::set_paused()?;
    Ok(())
}

/// 等服务进程真正退出（最多 `timeout_ms`）。重置流程靠它保证删库时没人持有 fd：
/// SQLite 被占用时删文件在 macOS 上会成功，但进程仍持旧 fd，表现为
/// 「重置后服务还在用老账号」（Review Focus 4）。
pub(super) async fn wait_service_gone(timeout_ms: u64) -> bool {
    use std::time::{Duration, Instant};
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let alive = tokio::task::spawn_blocking(|| {
            read_marker()
                .and_then(|m| m.pid)
                .map(pid_alive)
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false);
        if !alive {
            return true;
        }
        if Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

/// marker 里的 `url`，供 `resolve_base_url` 的第二级回退使用。
pub(super) fn marker_base_url() -> Option<String> {
    let marker = read_marker()?;
    if !marker.pid.is_some_and(pid_alive) { return None; }
    marker.url.filter(|u| !u.trim().is_empty())
}

/// `~/.cloudcli/auth.db` 的路径。
pub(super) fn auth_db_path() -> Option<PathBuf> {
    cloudcli_home().map(|d| d.join("auth.db"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `SERVICE_CHILD` 是进程级单例，而两条 `stopping_*` 测试都要往里塞自己的子进程。
    /// cargo 默认并行跑测试，于是先到的那条会被后到的那条用 `take()` 摘走句柄，
    /// `terminate_service_child` 返回 `Ok(None)` → `expect("应有退出状态")` panic。
    /// 表现为随机失败（实测 8 次里 3 次），且与被测逻辑无关。
    static SERVICE_CHILD_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn lan_urls_only_listed_when_bound_to_all_interfaces() {
        // 绑 127.0.0.1 时给局域网地址是误导——手机连不上
        assert!(lan_urls("127.0.0.1", 3001).is_empty());
        assert!(lan_urls("localhost", 3001).is_empty());
        // 绑 0.0.0.0 时给出的每一条都必须是手机真能输的地址
        for url in lan_urls("0.0.0.0", 3001) {
            assert!(url.starts_with("http://"), "got {url}");
            assert!(url.ends_with(":3001"), "got {url}");
            assert!(!url.contains("0.0.0.0"), "必须换成真实网卡地址，got {url}");
            assert!(!url.contains("127.0.0.1"), "回环地址对手机没用，got {url}");
        }
    }

    #[test]
    fn service_not_running_is_a_status_not_an_error() {
        // 服务没跑是常态（Review Focus 1）。面板要能显示「未运行」而非整个报错。
        let st = service_status_from_marker(None, None);
        assert!(!st.running);
        assert!(!st.owned_by_us);
        assert!(st.pid.is_none());
        assert!(st.lan_urls.is_empty());
    }

    #[test]
    fn startup_context_never_displays_credentials_in_address() {
        assert_eq!(safe_diagnostic_address("http://alice:secret@127.0.0.1:3001"), "—");
        assert_eq!(safe_diagnostic_address("http://127.0.0.1:3001/?token=secret"), "—");
        assert_eq!(safe_diagnostic_address("http://127.0.0.1:3001/"), "http://127.0.0.1:3001");
    }

    #[tokio::test]
    async fn markerless_listener_is_discovered_without_process_ownership() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
            let mut buffer = [0u8; 4096];
            let size = stream.read(&mut buffer).unwrap();
            let request = String::from_utf8_lossy(&buffer[..size]);
            assert!(request.starts_with("GET /health "));
            let body = r#"{"status":"ok","version":"1.37.8.2","installMode":"local"}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        });
        let observed = probe_local_service(port).await.unwrap();
        server.join().unwrap();
        assert!(observed.running);
        assert!(!observed.owned_by_us);
        assert_eq!(observed.pid, None);
        assert_eq!(observed.port, Some(port));
    }

    #[test]
    fn markerless_health_is_read_only_and_rejects_generic_health() {
        assert!(serde_json::from_str::<CloudCliHealth>(r#"{"status":"ok","version":"1"}"#).is_err());
        let health: CloudCliHealth = serde_json::from_str(r#"{"status":"ok","version":"1.37.8.2","installMode":"local"}"#).unwrap();
        let version = health_identity(health).unwrap();
        let status = observed_external(3001, "127.0.0.1", version);
        assert!(status.running);
        assert!(!status.owned_by_us);
        assert!(!status.supervised);
        assert_eq!(status.pid, None);
        assert_eq!(status.url.as_deref(), Some("http://127.0.0.1:3001"));
    }

    #[test]
    fn service_status_json_contract_preserves_lifecycle_fields() {
        let status = service_status_from_marker(None, None);
        let json = serde_json::to_value(status).expect("status serializes");
        assert_eq!(json.get("running").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(json.get("ownedByUs").and_then(|v| v.as_bool()), Some(false));
        assert!(json.get("lanUrls").is_some());
        assert!(json.get("version").is_some());
    }

    #[test]
    fn external_service_is_not_ours_to_stop() {
        // Review Focus 5 + Spec A §3.8：停别人的进程属于越界。
        // 用自己的 pid 当 marker pid 保证「活着」这一半条件成立，归属才是被测的变量。
        let ours = std::process::id();
        let marker = LocalServerMarker {
            pid: Some(ours),
            host: Some("0.0.0.0".into()),
            port: Some(3001),
            url: Some("http://localhost:3001".into()),
            app_root: Some("/tmp/cloudcli".into()),
            install_mode: Some("npm".into()),
            updated_at: None,
        };
        let st = service_status_from_marker(Some(marker), Some(ours + 1));
        assert!(st.running);
        assert!(!st.owned_by_us, "外部启动的服务不能给停止按钮");
    }

    #[test]
    fn our_own_child_is_stoppable() {
        let ours = std::process::id();
        let marker = LocalServerMarker {
            pid: Some(ours),
            host: Some("0.0.0.0".into()),
            port: Some(3001),
            url: Some("http://localhost:3001".into()),
            app_root: Some("/tmp/cloudcli".into()),
            install_mode: Some("npm".into()),
            updated_at: None,
        };
        let st = service_status_from_marker(Some(marker), Some(ours));
        assert!(st.running);
        assert!(st.owned_by_us);
        assert_eq!(st.port, Some(3001));
        assert_eq!(st.host.as_deref(), Some("0.0.0.0"));
    }

    #[test]
    fn no_recorded_child_means_nothing_is_ours() {
        // 灵妙刚启动、服务是上次残留的外部进程：our_pid=None 必须判成外部
        let ours = std::process::id();
        let marker = LocalServerMarker {
            pid: Some(ours),
            host: Some("127.0.0.1".into()),
            port: Some(3001),
            url: None,
            ..Default::default()
        };
        let st = service_status_from_marker(Some(marker), None);
        assert!(st.running);
        assert!(!st.owned_by_us);
    }

    #[test]
    fn stale_marker_without_live_pid_is_not_running() {
        // 服务被 kill -9 后 marker 还留在磁盘上。只看文件存在会误报「运行中」，
        // 用户点停止会打到一个不存在的 pid。
        let marker = LocalServerMarker {
            pid: None,
            host: Some("0.0.0.0".into()),
            port: Some(3001),
            url: Some("http://localhost:3001".into()),
            ..Default::default()
        };
        let st = service_status_from_marker(Some(marker), None);
        assert!(!st.running, "marker 里没有活 pid 不能算运行中");
        assert!(st.lan_urls.is_empty(), "没在跑就不该给局域网地址");
    }

    #[test]
    fn marker_parses_all_fields_we_rely_on() {
        // 现有实现只读了 url；pid/host/port 是本批次 owned_by_us 与局域网地址的依据
        let raw = r#"{"pid":61058,"host":"0.0.0.0","port":3001,
            "url":"http://localhost:3001","installMode":"npm","appRoot":"/x",
            "updatedAt":"2026-10-25T08:26:12.756Z"}"#;
        let m: LocalServerMarker = serde_json::from_str(raw).expect("应解析");
        assert_eq!(m.pid, Some(61058));
        assert_eq!(m.host.as_deref(), Some("0.0.0.0"));
        assert_eq!(m.port, Some(3001));
        assert_eq!(m.app_root.as_deref(), Some("/x"));
    }

    #[tokio::test]
    async fn stopping_sends_term_first_so_cleanup_can_run() {
        // 上游只注册了 SIGTERM / SIGINT 的 shutdownRuntimeServices()，里面停 browser-use
        // 会话、stopAllPlugins()、删 marker。直接 SIGKILL 会把这三件事全绕过：
        // cloudcli 的 chromium 与 plugin 子进程变成孤儿留在系统里（它们不在灵妙的
        // 进程树里，kill_on_drop 管不到）。
        //
        // 用一个装 TERM trap 的 shell 代替真服务：收到 TERM 才写出标记文件再退出。
        // 被 KILL 掉的进程不会留下标记。
        // 用退出状态观测收到的信号，而不是靠 shell trap 写标记文件——
        // 非交互 `sh -c` 的 trap 行为在不同 spawn 环境下不一致（实测过），
        // 而退出状态是内核给的事实：被信号杀死的进程 `signal()` 就是那个信号号。
        let _serial = SERVICE_CHILD_TEST_LOCK.lock();
        let mut cmd = tokio::process::Command::new("sleep");
        cmd.arg("30").kill_on_drop(true);
        let child = cmd.spawn().expect("应能起 sleep");
        *SERVICE_CHILD.lock() = Some(child);

        let status = terminate_service_child(2_000)
            .await
            .expect("应能停掉")
            .expect("应有退出状态");

        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(
                status.signal(),
                Some(libc::SIGTERM),
                "必须发 SIGTERM 让上游跑完 cleanup，而不是直接 SIGKILL"
            );
        }
        assert!(SERVICE_CHILD.lock().is_none(), "停完应清掉句柄");
    }

    #[tokio::test]
    async fn stopping_falls_back_to_kill_when_term_is_ignored() {
        // 优雅终止不能变成无限等待：忽略 TERM 的进程必须在超时后被硬杀，
        // 否则「停止服务」会卡住 UI 且端口一直被占。
        let _serial = SERVICE_CHILD_TEST_LOCK.lock();
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c")
            .arg("trap '' TERM; while :; do sleep 0.05; done")
            .kill_on_drop(true);
        let child = cmd.spawn().expect("应能起 shell");
        let pid = child.id().expect("有 pid");
        *SERVICE_CHILD.lock() = Some(child);

        terminate_service_child(300).await.expect("超时也要收场");
        assert!(SERVICE_CHILD.lock().is_none());
        // 进程必须真的没了，而不是被放着不管
        assert!(!pid_alive(pid), "忽略 TERM 的进程超时后必须被硬杀");
    }

    #[test]
    fn claude_cli_path_is_injected_so_web_can_actually_start_claude() {
        // Spec A §5.1 卡片三：不注入的失败态是「服务起来了但 web 里点不动 claude」，
        // 没有任何报错指向真因，所以这条注入必须有测试守着。
        let env = spawn_env("/usr/bin", "/Users/x/.local/bin/claude");
        let claude = env.iter().find(|(k, _)| k == "CLAUDE_CLI_PATH");
        assert_eq!(claude.map(|(_, v)| v.as_str()), Some("/Users/x/.local/bin/claude"));
        assert!(env.iter().any(|(k, v)| k == "PATH" && v == "/usr/bin"));
    }

    #[test]
    fn empty_claude_path_is_omitted_not_set_blank() {
        // 设成空串会让 CloudCLI 去 spawn 一个空路径，比回退到 PATH 查找更糟
        let env = spawn_env("/usr/bin", "   ");
        assert!(!env.iter().any(|(k, _)| k == "CLAUDE_CLI_PATH"));
    }

    #[test]
    fn configured_claude_path_wins_over_detection() {
        // 应用设置里配过就用它，不要再去探测（用户可能故意指向某个特定版本）
        assert_eq!(
            resolve_claude_cli_path("/custom/claude", || panic!("配过就不该探测")),
            "/custom/claude"
        );
        // 没配则回退探测
        assert_eq!(
            resolve_claude_cli_path("  ", || "/detected/claude".to_string()),
            "/detected/claude"
        );
    }

    #[test]
    fn marker_with_missing_fields_degrades_instead_of_failing() {
        // marker 是别人写的文件。字段缺失解析失败会把「服务在跑但格式变了」
        // 变成「服务没跑」，用户再点启动就撞上端口冲突。
        let m: LocalServerMarker = serde_json::from_str("{}").expect("应降级而非失败");
        assert!(m.pid.is_none());
        assert!(!service_status_from_marker(Some(m), None).running);
    }

    /// 自己起服务 → 必须判为我方且可停 → 停掉。默认不跑。
    ///
    /// 跑法（**前置：本机没有在跑的 CloudCLI 服务**，否则会走 externalRunning 分支）：
    /// `cargo +stable test cloudcli::service::tests::live -- --ignored --nocapture`
    ///
    /// 这条覆盖「启停 + 归属」，是单元测试覆盖不到的部分：`owned_by_us` 的 true 分支
    /// 依赖真的持有子进程句柄。
    #[tokio::test]
    #[ignore = "会真的起停本机服务，手动联调用"]
    async fn live_started_by_us_is_owned_and_stoppable() {
        if read_marker().and_then(|m| m.pid).is_some() {
            eprintln!("本机已有服务在跑，跳过（这条要求干净环境）");
            return;
        }
        cloudcli_start_service(Some(3001)).await.expect("应能启动");
        let st = cloudcli_service_status().await.expect("状态可读");
        eprintln!("started_by_us = {st:?}");
        assert!(st.running);
        assert!(st.owned_by_us, "自己起的服务必须判为我方，否则没有停止按钮");
        assert_eq!(st.version.as_deref().map(|v| !v.is_empty()), Some(true));

        cloudcli_stop_service().await.expect("自己起的应能停");
        assert!(wait_service_gone(10_000).await, "停了之后 marker 应消失");
        let after = cloudcli_service_status().await.expect("状态可读");
        assert!(!after.running);
    }

    /// 对真服务的联调，默认不跑（依赖本机环境）。
    ///
    /// 跑法：`cargo +stable test cloudcli -- --ignored --nocapture`
    /// 前置：终端起 `cloudcli --port 3001`。预期 `running=true, ownedByUs=false`
    /// （服务不是本测试进程起的）；停掉服务后 `running=false` 且**不报错**。
    #[tokio::test]
    #[ignore = "需要本机 CloudCLI 服务，手动联调用"]
    async fn live_service_status_reports_external_service_as_readonly() {
        let st = cloudcli_service_status().await.expect("服务没跑也不该报错");
        eprintln!("service_status = {st:?}");
        if st.running {
            assert!(!st.owned_by_us, "外部启动的服务必须判为非我方");
            assert!(st.port.is_some());
            // 本机 marker 实测绑 0.0.0.0 → 必须给出至少一条局域网地址
            if st.host.as_deref() == Some("0.0.0.0") {
                assert!(!st.lan_urls.is_empty(), "绑 0.0.0.0 却没给局域网地址");
            }
        } else {
            assert!(st.pid.is_none());
        }
    }

    #[test]
    fn ownership_lease_requires_matching_marker_identity() {
        let pid = std::process::id();
        let marker = LocalServerMarker {
            pid: Some(pid),
            app_root: Some("/tmp/cloudcli".into()),
            ..Default::default()
        };
        let lease = ServiceOwnershipLease {
            schema_version: OWNERSHIP_SCHEMA_VERSION,
            pid,
            marker_sha256: "a".repeat(64),
            executable: "/usr/local/bin/cloudcli".into(),
            owner_token: "token".into(),
            started_at: Utc::now().to_rfc3339(),
        };
        assert!(lease_identity_matches(&marker, &"a".repeat(64), &lease));
        assert!(!lease_identity_matches(&marker, &"b".repeat(64), &lease));
        assert!(!lease_identity_matches(
            &LocalServerMarker { pid: Some(pid + 1), ..marker.clone() },
            &"a".repeat(64),
            &lease,
        ));
    }

    #[test]
    fn app_exit_does_not_kill_service_child() {
        // D05: APP 退出只释放句柄，显式 stop/restart 仍走 owned child 路径。
        assert!(!SERVICE_KILL_ON_APP_EXIT);
    }

    #[test]
    fn a_pid_that_cannot_exist_is_not_alive() {
        // Windows 上旧实现恒返回 true，于是：残留 marker 被当成「外部服务在跑」
        // → 启动按钮永久 Err(externalRunning)；wait_service_gone 恒 false
        // → 清空重置必然 Err(stopTimeout)。两条都是 Windows 上的死路。
        //
        // unix 上这条测试也必须过（它在那边本来就对），所以不加 cfg 门。
        //
        // 用 u32::MAX 而不是 99999：Linux 的 pid 上限受 pid_max 限制（远小于
        // u32::MAX），macOS 同理，Windows 的 pid 是 4 的倍数且远不到这个量级。
        assert!(!pid_alive(u32::MAX), "不可能存在的 pid 不该判为存活");
    }

    #[test]
    fn our_own_process_is_alive() {
        // 对照组：判定不是无脑返回 false。
        assert!(pid_alive(std::process::id()));
    }

    #[test]
    fn a_marker_with_a_dead_pid_is_not_running() {
        // service_status_from_marker 的既有测试已覆盖这条语义，但它在 Windows 上
        // 是靠 pid_alive 恒 true 而「碰巧」没被发现。这里钉住跨平台一致。
        let st = service_status_from_marker(
            Some(LocalServerMarker {
                pid: Some(u32::MAX),
                host: Some("0.0.0.0".into()),
                port: Some(3001),
                url: Some("http://localhost:3001".into()),
                ..Default::default()
            }),
            None,
        );
        assert!(!st.running);
        assert!(!st.owned_by_us);
    }
}
