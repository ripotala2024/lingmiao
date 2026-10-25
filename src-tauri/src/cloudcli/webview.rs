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

/// 窗口 label。固定值，已存在则聚焦不重建——`build()` 对重复 label 返回 `Err`，
/// 不先查就建，第二次点入口得到的是一个错误弹窗而不是已开着的窗口。
pub(super) const WINDOW_LABEL: &str = "cloudcli-local";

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
    if !matches!(parsed.scheme(), "http" | "https") {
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

/// 打开（或聚焦）CloudCLI 窗口。
///
/// **必须是 `async`**：上游注释写明 Windows 上在同步命令里建窗口会死锁（wry#583）。
#[tauri::command]
pub async fn cloudcli_open_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    // 已存在则聚焦不重建：`build()` 对重复 label 返回 Err，不先查就建，第二次点
    // 入口得到的是一个错误提示而不是已经开着的那个窗口被拉到前面。
    //
    // **这一步必须在取 token 之前**：`launch_token` 可能发一次 `POST /api/auth/login`，
    // 而窗口已经开着时那次往返的结果没有用处（脚本只在建窗时注入）。放在后面还会
    // 把「查重 → 建窗」之间的窗口拉长一个网络往返，而查重本来就是为了防重复建窗。
    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    // 地址来源与 `cloudcli_auth_status` 一致（用户配置 > 服务 marker > 默认）。
    // 这不是风格统一：面板上「已连接 http://localhost:3001」与入口打开的地址必须是
    // 同一个，否则注入的 origin 和打开的 origin 不是一个。
    let base = tokio::task::spawn_blocking(|| super::resolve_base_url(super::load_config().as_ref()))
        .await
        .map_err(|e| e.to_string())?;
    let launch = resolve_launch(&base)?;
    let token = super::launch_token().await?;
    let script = injection_script(&launch.origin, &token);

    let url = tauri::Url::parse(&launch.url).map_err(|_| "cloudcli.launch.badAddress".to_string())?;
    WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))
        .title("CloudCLI")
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

#[cfg(test)]
mod tests {
    use super::*;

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
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "", "   ", "not a url"] {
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
    fn the_window_label_is_not_the_main_window() {
        // capabilities/default.json 的 windows 字段是 ["main"]。label 不是 main，
        // CloudCLI 页面就调不到灵妙的任何 Tauri 命令——那是我们要的隔离。
        // 叫成 "main" 既建不起来（label 重复）又会打开这道隔离。
        assert_ne!(WINDOW_LABEL, "main");
        assert!(!WINDOW_LABEL.is_empty());
    }
}
