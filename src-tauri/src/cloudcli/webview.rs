//! 在独立 webview 窗口里打开本机 CloudCLI，并在导航前注入 JWT。
//!
//! **纯函数与命令分明**：`WebviewWindowBuilder` 要 `AppHandle`，单测里造不出来。
//! 所以所有判断（打开哪个 URL、期望 origin 是什么、脚本长什么样、label 叫什么）
//! 都落在纯函数里，命令只做「调纯函数 → 查窗口在不在 → 建窗口」三步编排。
//!
//! **窗口在 Rust 侧建，不给前端 `core:webview:allow-create-webview-window`**：
//! 那个权限管的是前端经 IPC 请求建窗口，Rust 侧直接 build 不经过 IPC authority。
//! 这不只是省一行配置——`capabilities/default.json` 的 `windows` 是 `["main"]`，
//! 新窗口的 label 不是 `main`，于是 CloudCLI 页面调不到灵妙的任何 Tauri 命令。
//! 那是我们要的隔离，加权限会把它打开。

/// 本机窗口的 label。已存在则聚焦不重建——`build()` 对重复 label 返回 `Err`，
/// 不先查就建，第二次点入口得到的是一个错误弹窗而不是已开着的窗口。
pub(super) const WINDOW_LABEL: &str = "cloudcli-local";

/// 远程窗口 label 的固定前缀。**有前缀使「永不产出 `main`」由构造成立**
/// （`lib.rs` 的 hide-on-close 分支按 `label == "main"` 守卫）。
const REMOTE_LABEL_PREFIX: &str = "cloudcli-remote-";
const SESSION_LABEL_PREFIX: &str = "cloudcli-session-";
const REMOTE_SESSION_LABEL_PREFIX: &str = "cloudcli-scoped-remote-";

fn remote_session_prefix(id: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{REMOTE_SESSION_LABEL_PREFIX}{:x}-", Sha256::digest(id.as_bytes()))
}

fn scoped_window_label(target: &str) -> String {
    let prefix = if target == "local" { SESSION_LABEL_PREFIX.to_string() } else { remote_session_prefix(target) };
    format!("{prefix}{}", uuid::Uuid::new_v4())
}

fn is_remote_cloudcli_window(label: &str, id: &str) -> bool {
    label == window_label(&LaunchTarget::Remote(id.to_string()))
        || label.starts_with(&remote_session_prefix(id))
}

pub(super) fn revoke_remote_windows(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    use tauri::Manager;
    super::embedded::revoke_target(app, id)?;
    for (label, window) in app.webview_windows() {
        if is_remote_cloudcli_window(&label, id) {
            window.destroy().map_err(|_| "cloudcli.workspace.closeBeforeAccountChangeFailed".to_string())?;
        }
    }
    Ok(())
}

// Credential mutations and native launches are serialized. Otherwise a slow
// login could create a window using the old account after settings were saved.
pub(super) static LOCAL_WINDOW_GATE: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

fn is_local_cloudcli_window(label: &str) -> bool {
    label == WINDOW_LABEL || label.starts_with(SESSION_LABEL_PREFIX)
}

/// Called under LOCAL_WINDOW_GATE before local credential mutations.
pub(super) fn revoke_local_windows(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    super::embedded::revoke_target(app, "local")?;
    for (label, window) in app.webview_windows() {
        if is_local_cloudcli_window(&label) {
            window.destroy().map_err(|_| "cloudcli.workspace.closeBeforeAccountChangeFailed".to_string())?;
        }
    }
    Ok(())
}

/// 窗口标题的字符上限。名字由用户填，一个几百字的名字会把标题栏撑爆。
const TITLE_NAME_LIMIT: usize = 40;

/// 打开哪一台。前端传 `target: Option<String>`：`None` / `"local"` 是本机，
/// 其余是 `config.remotes` 里的条目 id。
#[derive(Debug, PartialEq)]
pub(super) enum LaunchTarget {
    Local,
    Remote(String),
}

/// **`target` 可选而非必填**：批次 3 的前端调用是 `invoke("cloudcli_open_window")`
/// 无参，改成必填会让任何漏改的调用点在**运行时**失败（Tauri 的参数缺失是 runtime
/// error，tsc 查不出来）。代价是前端可以忘记传 target 而静默打开本机——由前端测试覆盖。
pub(super) fn parse_target(target: Option<String>) -> LaunchTarget {
    match target.as_deref().map(str::trim) {
        None | Some("") | Some("local") => LaunchTarget::Local,
        Some(id) => LaunchTarget::Remote(id.to_string()),
    }
}

/// label 是 target 的**确定函数**：第二次点同一条目要聚焦已有窗口，而查重只能靠
/// label。掺进时间戳或随机值就永远查不到自己；用用户填的名字则会在改名后找不回
/// 已开着的窗口、重名时两台机器共用一个窗口。
pub(super) fn window_label(target: &LaunchTarget) -> String {
    match target {
        LaunchTarget::Local => WINDOW_LABEL.to_string(),
        LaunchTarget::Remote(id) => format!("{REMOTE_LABEL_PREFIX}{id}"),
    }
}

/// 窗口标题。**带条目名字**：开着三台远程机时三个一样标题的窗口在 Dock / Alt-Tab 里
/// 无法区分。标题不是 JS 上下文所以不需要转义，但要截断。
fn window_title(target: &LaunchTarget, name: &str) -> String {
    match target {
        LaunchTarget::Local => "CloudCLI".to_string(),
        LaunchTarget::Remote(_) => {
            let short: String = name.trim().chars().take(TITLE_NAME_LIMIT).collect();
            if short.is_empty() {
                "CloudCLI".to_string()
            } else {
                format!("CloudCLI · {short}")
            }
        }
    }
}

/// 导航地址与注入守卫用的 origin。**两者必须同源**，且由同一次 URL 解析得出——
/// `localhost` 与 `127.0.0.1` 是两个 origin，localStorage 不互通（本机 marker 是
/// 前者、`DEFAULT_BASE_URL` 是后者），注一个开另一个的表现是「停在登录页」。
#[derive(Debug, PartialEq)]
pub(super) struct Launch {
    pub url: String,
    pub origin: String,
}

/// 同源对的**唯一产地**。调用方不得各自推导 origin。
pub(super) fn resolve_launch(base: &str) -> Result<Launch, String> {
    let parsed =
        tauri::Url::parse(base.trim()).map_err(|_| "cloudcli.launch.badAddress".to_string())?;
    // 地址来自 `~/.cloudcli/local-server.json` 与用户填的配置，两者都可能是垃圾。
    // `file:` / `javascript:` 等既打不开 CloudCLI，又会把 token 注入到奇怪的上下文里。
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("cloudcli.launch.badAddress".into());
    }
    let origin = parsed.origin().ascii_serialization();
    // opaque origin 序列化成 "null"，那种地址没有可比对的 origin，守卫永不匹配。
    if origin == "null" {
        return Err("cloudcli.launch.badAddress".into());
    }
    Ok(Launch {
        // **url 从 parsed 回取**，不把入参原样带出去——否则「同源对由一次解析得出」
        // 这个保证就失效了。
        url: parsed.to_string(),
        origin,
    })
}

/// 带 origin 守卫的 `localStorage.setItem('auth-token', ...)`。
///
/// `origin` 与 `token` 都拼进 JS 源码，一律走 `serde_json` 转义——token 是 base64url
/// （不含引号），但 origin 来自用户配置的地址，而「拼字符串进 JS」出错一次就是注入。
pub(super) fn injection_script(origin: &str, token: &str) -> String {
    // 这两个 to_string 对 &str 不会失败；真失败了也只能退成一个永不匹配的字面量，
    // 那样脚本不执行、页面走登录页，不会把裸串拼进源码。
    let origin_js = serde_json::to_string(origin).unwrap_or_else(|_| "null".into());
    let token_js = serde_json::to_string(token).unwrap_or_else(|_| "null".into());
    // try/catch 的理由具体：脚本在远程页面的上下文里跑，抛出的异常**我们拿不到**，
    // 而未捕获的异常会打断 AtDocumentStart 的执行——表现是页面正常但没登录、无从
    // 归因。吞掉它至少让页面按「没有 token」正常走到登录页。
    format!(
        "(function () {{\n  \
         if (window.location.origin !== {origin_js}) return;\n  \
         try {{ window.localStorage.setItem('auth-token', {token_js}); }} catch (e) {{}}\n\
         }})();\n"
    )
}

/// Allowlisted native tabs. CloudCLI's current workspace hook reads activeTab
/// from localStorage at startup. This is a version-sensitive UI preference,
/// not a public deep-link API; do not simulate DOM clicks or invent URL routes.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceTool {
    Files,
    Git,
    Shell,
}

impl WorkspaceTool {
    pub(super) fn tab(self) -> &'static str {
        match self { Self::Files => "files", Self::Git => "git", Self::Shell => "shell" }
    }
}

pub(super) fn workspace_tool_script(origin: &str, token: &str, tool: Option<WorkspaceTool>) -> String {
    let mut script = injection_script(origin, token);
    if let Some(tool) = tool {
        let origin = serde_json::to_string(origin).unwrap_or_else(|_| "null".into());
        let tab = serde_json::to_string(tool.tab()).unwrap_or_else(|_| "null".into());
        // One-time initialization per native view. Reloads and navigation must
        // not force a tab after the user has switched it.
        let marker = format!("lingmiao-workspace-tool-{}", uuid::Uuid::new_v4());
        let marker = serde_json::to_string(&marker).unwrap_or_else(|_| "null".into());
        script.push_str(&format!(
            "(function () {{ if (window.location.origin !== {origin}) return; try {{ if (!window.sessionStorage.getItem({marker})) {{ window.localStorage.setItem('activeTab', {tab}); window.sessionStorage.setItem({marker}, '1'); }} }} catch (e) {{}} }})();"
        ));
    }
    script
}

/// 一个 target 的「地址 + 凭据 + 显示名」。
struct TargetCredentials {
    base: String,
    username: String,
    password: String,
    name: String,
}

/// 按 target 解析地址与凭据。**在 `spawn_blocking` 里跑**（读配置文件）。
///
/// 远程分支走 `load_config_raw`（不判本机凭据是否齐全）：只登记了远程机、没配本机
/// 账号的用户，用 `load_config` 会把远程条目一起读成不存在。
fn credentials_for(target: &LaunchTarget) -> Result<TargetCredentials, String> {
    match target {
        LaunchTarget::Local => {
            let cfg = super::load_config().ok_or_else(|| "cloudcli.credentials.missing".to_string())?;
            Ok(TargetCredentials {
                // 地址来源与 `cloudcli_auth_status` 一致（用户配置 > 服务 marker > 默认）。
                // 这不是风格统一：面板上「已连接 http://localhost:3001」与入口打开的
                // 地址必须是同一个，否则注入的 origin 和打开的 origin 不是一个。
                base: super::resolve_base_url(Some(&cfg)),
                username: cfg.local_username().to_string(),
                password: cfg.local_password().to_string(),
                name: String::new(),
            })
        }
        LaunchTarget::Remote(id) => {
            let cfg = super::load_config_raw().ok_or_else(|| "cloudcli.remote.notFound".to_string())?;
            let r = cfg
                .remotes
                .iter()
                .find(|r| &r.id == id)
                .ok_or_else(|| "cloudcli.remote.notFound".to_string())?;
            Ok(TargetCredentials {
                // 远程地址**不走 `resolve_base_url`**：那个函数会在空串时回退到本机
                // marker / 默认值，而「远程条目的地址是空的」应该是找不到地址，
                // 不是悄悄打开本机。地址在保存时已由 `normalize_remote_address` 校验。
                base: r.base_url.clone(),
                username: r.username.clone(),
                password: r.password.clone(),
                name: r.name.clone(),
            })
        }
    }
}

/// 打开（或聚焦）一台 CloudCLI 的窗口。
///
/// **必须是 `async`**：上游注释写明 Windows 上在同步命令里建窗口会死锁（wry#583）。
#[tauri::command]
pub async fn cloudcli_open_window(
    app: tauri::AppHandle,
    target: Option<String>,
) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    let target = parse_target(target);
    let _guard = LOCAL_WINDOW_GATE.lock().await;
    let label = window_label(&target);

    // 已存在则聚焦不重建：`build()` 对重复 label 返回 Err，不先查就建，第二次点
    // 入口得到的是一个错误提示而不是已经开着的那个窗口被拉到前面。
    //
    // **这一步必须在取 token 之前**：取 token 可能发一次 `POST /api/auth/login`，
    // 而窗口已经开着时那次往返的结果没有用处（脚本只在建窗时注入）。放在后面还会
    // 把「查重 → 建窗」之间的窗口拉长一个网络往返，而查重本来就是为了防重复建窗。
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let creds = {
        let target_for_io = match &target {
            LaunchTarget::Local => LaunchTarget::Local,
            LaunchTarget::Remote(id) => LaunchTarget::Remote(id.clone()),
        };
        tokio::task::spawn_blocking(move || credentials_for(&target_for_io))
            .await
            .map_err(|e| e.to_string())??
    };
    let launch = resolve_launch(&creds.base)?;
    // token 按 target 取：缓存键是 `(base_url, username)`，所以本机与远程机、
    // 同机不同账号各有自己的 token。混用一个缓存的表现是「远程显示在线、
    // 点开停在登录页」（两边的 JWT secret 各自生成，彼此的 token 都吃 401）。
    let token = super::launch_token_for(&creds.base, &creds.username, &creds.password).await?;
    let script = injection_script(&launch.origin, &token);

    let url = tauri::Url::parse(&launch.url).map_err(|_| "cloudcli.launch.badAddress".to_string())?;
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(window_title(&target, &creds.name))
        .inner_size(1200.0, 800.0)
        // token 绝不落盘：默认的 defaultDataStore 会把 localStorage 持久化到 WebKit
        // 的磁盘存储，那等于 token 以另一种形式落了盘（还是 7 天有效的那种）。
        // 代价是 CloudCLI 自己存在 localStorage 的界面偏好（主题、侧栏折叠）也不持久。
        .incognito(true)
        .initialization_script(script)
        .build()
        // **错误必须重新包装**：`e.to_string()` 可能带着注入脚本片段，而脚本里有 token。
        .map_err(|_| "cloudcli.launch.windowFailed".to_string())?;
    Ok(())
}

/// Open the exact native session in an isolated desktop window. Each explicit
/// launch has a fresh view and fresh login; no old window is silently reused
/// for a different route/account. Existing sessions are not destroyed by a
/// normal launch, so drafts and active UI operations remain intact.
#[tauri::command]
pub async fn cloudcli_open_workspace_session(
    app: tauri::AppHandle,
    association: crate::storage::CloudCliProjectAssociation,
    session_id: String,
) -> Result<(), String> {
    open_scoped_native_window(app, association, session_id, None).await
}

#[tauri::command]
pub async fn cloudcli_open_workspace_tool(
    app: tauri::AppHandle,
    association: crate::storage::CloudCliProjectAssociation,
    session_id: String,
    tool: WorkspaceTool,
) -> Result<(), String> {
    open_scoped_native_window(app, association, session_id, Some(tool)).await
}

async fn open_scoped_native_window(
    app: tauri::AppHandle,
    association: crate::storage::CloudCliProjectAssociation,
    session_id: String,
    tool: Option<WorkspaceTool>,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let _guard = LOCAL_WINDOW_GATE.lock().await;
    let (url, token) = super::workspace::verify_native_session(&association, &session_id).await?;
    let origin = url.origin().ascii_serialization();
    let script = workspace_tool_script(&origin, &token, tool);
    let label = scoped_window_label(&association.target);
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(match tool {
            Some(WorkspaceTool::Files) => "CloudCLI · Files",
            Some(WorkspaceTool::Git) => "CloudCLI · Git",
            Some(WorkspaceTool::Shell) => "CloudCLI · Shell",
            None => "CloudCLI · Session",
        })
        .inner_size(1200.0, 800.0)
        .incognito(true)
        .on_navigation(move |next| next.origin().ascii_serialization() == origin)
        .initialization_script(script)
        .build()
        .map_err(|_| "cloudcli.launch.windowFailed".to_string())?;
    Ok(())
}

/// 关掉一台的窗口。**幂等**——删除一个从没打开过的条目不该报错。
///
/// 删除远程条目时必须连带调它：窗口里是一个持有 token 的 webview，而它对应的凭据
/// 刚被删掉。不关窗口的话用户以为撤销了访问，而那个页面还活着。
#[tauri::command]
pub async fn cloudcli_close_window(
    app: tauri::AppHandle,
    target: Option<String>,
) -> Result<(), String> {
    let _guard = LOCAL_WINDOW_GATE.lock().await;
    match parse_target(target) {
        LaunchTarget::Local => revoke_local_windows(&app),
        LaunchTarget::Remote(id) => revoke_remote_windows(&app, &id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_tools_use_only_allowlisted_tabs_and_one_time_origin_guard() {
        for (input, tab) in [("files", "files"), ("git", "git"), ("shell", "shell")] {
            let tool: WorkspaceTool = serde_json::from_value(serde_json::json!(input)).unwrap();
            let script = workspace_tool_script("https://example.test", "fake-token", Some(tool));
            assert!(script.contains(&format!("setItem('activeTab', \"{tab}\")")));
            assert!(script.contains("sessionStorage.getItem"));
            assert!(script.contains("window.location.origin !== \"https://example.test\""));
        }
        assert!(serde_json::from_value::<WorkspaceTool>(serde_json::json!("history")).is_err());
        assert!(serde_json::from_value::<WorkspaceTool>(serde_json::json!("javascript:bad")).is_err());
        assert!(!workspace_tool_script("https://example.test", "fake-token", None).contains("activeTab"));
    }

    #[test]
    fn scoped_remote_labels_are_revoked_only_for_the_exact_target() {
        let a = scoped_window_label("r1");
        let b = scoped_window_label("r10");
        assert!(is_remote_cloudcli_window(&a, "r1"));
        assert!(!is_remote_cloudcli_window(&a, "r10"));
        assert!(!is_remote_cloudcli_window(&b, "r1"));
        assert!(!is_local_cloudcli_window(&a));
        assert!(is_remote_cloudcli_window("cloudcli-remote-r1", "r1"));
    }

    #[test]
    fn local_revocation_covers_native_sessions_without_touching_main_or_remotes() {
        assert!(is_local_cloudcli_window("cloudcli-local"));
        assert!(is_local_cloudcli_window("cloudcli-session-test"));
        assert!(!is_local_cloudcli_window("main"));
        assert!(!is_local_cloudcli_window("cloudcli-remote-r1"));
    }

    /// 对本机真实 marker 联调：**打开的 URL 与注入的 origin 必须同源**。
    ///
    /// 纯函数单测用的是写死的地址串。这条用的是 `~/.cloudcli/local-server.json` 里
    /// 真实那一个——本机实测它写的是 `localhost` 而 `DEFAULT_BASE_URL` 是
    /// `127.0.0.1`，两者 localStorage 不互通，错配的表现是「弹出窗口、停在登录页」
    /// 而面板上刚写着「账号已连接」。
    #[test]
    #[ignore = "依赖本机 marker 文件，手动联调用"]
    fn live_the_real_marker_address_produces_a_matching_origin_pair() {
        let base = crate::cloudcli::resolve_base_url(crate::cloudcli::load_config().as_ref());
        eprintln!("resolve_base_url 实际给出 = {base}");
        let launch = resolve_launch(&base).expect("真实地址必须可解析");
        eprintln!("打开 url = {}  注入 origin = {}", launch.url, launch.origin);
        let parsed = tauri::Url::parse(&launch.url).unwrap();
        assert_eq!(
            parsed.origin().ascii_serialization(),
            launch.origin,
            "同源对不一致——页面会读不到 token",
        );
        // 守卫串必须与页面里 window.location.origin 的值逐字相等。
        let script = injection_script(&launch.origin, "fake-token-for-shape-check");
        assert!(
            script.contains(&format!("{:?}", launch.origin)),
            "守卫里没有那个 origin:\n{script}",
        );
        eprintln!("注入脚本 =\n{script}");
    }

    #[test]
    fn the_navigated_url_and_the_guarded_origin_always_agree() {
        // Review Focus 2：localhost 与 127.0.0.1 是两个 origin，localStorage 不互通。
        // 本机 marker 实测是 "http://localhost:3001"，而 DEFAULT_BASE_URL 是
        // "http://127.0.0.1:3001"。注一个、开另一个 → 页面读不到 token → 停在登录页，
        // 而面板上刚写着「账号已连接」。
        for base in [
            "http://localhost:3001",
            "http://127.0.0.1:3001",
            "http://192.168.5.21:3001",
            "https://cloudcli.example.com",
        ] {
            let l = resolve_launch(base).expect(base);
            let parsed = tauri::Url::parse(&l.url).expect(base);
            assert_eq!(parsed.origin().ascii_serialization(), l.origin, "base={base}");
        }
    }

    #[test]
    fn a_trailing_slash_does_not_change_the_origin() {
        assert_eq!(
            resolve_launch("http://localhost:3001/").unwrap().origin,
            resolve_launch("http://localhost:3001").unwrap().origin,
        );
    }

    #[test]
    fn the_default_port_is_part_of_the_origin_when_it_is_in_the_url() {
        // 3001 不是 http 的默认端口，所以必须留在 origin 串里。掉了的话守卫永不匹配，
        // 脚本一次也不执行，自动登录静默失效。
        assert_eq!(
            resolve_launch("http://localhost:3001").unwrap().origin,
            "http://localhost:3001",
        );
    }

    #[test]
    fn only_http_and_https_are_accepted() {
        // 地址来自 ~/.cloudcli/local-server.json 与用户填的配置，两者都可能是垃圾。
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "",
            "   ",
            "not a url",
            "https://user:pass@cloudcli.example.com",
            "https://cloudcli.example.com?redirect=/login",
            "https://cloudcli.example.com/#fragment",
        ] {
            assert!(resolve_launch(bad).is_err(), "{bad} 不该被接受");
        }
    }

    #[test]
    fn the_script_refuses_to_run_on_any_other_origin() {
        // Review Focus 1：initialization_script 在每次顶层导航都跑
        // （wry 用 WKUserScript + AtDocumentStart）。用户在 CloudCLI 页面里点一个外链，
        // 没有守卫的话一个 7 天有效、能读写整机会话历史的 JWT 就落进那个站点的
        // localStorage。守卫必须比对完整 origin，不是 hostname、不是前缀。
        let s = injection_script("http://localhost:3001", "tok");
        assert!(s.contains("window.location.origin"));
        assert!(s.contains(r#""http://localhost:3001""#), "守卫要比完整 origin:\n{s}");
        // 守卫必须在赋值之前
        let guard_at = s.find("window.location.origin").unwrap();
        let set_at = s.find("setItem").unwrap();
        assert!(guard_at < set_at, "守卫必须在 setItem 之前");
    }

    #[test]
    fn the_script_writes_the_key_cloudcli_actually_reads() {
        // 已核实上游：localStorage['auth-token']（../claudecodeui/src/shared/authToken.ts:103）。
        // 换 key 名等于自动登录整条功能静默失效，而界面上看不出区别。
        let s = injection_script("http://localhost:3001", "tok");
        assert!(s.contains("'auth-token'") || s.contains(r#""auth-token""#));
    }

    #[test]
    fn the_token_and_the_origin_are_json_escaped_into_the_script() {
        // 两者都拼进 JS 源码。token 是 base64url（不含引号），但 origin 来自用户配置的
        // 地址，而「拼字符串进 JS」出错一次就是注入。所以两者一律走 serde_json 转义。
        // 判据是「原始的裸引号不出现在产物里」——转义后应是 \" 而非 "。
        let s = injection_script(r#"http://a"b"#, r#"to"ken"#);
        assert!(!s.contains(r#"a"b"#), "origin 的裸引号没转义:\n{s}");
        assert!(!s.contains(r#"to"ken"#), "token 的裸引号没转义:\n{s}");
        assert!(s.contains(r#"a\"b"#), "应保留转义后的内容:\n{s}");
    }

    #[test]
    fn every_target_gets_its_own_window_label() {
        // Review Focus 4：label 重复时 build() 返回 Err，而「已存在则聚焦」的查重
        // 用的也是 label。两台机器共用一个 label 的表现不是报错，是「开了第一台之后
        // 点第二台只把第一台的窗口拉到前面」，用户以为打开了第二台。
        let a = window_label(&LaunchTarget::Remote("r1".into()));
        let b = window_label(&LaunchTarget::Remote("r2".into()));
        assert_ne!(a, b);
        assert_ne!(a, window_label(&LaunchTarget::Local));
    }

    #[test]
    fn a_label_is_stable_for_the_same_target() {
        // label 必须是 id 的确定函数：第二次点同一条目要聚焦已有窗口，
        // 而查重只能靠 label。掺进时间戳或随机值就永远查不到自己。
        assert_eq!(
            window_label(&LaunchTarget::Remote("r1".into())),
            window_label(&LaunchTarget::Remote("r1".into())),
        );
    }

    #[test]
    fn no_target_can_ever_produce_the_main_label() {
        // lib.rs 的 hide-on-close 分支按 label == "main" 守卫。某个 target 产出
        // "main" 的话，那台远程机的窗口点红灯会变成隐藏，进程里留着一个持有 token
        // 的 webview，而托盘「显示灵妙」与 Dock Reopen 都只认真正的主窗口。
        for id in ["main", "", "local", "cloudcli-local", "../main"] {
            assert_ne!(window_label(&LaunchTarget::Remote(id.into())), "main");
        }
        assert_ne!(window_label(&LaunchTarget::Local), "main");
    }

    #[test]
    fn the_target_string_maps_the_way_the_frontend_expects() {
        // 不传 target = 本机，是为了让批次 3 的既有调用（invoke 无参）继续成立。
        assert_eq!(parse_target(None), LaunchTarget::Local);
        assert_eq!(parse_target(Some("local".into())), LaunchTarget::Local);
        assert_eq!(
            parse_target(Some("r1".into())),
            LaunchTarget::Remote("r1".into())
        );
    }

    #[test]
    fn a_remote_https_address_is_guarded_on_the_portless_origin() {
        // Review Focus 2 在注入脚本这一侧的样子：守卫串必须与页面里
        // window.location.origin 的值逐字相等。443 被拼进去就永不匹配。
        let launch = resolve_launch("https://box.example.com").unwrap();
        let script = injection_script(&launch.origin, "tok");
        assert!(script.contains(r#""https://box.example.com""#), "{script}");
        assert!(!script.contains("443"), "443 不该出现在守卫里:\n{script}");
    }

    #[test]
    fn a_window_title_is_capped_so_one_long_name_cannot_blow_up_the_title_bar() {
        // 名字由用户填，直接进标题。标题不是 JS 上下文（不需要转义），但一个几百字
        // 的名字会把标题栏撑爆、并在 Alt-Tab 里挤掉别的窗口。
        let long = "名".repeat(200);
        let title = window_title(&LaunchTarget::Remote("r1".into()), &long);
        assert!(title.chars().count() <= 60, "标题过长: {title}");
        // 本机不带名字。
        assert_eq!(window_title(&LaunchTarget::Local, ""), "CloudCLI");
    }

    #[test]
    fn the_window_label_is_not_the_main_window() {
        // capabilities/default.json 的 windows 字段是 ["main"]。label 不是 main，
        // CloudCLI 页面就调不到灵妙的任何 Tauri 命令——那是我们要的隔离。
        // 叫成 "main" 既建不起来（label 重复）又会打开这道隔离。
        assert_ne!(WINDOW_LABEL, "main");
        assert!(!WINDOW_LABEL.is_empty());
    }
}
