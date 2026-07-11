use tauri_plugin_opener::OpenerExt;

/// 用系统默认浏览器打开 URL。
/// 只允许 http / https scheme，拒绝其他 scheme 防止任意协议调用。
#[tauri::command]
pub async fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let scheme = url
        .split_once("://")
        .map(|(s, _)| s.to_ascii_lowercase())
        .unwrap_or_default();

    if scheme != "http" && scheme != "https" {
        return Err(format!("不允许的 URL scheme: {scheme}（仅支持 http/https）"));
    }

    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("打开 URL 失败: {e}"))
}
