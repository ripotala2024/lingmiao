//! CloudCLI 的 JWT 过期判定。**全是纯函数，不发请求、不碰网络。**
//!
//! 为什么需要它：`TOKEN_CACHE` 原本靠 401 自愈（请求被拒 → 清缓存 → 重登 → 重发）。
//! 对发请求的路径这够用，但**注入 webview 不发请求**，没有 401 可以触发自愈——
//! 注入一个过期 token，CloudCLI 前端的 `getStoredAuthToken` 会自己丢弃它并退回
//! 登录页，而灵妙这边毫不知情（面板上还写着「账号已连接」）。
//!
//! 不验签：签名校验是服务端的事，本地解析只决定「要不要先重登」。

/// 提前作废的余量。上游前端用 60 秒（`authToken.ts` 的 `TOKEN_EXPIRY_SKEW_MS`），
/// 我们取两倍：注入之后页面还要加载、还要发第一个请求，这段时间里 token 必须仍有效。
/// 判早的代价是多一次登录往返，判晚的代价是用户看到登录页——不对称，所以偏保守。
pub(super) const EXPIRY_SKEW_SECS: i64 = 120;

/// 取 payload 的 `exp`（秒）。形状不对一律 `None`。
pub(super) fn token_expires_at(token: &str) -> Option<i64> {
    use base64::Engine;

    let mut parts = token.split('.');
    let (_header, payload, signature) = (parts.next()?, parts.next()?, parts.next()?);
    // 三段以外（多一段或少一段）都不是 JWT。
    if parts.next().is_some() || signature.is_empty() {
        return None;
    }
    // JWT 规范就是 base64url 无 padding。**不要补 `=` 再试 STANDARD**——
    // 退化尝试只会让畸形输入更可能被解读成有效值。
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .ok()?;
    let value: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    value.get("exp")?.as_i64()
}

/// token 在 `now_secs` 这一刻是否还能用。`now` 作参数传入而非内部读时钟，
/// 否则这个函数不可测。
pub(super) fn token_usable(token: &str, now_secs: i64) -> bool {
    token_expires_at(token).is_some_and(|exp| exp - EXPIRY_SKEW_SECS > now_secs)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造一个 payload 为 `{"iat":..,"exp":..}` 的三段 token。签名段是占位符——
    /// 我们只解析 payload，从不验签（验签是服务端的事，本地解析只决定「要不要先重登」）。
    fn token_with_exp(exp: i64) -> String {
        use base64::Engine;
        let payload = format!(r#"{{"iat":{},"exp":{}}}"#, exp - 604_800, exp);
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload);
        format!("hdr.{b64}.sig")
    }

    #[test]
    fn reads_exp_out_of_the_payload() {
        assert_eq!(
            token_expires_at(&token_with_exp(1_800_000_000)),
            Some(1_800_000_000)
        );
    }

    #[test]
    fn a_token_valid_for_another_hour_is_usable() {
        let now = 1_800_000_000;
        assert!(token_usable(&token_with_exp(now + 3_600), now));
    }

    #[test]
    fn a_token_already_past_exp_is_not_usable() {
        // 进程开了 8 天的情形（JWT 7 天过期，Spec A §4）。注入过期 token 的表现是
        // CloudCLI 自己 getStoredAuthToken 丢弃它、退回登录页，而面板上写着「已连接」。
        let now = 1_800_000_000;
        assert!(!token_usable(&token_with_exp(now - 1), now));
    }

    #[test]
    fn a_token_inside_the_skew_window_is_already_treated_as_dead() {
        // 注入之后页面还要加载、还要发第一个请求。剩 30 秒不够，判成不可用、先重登。
        let now = 1_800_000_000;
        assert!(!token_usable(&token_with_exp(now + 30), now));
        assert!(token_usable(&token_with_exp(now + EXPIRY_SKEW_SECS + 10), now));
    }

    #[test]
    fn malformed_tokens_are_never_usable() {
        // 解析不出来时「保守沿用」会把一个坏 token 注进页面，用户看到登录页却不知道
        // 为什么；「保守重登」只多一次往返。所以一律不可用。
        let now = 1_800_000_000;
        for bad in ["", "not-a-jwt", "a.b", "a.b.c.d", "hdr.!!!notbase64!!!.sig"] {
            assert!(!token_usable(bad, now), "{bad} 不该被判为可用");
            assert_eq!(token_expires_at(bad), None, "{bad} 不该解析出 exp");
        }
    }

    #[test]
    fn a_payload_without_a_numeric_exp_is_not_usable() {
        use base64::Engine;
        let now = 1_800_000_000;
        for payload in [
            r#"{"iat":1}"#,
            r#"{"exp":"soon"}"#,
            r#"{"exp":null}"#,
            "[]",
        ] {
            let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload);
            let token = format!("hdr.{b64}.sig");
            assert_eq!(token_expires_at(&token), None, "payload={payload}");
            assert!(!token_usable(&token, now), "payload={payload}");
        }
    }
}
