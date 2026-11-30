//! Opt-in macOS child webview experiment. Default builds do not use unstable APIs.
use crate::storage::CloudCliProjectAssociation;
use serde::Deserialize;

pub(super) fn available() -> bool {
    cfg!(all(feature = "embedded-cloudcli", target_os = "macos"))
        && std::env::var("LINGMIAO_EXPERIMENTAL_EMBED").as_deref() == Ok("1")
}

#[cfg_attr(not(any(test, all(feature = "embedded-cloudcli", target_os = "macos"))), allow(dead_code))]
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct EmbedBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn valid_bounds(b: EmbedBounds, width: f64, height: f64) -> bool {
    [b.x, b.y, b.width, b.height, width, height].iter().all(|v| v.is_finite())
        && b.x >= 0.0 && b.y >= 0.0 && b.width >= 32.0 && b.height >= 32.0
        && b.x + b.width <= width + 1.0 && b.y + b.height <= height + 1.0
}

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
const PREFIX: &str = "cloudcli-embedded-";

#[cfg(any(test, all(feature = "embedded-cloudcli", target_os = "macos")))]
fn label(owner: &str) -> Result<String, String> {
    let id = uuid::Uuid::parse_str(owner).map_err(|_| "cloudcli.workspace.embedFailed".to_string())?;
    Ok(format!("{PREFIX}{id}"))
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
    if !available() || association.target != "local" { return Err("cloudcli.workspace.embedUnavailable".into()); }
    #[cfg(all(feature = "embedded-cloudcli", target_os = "macos"))]
    {
        use tauri::{Manager, LogicalPosition, LogicalSize, WebviewBuilder, WebviewUrl};
        let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
        let name = label(&owner)?;
        let (url, token) = super::workspace::verify_native_session(&association, &session_id).await?;
        let main = app.get_window("main").ok_or_else(|| "cloudcli.workspace.embedFailed".to_string())?;
        revoke_all(&app)?;
        let origin = url.origin().ascii_serialization();
        let script = super::webview::workspace_tool_script(&origin, &token, tool);
        let builder = WebviewBuilder::new(name, WebviewUrl::External(url))
            .incognito(true)
            .focused(false)
            .on_navigation(move |next| next.origin().ascii_serialization() == origin)
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .initialization_script(script);
        // Start off the content surface at minimum size; never expose a full
        // view before its owner confirms it is still mounted.
        let view = main.add_child(builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(1.0, 1.0))
            .map_err(|_| "cloudcli.workspace.embedFailed".to_string())?;
        if view.hide().is_err() {
            let _ = view.close();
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
        let window = view.window();
        let error = || "cloudcli.workspace.embedFailed".to_string();
        let size = window.inner_size().map_err(|_| error())?
            .to_logical::<f64>(window.scale_factor().map_err(|_| error())?);
        let Some(b) = bounds.filter(|b| valid_bounds(*b, size.width, size.height)) else {
            return view.hide().map_err(|_| error());
        };
        if view.set_bounds(Rect {
            position: LogicalPosition::new(b.x, b.y).into(),
            size: LogicalSize::new(b.width, b.height).into(),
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
        if let Some(view) = app.get_webview(&label(&owner)?) {
            view.hide().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
            view.close().map_err(|_| "cloudcli.workspace.embedCloseFailed".to_string())?;
        }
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
        let good = EmbedBounds { x: 120.0, y: 80.0, width: 400.0, height: 300.0 };
        assert!(valid_bounds(good, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { x: -1.0, ..good }, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { width: f64::NAN, ..good }, 900.0, 700.0));
        assert!(!valid_bounds(EmbedBounds { height: 900.0, ..good }, 900.0, 700.0));
    }
    #[test]
    fn labels_are_owner_scoped_and_cannot_target_main() {
        assert!(label("main").is_err());
        assert!(label("../main").is_err());
        assert_eq!(label("00000000-0000-4000-8000-000000000001").unwrap(),
            "cloudcli-embedded-00000000-0000-4000-8000-000000000001");
    }
}
