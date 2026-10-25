//! CloudCLI 的账号与凭据管理（设置面板卡片四）。
//!
//! 两种响应形状不要混（2026-10-25 在 1.37.5.4 上核实）：
//! - `/api/providers/*` 包 `{success, data}` 信封
//! - `/api/auth/*` 与 `/api/settings/*` **不包**，直接返回 `{success, user, token}`
//!   / `{success, apiKey}`（settings 路由是 `res.json(await operation(req))` 直出）
//!
//! 错误体统一是 `{success:false, error:{code, message, details}}`
//! （上游 `server/index.ts` 的全局 error 中间件）。

use serde::{Deserialize, Serialize};

/// 前端据此决定卡片四四个动作的可用性。
///
/// 服务不可达时 `reachable=false` 且其余为 `None`——**不报错**。
/// 服务没跑是常态（Review Focus 1），`credentialsSaved` 只看本地文件，不需要服务。
#[derive(Serialize, Debug, PartialEq)]
pub struct CloudCliAuthStatus {
    pub reachable: bool,
    /// `GET /api/auth/status` 的 `needsSetup`：true 表示还没注册过账号。
    #[serde(rename = "needsSetup")]
    pub needs_setup: Option<bool>,
    /// 本地 `~/.lingmiao/cloudcli.json` 是否已有完整凭据。
    #[serde(rename = "credentialsSaved")]
    pub credentials_saved: bool,
    /// 已存凭据能否登录成功。仅在「可达 + 有凭据」时才尝试，其余为 `None`。
    #[serde(rename = "loginOk")]
    pub login_ok: Option<bool>,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
}

/// 上游错误体：`{success:false, error:{code, message, details}}`。
#[derive(Deserialize)]
struct ApiErrorBody {
    error: Option<ApiErrorDetail>,
}

#[derive(Deserialize)]
struct ApiErrorDetail {
    code: Option<String>,
}

fn error_code(body: &str) -> Option<String> {
    serde_json::from_str::<ApiErrorBody>(body)
        .ok()?
        .error?
        .code
}

/// 注册失败的 HTTP 状态 + 错误码 → i18n key。
///
/// 返回 i18n key 而非英文原文：CloudCLI 是单用户硬锁，已注册时抛 403
/// `AUTH_USER_ALREADY_CONFIGURED`，而用户需要知道的是「改用手填或清空重置」，
/// 不是那句英文（Review Focus 3）。
pub(super) fn classify_register_error(status: u16, body: &str) -> &'static str {
    let code = error_code(body).unwrap_or_default();
    match (status, code.as_str()) {
        (403, _) | (409, _) | (_, "AUTH_USER_ALREADY_CONFIGURED") => {
            "cloudcli.register.alreadyConfigured"
        }
        (400, _) | (_, "AUTH_CREDENTIALS_TOO_SHORT") => "cloudcli.register.tooShort",
        _ => "cloudcli.register.failed",
    }
}

/// 登录失败的状态 → i18n key。`None` = 连接层失败（服务没跑）。
///
/// 「密码错」与「服务没开」对用户是两件完全不同的事，不能都显示成「连接失败」。
pub(super) fn classify_login_error(status: Option<u16>) -> &'static str {
    match status {
        None => "cloudcli.login.unreachable",
        Some(401) | Some(400) => "cloudcli.login.badCredentials",
        Some(_) => "cloudcli.login.failed",
    }
}

#[derive(Deserialize)]
struct AuthStatusBody {
    #[serde(rename = "needsSetup")]
    needs_setup: Option<bool>,
}

/// `GET /api/auth/status` 的 `needsSetup`。**不包 `{success,data}` 信封。**
pub(super) fn parse_needs_setup(body: &str) -> Result<bool, String> {
    serde_json::from_str::<AuthStatusBody>(body)
        .map_err(|e| format!("解析 auth status 失败: {e}"))?
        .needs_setup
        .ok_or_else(|| "auth status 响应缺少 needsSetup".to_string())
}

#[derive(Deserialize)]
struct ApiKeyBody {
    #[serde(rename = "apiKey")]
    api_key: Option<ApiKeyPayload>,
}

#[derive(Deserialize)]
struct ApiKeyPayload {
    #[serde(rename = "apiKey")]
    api_key: Option<String>,
}

/// `POST /api/settings/api-keys` 的 key 明文。
///
/// settings 路由走 `res.json` 直出，**没有 `data` 信封**，且 key 嵌在
/// `apiKey.apiKey`（外层是整条记录 `{id, keyName, apiKey}`）。
/// 按信封解或只取一层都拿不到 key。
pub(super) fn parse_api_key(body: &str) -> Result<String, String> {
    serde_json::from_str::<ApiKeyBody>(body)
        .map_err(|e| format!("解析 api key 响应失败: {e}"))?
        .api_key
        .and_then(|k| k.api_key)
        .filter(|k| !k.is_empty())
        .ok_or_else(|| "api key 响应缺少 apiKey".to_string())
}

/// `auth.db` 的备份路径：原名加时间戳后缀，留在原目录。
///
/// 重置不可逆，备份名不能撞已有备份（同一天多次重置），所以用 epoch ms 而非日期。
pub(super) fn backup_path_for(db: &std::path::Path, now_ms: i64) -> std::path::PathBuf {
    let name = db
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "auth.db".to_string());
    let parent = db.parent().unwrap_or(std::path::Path::new("."));
    parent.join(format!("{name}.backup-{now_ms}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn register_error_403_tells_user_to_hand_fill_or_reset() {
        // CloudCLI 单用户硬锁。把英文原文抛给用户没用——要告诉他出路是什么。
        assert_eq!(
            classify_register_error(403, r#"{"error":{"code":"AUTH_USER_ALREADY_CONFIGURED"}}"#),
            "cloudcli.register.alreadyConfigured"
        );
    }

    #[test]
    fn register_error_400_explains_length_rule() {
        // 服务端规则：用户名 >=3，密码 >=6
        assert_eq!(
            classify_register_error(400, r#"{"error":{"code":"AUTH_CREDENTIALS_TOO_SHORT"}}"#),
            "cloudcli.register.tooShort"
        );
    }

    #[test]
    fn register_error_reads_code_even_when_status_shifts() {
        // 上游若把已注册从 403 改成别的状态码，错误码仍能把用户导向正确出路
        assert_eq!(
            classify_register_error(422, r#"{"error":{"code":"AUTH_USER_ALREADY_CONFIGURED"}}"#),
            "cloudcli.register.alreadyConfigured"
        );
    }

    #[test]
    fn register_error_falls_back_for_unknown_status() {
        // 未知状态也必须给出一个 i18n key，不能把英文原文或空串丢给前端
        assert_eq!(
            classify_register_error(500, "boom"),
            "cloudcli.register.failed"
        );
    }

    #[test]
    fn login_failure_is_distinct_from_unreachable() {
        // 「密码错」与「服务没开」对用户是两件完全不同的事，不能都显示成「连接失败」
        assert_eq!(
            classify_login_error(Some(401)),
            "cloudcli.login.badCredentials"
        );
        assert_eq!(classify_login_error(None), "cloudcli.login.unreachable");
        assert_eq!(classify_login_error(Some(500)), "cloudcli.login.failed");
    }

    #[test]
    fn backup_path_keeps_original_and_adds_timestamp() {
        // 重置是不可逆操作，备份名不能撞已有备份
        let p = backup_path_for(std::path::Path::new("/h/.cloudcli/auth.db"), 1792900000000);
        assert!(p.to_string_lossy().contains("auth.db"));
        assert!(p.to_string_lossy().contains("1792900000000"));
        assert_ne!(p, std::path::Path::new("/h/.cloudcli/auth.db"));
        // 备份必须留在原目录，不能跑到别处（用户找不到）
        assert_eq!(p.parent(), Some(std::path::Path::new("/h/.cloudcli")));
    }

    #[test]
    fn backup_paths_differ_across_calls() {
        let a = backup_path_for(std::path::Path::new("/h/auth.db"), 1);
        let b = backup_path_for(std::path::Path::new("/h/auth.db"), 2);
        assert_ne!(a, b, "同一天两次重置不能互相覆盖备份");
    }

    #[test]
    fn api_key_response_has_no_data_envelope() {
        // /api/settings/* 走 res.json 直出，与 /api/providers 的 {success,data} 不同形状。
        // 当成信封解会拿不到 key。
        let raw = r#"{"success":true,"apiKey":{"id":7,"keyName":"lingmiao","apiKey":"ck_abc"}}"#;
        assert_eq!(parse_api_key(raw).expect("应解析"), "ck_abc");
    }

    #[test]
    fn api_key_parse_fails_loudly_on_envelope_shape() {
        // 若上游改成信封形状，必须报错而不是静默返回空串给用户去复制
        let raw = r#"{"success":true,"data":{"apiKey":"ck_abc"}}"#;
        assert!(parse_api_key(raw).is_err());
    }

    #[test]
    fn auth_status_response_has_no_data_envelope() {
        // /api/auth/status 同样不包信封（Global Constraints 明文）
        let raw = r#"{"needsSetup":false,"isAuthenticated":false}"#;
        assert!(!parse_needs_setup(raw).expect("应解析"));
        let raw2 = r#"{"needsSetup":true,"isAuthenticated":false}"#;
        assert!(parse_needs_setup(raw2).expect("应解析"));
    }

    #[test]
    fn error_code_survives_missing_error_object() {
        // 非 JSON 或结构不符时取码必须返回 None 而非 panic
        assert!(error_code("<html>502</html>").is_none());
        assert!(error_code("{}").is_none());
    }
}
