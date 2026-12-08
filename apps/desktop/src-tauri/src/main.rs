#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod connection;
mod release;
use connection::{normalize, probe, is_loopback, Health};
use serde::Serialize;
use std::{path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Mutex, atomic::{AtomicU64, Ordering}}, time::Duration};
use tauri::{AppHandle, Manager, LogicalPosition, LogicalSize, Webview, WebviewUrl, Window, WindowEvent};
use tauri::webview::{WebviewBuilder, NewWindowResponse};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use url::Url;

const BAR: f64 = 40.0;
const SHELL: &str = "shell";
#[derive(Default)]
struct Layout { active: Option<String>, panel: bool }
#[derive(Default)]
struct Host {
    layout: Mutex<Layout>,
    gate: tokio::sync::Mutex<()>,
    install: tokio::sync::Mutex<()>,
    owned: tokio::sync::Mutex<Option<Child>>,
    next: AtomicU64,
}
fn trusted(view: &Webview) -> Result<(), String> {
    if view.label() != SHELL { return Err("宿主操作仅允许本地控制页面".into()); }
    Ok(())
}
fn error(e: impl std::fmt::Display) -> String { e.to_string() }
fn dimensions(window: &Window) -> tauri::Result<LogicalSize<f64>> {
    Ok(window.inner_size()?.to_logical::<f64>(window.scale_factor()?))
}
fn layout(window: &Window, app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<Host>();
    // Copy state before calling native methods: resize events may re-enter.
    let (active, panel) = {
        let state = state.layout.lock().expect("layout");
        (state.active.clone(), state.panel)
    };
    let size = dimensions(window)?;
    let expanded = panel || active.is_none();
    if let Some(shell) = app.get_webview(SHELL) {
        shell.set_position(LogicalPosition::new(0.0, 0.0))?;
        shell.set_size(LogicalSize::new(size.width.max(1.0),
            if expanded { size.height.max(1.0) } else { BAR }))?;
    }
    if let Some(view) = active.and_then(|id| app.get_webview(&id)) {
        if expanded { view.hide()?; }
        else {
            view.set_position(LogicalPosition::new(0.0, BAR))?;
            view.set_size(LogicalSize::new(size.width.max(1.0), (size.height-BAR).max(1.0)))?;
            view.show()?;
        }
    }
    Ok(())
}
#[tauri::command]
async fn health(webview: Webview, url: String) -> Result<Health, String> {
    trusted(&webview)?;
    probe(&normalize(&url)?).await
}
#[tauri::command]
async fn connect(webview: Webview, app: AppHandle, url: String) -> Result<Health, String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let _gate = state.gate.lock().await;
    let target = normalize(&url)?;
    let result = probe(&target).await?;
    let origin = target.origin();
    let window = app.get_window("main").ok_or("窗口不存在")?;
    let size = dimensions(&window).map_err(error)?;
    let id = format!("workspace-{}", state.next.fetch_add(1, Ordering::Relaxed));
    // Workspace receives no capabilities and is never given native command access.
    // Full CloudCLI page: no embedded-workspace flag or injected business UI.
    let builder = WebviewBuilder::new(&id, WebviewUrl::External(target))
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .disable_drag_drop_handler()
        .enable_clipboard_access();
    let view = window.add_child(builder, LogicalPosition::new(0.0, BAR),
        LogicalSize::new(size.width.max(1.0), (size.height-BAR).max(1.0))).map_err(error)?;
    let previous = {
        let mut l = state.layout.lock().map_err(error)?;
        l.panel = false;
        l.active.replace(id.clone())
    };
    if let Some(previous) = previous.and_then(|id| app.get_webview(&id)) {
        if let Err(e) = previous.close() {
            let _ = view.close();
            let mut l = state.layout.lock().map_err(error)?;
            l.active = Some(previous.label().into());
            l.panel = true;
            return Err(error(e));
        }
    }
    layout(&window, &app).map_err(error)?;
    let _ = view.set_focus();
    Ok(result)
}
#[tauri::command]
async fn panel(webview: Webview, app: AppHandle, open: bool) -> Result<(), String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let _gate = state.gate.lock().await;
    let active = {
        let mut layout = state.layout.lock().map_err(error)?;
        layout.panel = open;
        layout.active.clone()
    };
    let window = app.get_window("main").ok_or("窗口不存在")?;
    layout(&window, &app).map_err(error)?;
    if open {
        webview.set_focus().map_err(error)?;
    } else if let Some(workspace) = active.and_then(|id| app.get_webview(&id)) {
        workspace.set_focus().map_err(error)?;
    }
    Ok(())
}
fn local_candidates(app: &AppHandle) -> Vec<Url> {
    let mut raw = Vec::new();
    if let Ok(url) = std::env::var("CLOUDCLI_LOCAL_SERVER_URL") { raw.push(url); }
    if let Ok(home) = app.path().home_dir() {
        let marker = home.join(".cloudcli").join("local-server.json");
        if std::fs::metadata(&marker).map(|m| m.len() < 65536).unwrap_or(false) {
            if let Ok(bytes) = std::fs::read(marker) {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                    if let Some(u) = v["url"].as_str() { raw.push(u.to_string()); }
                    if let Some(p) = v["port"].as_u64().filter(|p| *p > 0 && *p <= 65535) {
                        raw.push(format!("http://127.0.0.1:{p}/"));
                    }
                }
            }
        }
    }
    raw.push("http://127.0.0.1:3001/".into());
    let mut result = Vec::new();
    for u in raw.into_iter().filter_map(|u| normalize(&u).ok()).filter(is_loopback) {
        if !result.contains(&u) { result.push(u); }
    }
    result
}
#[derive(Serialize)]
struct Local { url: String, health: Health, owned: bool }
async fn discover_impl(app: &AppHandle, owned: bool) -> Option<Local> {
    for url in local_candidates(app) {
        if let Ok(health) = probe(&url).await {
            let owned = owned && url.as_str() == "http://127.0.0.1:3001/";
            return Some(Local { url: url.to_string(), health, owned });
        }
    }
    None
}
#[tauri::command]
async fn discover(webview: Webview, app: AppHandle) -> Result<Option<Local>, String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let mut guard = state.owned.lock().await;
    let own = match guard.as_mut() {
        Some(c) => c.try_wait().map_err(error)?.is_none(),
        None => false
    };
    if !own { *guard = None; }
    discover_impl(&app, own).await.ok_or_else(|| "未发现本地 CloudCLI".to_string()).map(Some)
}
fn install_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(error)?.join("cloudcli"))
}

fn external_launcher(home: &Path) -> Result<Option<Command>, String> {
    if let Some(raw) = std::env::var_os("CLOUDCLI_BIN") {
        let path = PathBuf::from(raw);
        if path.is_absolute() && path.is_file() {
            return Ok(Some(Command::new(path)));
        }
        return Err("CLOUDCLI_BIN 必须是有效的绝对路径".into());
    }
    if cfg!(windows) {
        if let Some(shim) = release::executable("cloudcli.cmd", home) {
            let entry = shim.with_file_name("node_modules/@cloudcli-ai/cloudcli/dist-server/server/modules/cli/cli.js");
            if entry.is_file() {
                let mut command = release::node_command(home)?;
                command.arg(entry);
                return Ok(Some(command));
            }
        }
        return Ok(None);
    }
    Ok(release::executable("cloudcli", home).map(Command::new))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudcliStatus {
    installed_version: Option<String>,
    external_detected: bool,
    external_version: Option<String>,
    running: Option<Local>,
}

#[tauri::command]
async fn cloudcli_status(webview: Webview, app: AppHandle) -> Result<CloudcliStatus, String> {
    trusted(&webview)?;
    let home = app.path().home_dir().map_err(error)?;
    let installed = release::installed(&install_root(&app)?)?;
    let external = if installed.is_none() { external_launcher(&home).ok().flatten() } else { None };
    let external_detected = external.is_some();
    let external_version = match external {
        Some(command) => release::external_version(command).await,
        None => None,
    };
    Ok(CloudcliStatus {
        external_detected,
        external_version,
        installed_version: installed.map(|active| active.version),
        running: discover_impl(&app, false).await,
    })
}

#[tauri::command]
async fn cloudcli_latest(webview: Webview) -> Result<release::Release, String> {
    trusted(&webview)?;
    release::latest().await
}

#[tauri::command]
async fn cloudcli_install(webview: Webview, app: AppHandle, version: String) -> Result<String, String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let _guard = state.install.try_lock().map_err(|_| "CloudCLI 正在安装，请稍候")?;
    let root = install_root(&app)?;
    let home = app.path().home_dir().map_err(error)?;
    Ok(release::install(&root, &home, &version).await?.version)
}

#[tauri::command]
async fn start_local(webview: Webview, app: AppHandle) -> Result<Local, String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let mut child = state.owned.lock().await;
    let own = match child.as_mut() { Some(c) => c.try_wait().map_err(error)?.is_none(), None => false };
    if !own { *child = None; }
    if let Some(found) = discover_impl(&app, own).await { return Ok(found); }
    if own { return Err("已有本应用启动的进程正在运行，请重试发现；不会重复启动".into()); }
    // Never displace another service or mutate the user's CloudCLI configuration.
    let socket = std::net::TcpListener::bind(("127.0.0.1", 3001))
        .map_err(|_| "3001 端口已被占用，且不是已识别的 CloudCLI；请手动启动或连接".to_string())?;
    let home = app.path().home_dir().map_err(error)?;
    let root = install_root(&app)?;
    let mut command = if std::env::var_os("CLOUDCLI_BIN").is_some() {
        external_launcher(&home)?.ok_or("未找到 CLOUDCLI_BIN")?
    } else if let Some(active) = release::installed(&root)? {
        let mut command = release::node_command(&home)?;
        command.arg(active.entry(&root)?);
        command
    } else {
        external_launcher(&home)?.ok_or("未检测到 CloudCLI，请先从灵妙 OSS 安装")?
    };
    drop(socket);
    command.arg("start").env("HOST", "127.0.0.1").env("SERVER_PORT", "3001").env("PORT", "3001")
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command.current_dir(home);
    // Do not launch a shell or perform automatic npm installs.
    *child = Some(command.spawn().map_err(|_| "无法启动 CloudCLI，请检查 Node.js 和安装状态".to_string())?);
    let target = normalize("http://127.0.0.1:3001/")?;
    for _ in 0..30 {
        if let Some(process) = child.as_mut() {
            if process.try_wait().map_err(error)?.is_some() {
                *child = None;
                return Err("CloudCLI 启动进程退出，请在终端检查安装和运行环境".into());
            }
        }
        if let Ok(health) = probe(&target).await {
            return Ok(Local { url: target.to_string(), health, owned: true });
        }
        tokio::time::sleep(Duration::from_millis(650)).await;
    }
    Err("本地服务尚未就绪；保留启动进程，不自动终止，请稍后重新发现".into())
}
#[tauri::command]
async fn stop_owned(webview: Webview, app: AppHandle) -> Result<(), String> {
    trusted(&webview)?;
    let state = app.state::<Host>();
    let mut guard = state.owned.lock().await;
    let Some(child) = guard.as_mut() else { return Err("不是本应用启动的进程，禁止停止".into()); };
    if child.try_wait().map_err(error)?.is_none() {
        child.kill().map_err(error)?;
        child.wait().map_err(error)?;
    }
    *guard = None;
    Ok(())
}
fn main() {
    tauri::Builder::default().manage(Host::default())
        .invoke_handler(tauri::generate_handler![health, connect, panel, discover, start_local, stop_owned, cloudcli_status, cloudcli_latest, cloudcli_install])
        .setup(|app| {
            let window = tauri::window::WindowBuilder::new(app, "main")
                .title("Lingmiao").inner_size(1200.0, 800.0).min_inner_size(650.0, 450.0);
            #[cfg(target_os = "macos")]
            let window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            let window = window.build()?;
            let size = dimensions(&window)?;
            let builder = WebviewBuilder::new(SHELL, WebviewUrl::App("index.html".into()))
                .on_navigation(|url| url.scheme() == "tauri" ||
                    ((url.scheme() == "http" || url.scheme() == "https") && url.host_str() == Some("tauri.localhost")))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            window.add_child(builder, LogicalPosition::new(0.0, 0.0), size)?;
            let handle = app.handle().clone();
            let w = window.clone();
            window.on_window_event(move |event| match event {
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    if let Err(e) = layout(&w, &handle) { eprintln!("layout: {e}"); }
                }
                WindowEvent::CloseRequested { api, .. } => { api.prevent_close(); let _ = w.hide(); }
                _ => {}
            });
            let show = MenuItem::with_id(app, "show", "显示灵妙", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出灵妙（保留服务）", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut rgba = Vec::with_capacity(16*16*4);
            for y in 0..16 { for x in 0..16 {
                let visible = (3..13).contains(&x) && (3..13).contains(&y);
                rgba.extend_from_slice(&[35, 99, 215, if visible {255} else {0}]);
            }}
            TrayIconBuilder::new().icon(tauri::image::Image::new_owned(rgba, 16, 16))
                .menu(&menu).tooltip("Lingmiao")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => { if let Some(w) = app.get_window("main") { let _ = w.show(); let _ = w.set_focus(); } }
                    "quit" => app.exit(0),
                    _ => {}
                }).build(app)?;
            Ok(())
        }).run(tauri::generate_context!()).expect("error running Lingmiao");
}
