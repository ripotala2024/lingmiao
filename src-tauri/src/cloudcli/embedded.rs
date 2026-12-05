//! Native macOS child webview. The main UI owns placement; CloudCLI owns execution.
use crate::storage::CloudCliProjectAssociation;
use serde::Deserialize;

pub(super) fn available() -> bool {
    cfg!(all(feature = "embedded-cloudcli", target_os = "macos"))
        && std::env::var("LINGMIAO_DISABLE_EMBED").as_deref() != Ok("1")
}

#[cfg_attr(not(any(test, all(feature = "embedded-cloudcli", target_os = "macos"))), allow(dead_code))]
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn valid_bounds(b: EmbedBounds, width: f64, height: f64) -> bool {
    [b.x, b.y, b.width, b.height, width, height].iter().all(|v| v.is_finite())
        && b.x >= 0.0 && b.y >= 0.0 && b.width >= 32.0 && b.height >= 32.0
        && b.x + b.width <= width + 1.0 && b.y + b.height <= height + 1.0
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
#[derive(Clone, Copy, Debug)]
struct NativeHostGeometry {
    // Same parent-relative top-left coordinate space as Wry set_bounds.
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    parent_width: f64,
    parent_height: f64,
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn map_host_bounds(b: EmbedBounds, host: NativeHostGeometry) -> Option<(f64, f64, f64, f64)> {
    if !valid_bounds(b, b.viewport_width, b.viewport_height)
        || b.viewport_width <= 0.0 || b.viewport_height <= 0.0
        || ![host.x, host.y, host.width, host.height, host.parent_width, host.parent_height]
            .iter().all(|v| v.is_finite())
        || host.x < -0.5 || host.y < -0.5 || host.width <= 0.0 || host.height <= 0.0
        || host.x + host.width > host.parent_width + 0.5
        || host.y + host.height > host.parent_height + 0.5 {
        return None;
    }
    let sx = host.width / b.viewport_width;
    let sy = host.height / b.viewport_height;
    // Round inward: never cover the adjacent APP header, footer or sidebar.
    let x = (host.x + b.x * sx).ceil();
    let y = (host.y + b.y * sy).ceil();
    let right = (host.x + (b.x + b.width) * sx).floor().min((host.x + host.width).floor()).min(host.parent_width.floor());
    let bottom = (host.y + (b.y + b.height) * sy).floor().min((host.y + host.height).floor()).min(host.parent_height.floor());
    let w = right - x;
    let h = bottom - y;
    (x >= 0.0 && y >= 0.0 && w >= 32.0 && h >= 32.0).then_some((x, y, w, h))
}

/// Read the actual WKWebView frame on the native main thread. Do not use
/// Webview::position() for the top-level main view (it is screen-relative),
/// or Wry 0.54's bounds getter, which misreports flipped-parent Y.
#[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
async fn native_host_geometry(main: &tauri::Webview, child: &tauri::Webview) -> Option<NativeHostGeometry> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    main.with_webview(move |handle| {
        let geometry = (|| {
            let ptr = handle.inner().cast::<objc2_app_kit::NSView>();
            // WKWebView is an NSView subclass; Tauri supplies a live view
            // for this callback on the AppKit main thread.
            let view = unsafe { ptr.as_ref() }?;
            // SAFETY: with_webview runs on the main thread. The window owns the
            // attached view hierarchy during this synchronous lookup; a detached view returns nil.
            let parent = unsafe { view.superview() }?;
            let frame = view.frame();
            let parent_frame = parent.frame();
            let y = if parent.isFlipped() { frame.origin.y }
                else { parent_frame.size.height - frame.origin.y - frame.size.height };
            Some((NativeHostGeometry {
                x: frame.origin.x, y, width: frame.size.width, height: frame.size.height,
                parent_width: parent_frame.size.width, parent_height: parent_frame.size.height,
            }, (&*parent as *const objc2_app_kit::NSView) as usize))
        })();
        let _ = tx.send(geometry);
    }).ok()?;
    let (geometry, parent_id) = tokio::time::timeout(std::time::Duration::from_secs(2), rx).await.ok()?.ok()??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    child.with_webview(move |handle| {
        let same_parent = (|| {
            let view = unsafe { handle.inner().cast::<objc2_app_kit::NSView>().as_ref() }?;
            // SAFETY: with_webview runs on the main thread. The window owns the
            // attached view hierarchy during this synchronous lookup; a detached view returns nil.
            let parent = unsafe { view.superview() }?;
            Some((&*parent as *const objc2_app_kit::NSView) as usize == parent_id)
        })().unwrap_or(false);
        let _ = tx.send(same_parent);
    }).ok()?;
    if tokio::time::timeout(std::time::Duration::from_secs(2), rx).await.ok()?.ok()? { Some(geometry) } else { None }
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
const PREFIX: &str = "cloudcli-embedded-";

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn label(owner: &str) -> Result<String, String> {
    let id = uuid::Uuid::parse_str(owner).map_err(|_| "cloudcli.workspace.embedFailed".to_string())?;
    Ok(format!("{PREFIX}{id}"))
}

#[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
struct ActiveView {
    name: String,
    target: String,
    url: tauri::Url,
    compact: bool,
}
#[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
static ACTIVE: parking_lot::Mutex<Option<ActiveView>> = parking_lot::Mutex::new(None);

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn same_session_url(expected: &tauri::Url, actual: &tauri::Url) -> bool {
    expected.origin() == actual.origin() && expected.path() == actual.path()
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn tab_script(origin: &str, path: &str, tab: &str) -> String {
    let origin = serde_json::to_string(origin).expect("string serializes");
    let path = serde_json::to_string(path).expect("string serializes");
    let tab = serde_json::to_string(tab).expect("string serializes");
    format!("(function () {{ if (window.location.origin !== {origin} || window.location.pathname !== {path}) return; try {{ if (sessionStorage.getItem('cloudcli:embedded-workspace') !== '1') return; sessionStorage.setItem('cloudcli:embedded-workspace-tab', {tab}); window.dispatchEvent(new Event('cloudcli:workspace-tab')); }} catch (_) {{}} }})();")
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn embedded_script(origin: &str, token: &str, tool: Option<super::webview::WorkspaceTool>) -> String {
    let mut script = super::webview::workspace_tool_script(origin, token, tool);
    let origin = serde_json::to_string(origin).expect("string serializes");
    script.push_str(&format!("(function () {{ if (window.location.origin !== {origin}) return; try {{ sessionStorage.setItem('cloudcli:embedded-workspace', '1'); if (!sessionStorage.getItem('cloudcli:embedded-initialized')) {{ localStorage.setItem('activeTab', 'chat'); sessionStorage.setItem('cloudcli:embedded-initialized', '1'); }} }} catch (_) {{}} }})();"));
    // Optional initial tool comes from a native allowlist; the tab bridge later
    // changes the existing view, not the WebView itself.
    if let Some(tool) = tool {
        let tab = serde_json::to_string(tool.tab()).expect("string serializes");
        script.push_str(&format!("(function () {{ if (window.location.origin !== {origin}) return; try {{ if (!sessionStorage.getItem('cloudcli:embedded-initial-tool')) {{ localStorage.setItem('activeTab', {tab}); sessionStorage.setItem('cloudcli:embedded-initial-tool', '1'); }} }} catch (_) {{}} }})();"));
    }
    script
}

/// All calls are serialized by LOCAL_WINDOW_GATE. Credential mutations revoke
/// only the matching target (local or saved remote), never another account.
pub(super) fn revoke_target(app: &tauri::AppHandle, target: &str) -> Result<(), String> {
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        let matches = ACTIVE.lock().as_ref().is_some_and(|view| view.target == target);
        if matches { revoke_all(app)?; }
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    let _ = (app, target);
    Ok(())
}

pub(super) fn revoke_all(app: &tauri::AppHandle) -> Result<(), String> {
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::Manager;
        for (name, view) in app.webviews() {
            if name.starts_with(PREFIX) {
                view.hide().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
                view.close().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
            }
        }
        *ACTIVE.lock() = None;
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub async fn cloudcli_embedded_open(
    app: tauri::AppHandle, association: CloudCliProjectAssociation, session_id: String, owner: String,
    tool: Option<super::webview::WorkspaceTool>,
) -> Result<(), String> {
    if !available() { return Err("cloudcli.workspace.embedUnavailable".into()); }
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::{Manager, LogicalPosition, LogicalSize, WebviewBuilder, WebviewUrl};
        let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
        let name = label(&owner)?;
        let (url, token) = super::workspace::verify_native_session(&association, &session_id).await?;
        let compact = match reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build() {
            Ok(client) => super::workspace::embedded_layout_available(&client, &association.base_url).await,
            Err(_) => false,
        };
        let main = app.get_window("main").ok_or_else(|| "cloudcli.workspace.embedFailed".to_string())?;
        revoke_all(&app)?;
        let origin = url.origin().ascii_serialization();
        let script = embedded_script(&origin, &token, tool);
        let builder = WebviewBuilder::new(name.clone(), WebviewUrl::External(url.clone()))
            .incognito(true)
            .focused(false)
            .on_navigation(move |next| next.origin().ascii_serialization() == origin)
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .initialization_script(script);
        // Start off the content surface at minimum size; never expose a full
        // view before its owner confirms it is still mounted.
        let view = main.add_child(builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(1.0, 1.0))
            .map_err(|_| "cloudcli.workspace.embedFailed".to_string())?;
        *ACTIVE.lock() = Some(ActiveView { name, target: association.target, url, compact });
        if view.hide().is_err() {
            if view.close().is_ok() { *ACTIVE.lock() = None; }
            return Err("cloudcli.workspace.embedFailed".into());
        }
        return Ok(());
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    {
        let _ = (app, association, session_id, owner, tool);
        Err("cloudcli.workspace.embedUnavailable".into())
    }
}

/// Switch an allowlisted native workspace tab without reloading or opening a window.
#[tauri::command]
pub async fn cloudcli_embedded_switch_tab(
    app: tauri::AppHandle, owner: String, tool: super::webview::WorkspaceTool,
) -> Result<(), String> {
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::Manager;
        let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
        let name = label(&owner)?;
        let (url, compact) = ACTIVE.lock().as_ref().filter(|active| active.name == name)
            .map(|active| (active.url.clone(), active.compact))
            .ok_or("cloudcli.workspace.embedClosed")?;
        if !compact { return Err("cloudcli.workspace.embedToolsUnavailable".into()); }
        let view = app.get_webview(&name).ok_or("cloudcli.workspace.embedClosed")?;
        let current = view.url().map_err(|_| "cloudcli.workspace.embedClosed")?;
        if !same_session_url(&url, &current) { return Err("cloudcli.workspace.embedSessionChanged".into()); }
        return view.eval(tab_script(&url.origin().ascii_serialization(), url.path(), tool.tab()))
            .map_err(|_| "cloudcli.workspace.embedFailed".into());
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    {
        let _ = (app, owner, tool);
        Err("cloudcli.workspace.embedUnavailable".into())
    }
}

#[tauri::command]
pub async fn cloudcli_embedded_layout(
    app: tauri::AppHandle, owner: String, bounds: Option<EmbedBounds>,
) -> Result<(), String> {
    if !available() { return Err("cloudcli.workspace.embedUnavailable".into()); }
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::{Manager, LogicalPosition, LogicalSize, Rect};
        let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
        let view = app.get_webview(&label(&owner)?).ok_or_else(|| "cloudcli.workspace.embedClosed".to_string())?;
        let error = || "cloudcli.workspace.embedFailed".to_string();
        let Some(b) = bounds else { return view.hide().map_err(|_| error()); };
        let Some(main) = app.get_webview("main") else { return view.hide().map_err(|_| error()); };
        let Some(host) = native_host_geometry(&main, &view).await else {
            let _ = view.hide();
            return Err(error());
        };
        let Some((x, y, width, height)) = map_host_bounds(b, host) else {
            return view.hide().map_err(|_| error());
        };
        if view.set_bounds(Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width, height).into(),
        }).is_err() {
            let _ = view.hide();
            return Err(error());
        }
        view.show().map_err(|_| error())
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    {
        let _ = (app, owner, bounds);
        Err("cloudcli.workspace.embedUnavailable".into())
    }
}

#[tauri::command]
pub async fn cloudcli_embedded_close(app: tauri::AppHandle, owner: String) -> Result<(), String> {
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::Manager;
        let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
        let name = label(&owner)?;
        if let Some(view) = app.get_webview(&name) {
            view.hide().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
            view.close().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
        }
        let mut active = ACTIVE.lock();
        if active.as_ref().is_some_and(|view| view.name == name) { *active = None; }
    }
    #[cfg(not(all(feature = "embedded-cloudcli", target_os = "macos")))]
    let _ = (app, owner);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometry_rejects_invalid_and_offscreen_rectangles() {
        let good = EmbedBounds { x: 120.0, y: 80.0, width: 400.0, height: 300.0, viewport_width: 900.0, viewport_height: 700.0 };
        assert!(valid_bounds(good, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { x: -1.0, ..good }, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { width: f64::NAN, ..good }, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { height: 900.0, ..good }, 900.0, 700.0));
    }
    #[test]
    fn maps_css_viewport_into_native_host_with_offset_and_scale() {
        let b = EmbedBounds { x: 200.0, y: 40.0, width: 600.0, height: 560.0, viewport_width: 800.0, viewport_height: 600.0 };
        let host = NativeHostGeometry { x: 10.0, y: 26.0, width: 1000.0, height: 750.0, parent_width: 1010.0, parent_height: 776.0 };
        assert_eq!(map_host_bounds(b, host), Some((260.0, 76.0, 750.0, 700.0)));
        assert!(map_host_bounds(EmbedBounds { viewport_width: 0.0, ..b }, host).is_none());
        assert!(map_host_bounds(b, NativeHostGeometry { y: -20.0, ..host }).is_none());
        assert!(map_host_bounds(b, NativeHostGeometry { parent_height: 700.0, ..host }).is_none());
    }
    #[test]
    fn compact_contract_is_origin_and_session_scoped() {
        let a = tauri::Url::parse("https://example.test/cloud/session/s1").unwrap();
        assert!(same_session_url(&a, &a));
        assert!(!same_session_url(&a, &tauri::Url::parse("https://example.test/cloud/session/s2").unwrap()));
        assert!(!same_session_url(&a, &tauri::Url::parse("https://other.test/cloud/session/s1").unwrap()));
        let script = embedded_script("https://example.test", "fake", None);
        assert!(script.contains("cloudcli:embedded-workspace"));
        let command = tab_script("https://example.test", "/cloud/session/s1", "git");
        assert!(command.contains("window.location.pathname"));
        assert!(command.contains("cloudcli:workspace-tab"));
        assert!(!command.contains("location.reload"));
    }
    #[test]
    fn labels_are_owner_scoped_and_cannot_target_main() {
        assert!(label("main").is_err());
        assert!(label("../main").is_err());
        assert_eq!(label("00000000-0000-4000-8000-000000000001").unwrap(),
            "cloudcli-embedded-00000000-0000-4000-8000-000000000001");
    }
}
