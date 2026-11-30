//! 用户自备的远程 CloudCLI 服务器：条目的增删改查 + `GET /health` 探测。
//!
//! **纯函数与命令分明**（照 `webview.rs` / `install.rs` 的既有形状）：地址校验、id
//! 生成、health 响应解析全是纯函数，命令只做「读配置 → 调纯函数 → 写配置 / 发请求」。
//!
//! 远程条目能做的只有两件：连通性与版本探测、一键打开 + 自动登录。安装 / 更新 /
//! 服务启停 / 清空重置一律不可用——灵妙只能在本机执行命令，远程环境由用户自备
//! （Spec A §4 硬约束）。那四个动作本就属于本机卡片，所以远程卡片用一行说明表达，
//! 不渲染四个灰按钮。

use serde::Serialize;
use std::time::Duration;

use super::{
    config_path, invalidate_token, load_config_raw, write_config_at, CloudCliConfig, CloudCliRemote,
};

/// 探测远程机的超时。**比既有的 `REQUEST_TIMEOUT`（10 秒）短**：远程机不在局域网，
/// 关机时请求会一直挂到超时，而面板打开时要并行探 N 台。10 秒 × 一张卡片 = 用户盯着
/// 转圈十秒才知道那台机器关着。4 秒对一个跨公网的 `GET /health`（内存读）够用，
/// 而「关机」这个结论本身不需要等那么久。
const REMOTE_PROBE_TIMEOUT: Duration = Duration::from_secs(4);

/// `GET /health` 的结果。免认证端点，形状 `{status, timestamp, installMode, version}`。
#[derive(Serialize, Debug, PartialEq)]
pub struct RemoteHealth {
    pub reachable: bool,
    pub version: Option<String>,
    #[serde(rename = "installMode")]
    pub install_mode: Option<String>,
}

/// 给前端的条目形状。**不含密码**——密码永不出 Rust。
#[derive(Serialize, Debug, PartialEq)]
pub struct RemoteEntryView {
    pub id: String,
    pub name: String,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
    pub username: String,
}

fn entry_view(r: &CloudCliRemote) -> RemoteEntryView {
    RemoteEntryView {
        id: r.id.clone(),
        name: r.name.clone(),
        base_url: r.base_url.clone(),
        username: r.username.clone(),
    }
}

/// 校验并归一化用户填的地址，返回 `Url` 回取后的规范形式。
///
/// 四道校验与 `webview.rs::resolve_launch` 是同一组，但**不复用它**：那个函数的职责是
/// 「产出同源对」（返回 `Launch { url, origin }`），这里要的是「归一化后存盘的地址串」。
/// 让保存路径依赖打开路径的返回类型，会使以后改任一边都要动另一边。两者各自测，
/// 共同的真相是「只有 `Url` 能回答 origin 是什么」。
fn normalize_remote_address(raw: &str) -> Result<String, String> {
    const BAD: &str = "cloudcli.remote.badAddress";
    let parsed = tauri::Url::parse(raw.trim()).map_err(|_| BAD.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(BAD.into());
    }
    if parsed.host_str().unwrap_or("").is_empty()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(BAD.into());
    }
    // opaque origin 序列化成 "null"，那种地址没有可比对的 origin，守卫永不匹配。
    if parsed.origin().ascii_serialization() == "null" {
        return Err(BAD.into());
    }
    Ok(parsed.to_string())
}

/// 条目 id。**不用用户填的名字**（可改、可重复，而窗口 label 必须是 id 的确定函数）。
///
/// 时间戳前缀让 id 在日志与 window label 里可读（`cloudcli-remote-19a3f...`），
/// 唯一性由随机段保证。随机源的取值发生在命令里、以参数传进来，所以本函数可测。
fn new_remote_id(now_ms: i64, rand: u64) -> String {
    format!("{now_ms:x}-{rand:x}")
}

/// 解析 `GET /health` 的响应体。
///
/// 必须是 JSON object：`[]` 与裸串不算（反代配错时打到的可能是一个 HTML 登录页，
/// 那不算「在线」）。`reachable` 不从 body 读——body 能解析就说明连上了，
/// 由调用方按「请求有没有成功」填。
fn parse_health(body: &str) -> Option<RemoteHealth> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let obj = v.as_object()?;
    let text = |k: &str| {
        obj.get(k)
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    Some(RemoteHealth {
        reachable: true,
        version: text("version"),
        install_mode: text("installMode"),
    })
}

/// 按 id 替换或追加。
fn upsert_remote(list: &mut Vec<CloudCliRemote>, entry: CloudCliRemote) {
    match list.iter_mut().find(|r| r.id == entry.id) {
        Some(slot) => *slot = entry,
        None => list.push(entry),
    }
}

/// 写一份配置到真实路径。I/O 在 `spawn_blocking` 里跑，由调用方保证。
fn save(cfg: &CloudCliConfig) -> Result<(), String> {
    write_config_at(&config_path()?, cfg)
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

/// 列出已登记的远程条目。**不含密码**。
#[tauri::command]
pub async fn cloudcli_list_remotes() -> Result<Vec<RemoteEntryView>, String> {
    tokio::task::spawn_blocking(|| {
        load_config_raw()
            .map(|c| c.remotes.iter().map(entry_view).collect())
            .unwrap_or_default()
    })
    .await
    .map_err(|e| e.to_string())
}

/// 新增或更新一个条目，返回它的 id。
///
/// **不做 login 校验**，与本机的 `cloudcli_verify_and_save_credentials` 不同。这是对
/// 「凭据必须 login 校验成功才写盘」的**有意偏离**：那条约束的前提是「服务就在本机、
/// 现在就能校验」，而远程机是「我先在家里把地址和密码填好，到了公司再连」的用法——
/// 要求校验成功才允许保存，等于远程机没开机时根本填不进去。补偿是保存后探一次
/// health 并把结果显示出来（在线/离线/版本），凭据对不对要等真正打开时才知道。
#[tauri::command]
pub async fn cloudcli_save_remote(
    app: tauri::AppHandle,
    id: Option<String>,
    name: String,
    base_url: String,
    username: String,
    password: String,
) -> Result<String, String> {
    // 先校验地址，失败直接返回、不碰文件。
    let base_url = normalize_remote_address(&base_url)?;
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("cloudcli.remote.nameRequired".into());
    }
    let username = username.trim().to_string();
    if username.is_empty() {
        return Err("cloudcli.remote.usernameRequired".into());
    }

    let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
    if let Some(id) = id.as_deref() {
        if id == "local" || id.is_empty() { return Err("cloudcli.remote.notFound".into()); }
        super::webview::revoke_remote_windows(&app, id)?;
    }
    let now_ms = chrono::Utc::now().timestamp_millis();
    let rand: u64 = rand::random();

    let (entry_id, target) = tokio::task::spawn_blocking(move || {
        let mut cfg = load_config_raw().unwrap_or_else(|| CloudCliConfig {
            base_url: String::new(),
            username: String::new(),
            password: String::new(),
            remotes: Vec::new(),
        });
        // 编辑态的空密码表示「不改密码」——从既有条目取回来，而不是存一个空串
        // （前端拿不到密码，所以它只能把空值传上来）。
        let existing = id
            .as_ref()
            .and_then(|i| cfg.remotes.iter().find(|r| &r.id == i).cloned());
        let password = if password.is_empty() {
            existing
                .as_ref()
                .map(|r| r.password.clone())
                .ok_or_else(|| "cloudcli.remote.passwordRequired".to_string())?
        } else {
            password
        };
        if id.is_some() && existing.is_none() {
            return Err("cloudcli.remote.notFound".into());
        }
        let entry_id = match id {
            Some(i) => i,
            None => new_remote_id(now_ms, rand),
        };
        // 旧地址/旧用户名的缓存键与新的可能不同，两个都要作废：改了地址时旧键
        // 留着无害但永不命中，改了密码时新键下的旧 token 才是「改完密码还是打不开」。
        let mut stale = vec![(base_url.clone(), username.clone())];
        if let Some(old) = existing.as_ref() {
            stale.push((old.base_url.clone(), old.username.clone()));
        }
        upsert_remote(
            &mut cfg.remotes,
            CloudCliRemote {
                id: entry_id.clone(),
                name,
                base_url,
                username,
                password,
            },
        );
        save(&cfg)?;
        Ok::<_, String>((entry_id, stale))
    })
    .await
    .map_err(|e| e.to_string())??;

    for (base, user) in target {
        invalidate_token(&base, &user);
    }
    Ok(entry_id)
}

/// 删除一个条目。
///
/// Revoke this target's windows under the shared credential-write gate before deleting.
#[tauri::command]
pub async fn cloudcli_delete_remote(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if id == "local" || id.is_empty() { return Err("cloudcli.remote.notFound".into()); }
    let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
    super::webview::revoke_remote_windows(&app, &id)?;
    let stale = tokio::task::spawn_blocking(move || {
        let Some(mut cfg) = load_config_raw() else {
            // 没有配置文件 → 这个条目本来就不存在。删除是幂等的。
            return Ok::<_, String>(None);
        };
        let gone = cfg.remotes.iter().find(|r| r.id == id).cloned();
        cfg.remotes.retain(|r| r.id != id);
        save(&cfg)?;
        Ok(gone.map(|r| (r.base_url, r.username)))
    })
    .await
    .map_err(|e| e.to_string())??;

    // 凭据已删，缓存里那个 token 不该再被任何路径取到。
    if let Some((base, user)) = stale {
        invalidate_token(&base, &user);
    }
    Ok(())
}

/// 探一台远程机的连通性与版本。
///
/// **永不因远程机不可达而 `Err`**（约束①的语义对远程条目同样成立——人家关机是常态）：
/// 返回 `reachable: false`。只有「id 找不到」才 `Err`。
#[tauri::command]
pub async fn cloudcli_remote_health(id: String) -> Result<RemoteHealth, String> {
    let base = tokio::task::spawn_blocking(move || {
        load_config_raw()
            .and_then(|c| c.remotes.iter().find(|r| r.id == id).map(|r| r.base_url.clone()))
            .ok_or_else(|| "cloudcli.remote.notFound".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    let url = format!("{}/health", base.trim_end_matches('/'));
    let client = reqwest::Client::new();
    let resp = client.get(&url).timeout(REMOTE_PROBE_TIMEOUT).send().await;
    let offline = RemoteHealth {
        reachable: false,
        version: None,
        install_mode: None,
    };
    let Ok(resp) = resp else { return Ok(offline) };
    if !resp.status().is_success() {
        return Ok(offline);
    }
    let body = resp.text().await.unwrap_or_default();
    Ok(parse_health(&body).unwrap_or(offline))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn remote(id: &str, name: &str) -> CloudCliRemote {
        CloudCliRemote {
            id: id.into(),
            name: name.into(),
            base_url: "https://box.example.com".into(),
            username: "u".into(),
            password: "p".into(),
        }
    }

    /// 对本机真实服务联调（把 `localhost:3001` 当成一台「远程机」）。
    ///
    /// `parse_health` 的形状断言来自 Spec A §5.4 的文档，这条验的是**真服务真的这么答**。
    #[tokio::test]
    #[ignore = "需要本机 CloudCLI 服务，手动联调用"]
    async fn live_health_parses_the_real_servers_response() {
        let client = reqwest::Client::new();
        let resp = client
            .get("http://localhost:3001/health")
            .timeout(REMOTE_PROBE_TIMEOUT)
            .send()
            .await
            .expect("服务该在跑");
        assert!(resp.status().is_success(), "status={}", resp.status());
        let body = resp.text().await.unwrap();
        eprintln!("真实 /health 响应 = {body}");
        let h = parse_health(&body).expect("真服务的响应必须能被 parse_health 解析");
        assert!(h.reachable);
        eprintln!(
            "解析出 version={:?} install_mode={:?}",
            h.version, h.install_mode
        );
    }

    /// 关机的远程机：**必须在探测超时内放手，而不是挂到既有的 10 秒**。
    ///
    /// 这是 `REMOTE_PROBE_TIMEOUT` 存在的全部理由（关机的远程机 × N 台 = 用户盯着
    /// 转圈 10N 秒），而一个常量值本身测不出来——只有真发一次请求才算证实。
    #[tokio::test]
    #[ignore = "打一个不可达地址，手动联调用"]
    async fn live_an_unreachable_host_gives_up_within_the_probe_timeout() {
        // 192.0.2.0/24 是 RFC 5737 保留的测试网段，保证不可达（会超时而非立刻被拒）。
        let started = std::time::Instant::now();
        let client = reqwest::Client::new();
        let r = client
            .get("http://192.0.2.1:3001/health")
            .timeout(REMOTE_PROBE_TIMEOUT)
            .send()
            .await;
        let elapsed = started.elapsed();
        assert!(r.is_err(), "不可达地址不该成功");
        eprintln!("不可达地址耗时 = {elapsed:?}（上限 {REMOTE_PROBE_TIMEOUT:?}）");
        assert!(
            elapsed < Duration::from_secs(6),
            "探测超时没生效，耗时 {elapsed:?}",
        );
    }

    #[test]
    fn an_address_without_a_port_keeps_the_origin_portless() {
        // Review Focus 2：443 不出现在序列化后的 origin 里。归一化必须走 Url 回取，
        // 不能自己拼 scheme://host:port —— 拼出来的 "https://box.example.com:443"
        // 与页面里 window.location.origin 的 "https://box.example.com" 不等，
        // 守卫永不匹配，脚本一次也不执行，自动登录静默失效。
        let a = normalize_remote_address("https://box.example.com").unwrap();
        let origin = tauri::Url::parse(&a)
            .unwrap()
            .origin()
            .ascii_serialization();
        assert_eq!(origin, "https://box.example.com");
        assert!(!origin.contains("443"));
    }

    #[test]
    fn a_nonstandard_port_stays_in_the_origin() {
        let a = normalize_remote_address("http://192.168.5.21:3001").unwrap();
        let origin = tauri::Url::parse(&a)
            .unwrap()
            .origin()
            .ascii_serialization();
        assert_eq!(origin, "http://192.168.5.21:3001");
    }

    #[test]
    fn malformed_addresses_are_rejected_at_save_time() {
        // Review Focus 3：手填比 marker 文件更容易出垃圾。在保存时就拒绝并说明，
        // 而不是存下来等用户点击时才失败——那时的失败看起来像「远程机有问题」。
        for bad in [
            "",
            "   ",
            "box.example.com",              // 无 scheme：Url::parse 直接失败
            "ssh://box.example.com",        // 非 http(s)：打不开，还会把 token 注入奇怪上下文
            "file:///etc/passwd",
            "javascript:alert(1)",
            "http://",                      // 空 host
            "http://box.example.com：3001", // 全角冒号（中文输入法下极易发生）
            "https://user:pass@box.example.com", // 不把凭据放进地址
            "https://box.example.com?redirect=/login", // 不把查询串带进窗口导航
            "https://box.example.com/#fragment", // 不把片段当成服务地址
        ] {
            assert!(normalize_remote_address(bad).is_err(), "{bad:?} 不该被接受");
        }
    }

    #[test]
    fn surrounding_whitespace_is_trimmed_rather_than_rejected() {
        // 从别处复制地址几乎总会带空格。拒绝它是正确但刻薄的——trim 一下就能用。
        assert_eq!(
            normalize_remote_address("  https://box.example.com  ").unwrap(),
            normalize_remote_address("https://box.example.com").unwrap(),
        );
    }

    #[test]
    fn two_entries_created_in_the_same_millisecond_get_different_ids() {
        // id 决定窗口 label（Task 3）。撞 id 的后果是两台机器共用一个窗口 label：
        // 开了第一台之后点第二台只会把第一台的窗口拉到前面，而用户以为打开了第二台。
        assert_ne!(
            new_remote_id(1_700_000_000_000, 1),
            new_remote_id(1_700_000_000_000, 2)
        );
    }

    #[test]
    fn an_id_is_safe_to_use_in_a_window_label() {
        // label 必须永不是 "main"（lib.rs 的 hide-on-close 守卫按它判），
        // 且只含 label 能接受的字符——id 由我们生成所以这是构造保证，但它直接
        // 决定窗口能不能建起来，值得钉住。
        let id = new_remote_id(1_700_000_000_000, 42);
        assert!(!id.is_empty());
        assert_ne!(id, "main");
        assert!(id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    }

    #[test]
    fn health_is_parsed_from_the_documented_shape() {
        // 实测形状（Spec A §5.4）：{status, timestamp, installMode, version}，免认证。
        let h = parse_health(
            r#"{"status":"ok","timestamp":"2026-10-28T00:00:00Z","installMode":"npm","version":"1.37.5"}"#,
        )
        .expect("标准形状必须能解析");
        assert_eq!(h.version.as_deref(), Some("1.37.5"));
        assert_eq!(h.install_mode.as_deref(), Some("npm"));
    }

    #[test]
    fn a_health_body_missing_the_version_still_counts_as_reachable() {
        // 远程机可能是旧版、可能被反代改过响应。能连上就是能连上——
        // 把「连上了但没版本号」显示成离线会让用户去排查一个不存在的网络问题。
        let h = parse_health(r#"{"status":"ok"}"#).expect("缺字段不该整体失败");
        assert!(h.version.is_none());
    }

    #[test]
    fn garbage_is_not_a_health_response() {
        // 反代配错时打到的可能是一个 HTML 登录页。那不算「在线」。
        for bad in ["", "not json", "<html>nope</html>", "[]"] {
            assert!(parse_health(bad).is_none(), "{bad:?} 不该解析成 health");
        }
    }

    #[test]
    fn saving_an_existing_id_replaces_it_instead_of_adding_a_duplicate() {
        let mut list = vec![remote("r1", "box"), remote("r2", "vps")];
        upsert_remote(&mut list, remote("r1", "box-renamed"));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "box-renamed");
    }

    #[test]
    fn an_entry_view_never_carries_the_password() {
        // 密码永不出 Rust。前端只拿名字/地址/用户名——序列化里出现密码串就是
        // 把它送进了 webview 的内存与 devtools 可见范围。
        let json = serde_json::to_string(&entry_view(&remote("r1", "box"))).unwrap();
        assert!(!json.contains("\"p\""), "{json}");
        assert!(!json.contains("password"), "{json}");
        assert!(json.contains("baseUrl"));
    }
}
