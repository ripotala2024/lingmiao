use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::aes::Aes256;
use aes_gcm::{AesGcm, Nonce};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use sha2::Sha256;
use std::io::Read;
use std::io::Write;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

// 与 lingmiao-ai-dev-helper/src/utils/cryptoHelper.ts 严格一致
const SALT: &[u8] = b"lingmiao-rainbow-bridge-2024";
const PBKDF2_ITERATIONS: u32 = 100_000;
const KEY_LENGTH: usize = 32;
const IV_LENGTH: usize = 16;
const AUTH_TAG_LENGTH: usize = 16;

// GCM 使用 16 字节 nonce（非标准 12），需自定义类型
type Aes256Gcm16 = AesGcm<Aes256, aes_gcm::aead::consts::U16>;

const OSS_BASE: &str = "https://lingmiao-download.oss-cn-beijing.aliyuncs.com/ccs";

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct LingmiaoCredentials {
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub git_token: String,
}

fn credentials_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("lingmiao.json"))
}

fn common_configs_cache_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("common_configs.json"))
}

fn derive_key(serial: &str) -> [u8; KEY_LENGTH] {
    let mut key = [0u8; KEY_LENGTH];
    pbkdf2_hmac::<Sha256>(serial.as_bytes(), SALT, PBKDF2_ITERATIONS, &mut key);
    key
}

/// 解密 [IV(16) | ciphertext | authTag(16)]，返回 gunzip 后的明文字节
pub fn decrypt_and_decompress(enc: &[u8], serial: &str) -> Result<Vec<u8>, String> {
    if enc.len() < IV_LENGTH + AUTH_TAG_LENGTH {
        return Err("加密数据过短".to_string());
    }
    let iv = &enc[..IV_LENGTH];
    let tag = &enc[enc.len() - AUTH_TAG_LENGTH..];
    let ciphertext = &enc[IV_LENGTH..enc.len() - AUTH_TAG_LENGTH];

    let key = derive_key(serial);
    let cipher = Aes256Gcm16::new_from_slice(&key).map_err(|e| e.to_string())?;
    let nonce = Nonce::<aes_gcm::aead::consts::U16>::from_slice(iv);

    // aes-gcm 期望 ciphertext||tag 拼接
    let mut buf = Vec::with_capacity(ciphertext.len() + tag.len());
    buf.extend_from_slice(ciphertext);
    buf.extend_from_slice(tag);

    let compressed = cipher
        .decrypt(nonce, buf.as_ref())
        .map_err(|_| "解密失败：序列号无效或数据损坏".to_string())?;

    let mut gz = GzDecoder::new(&compressed[..]);
    let mut out = Vec::new();
    gz.read_to_end(&mut out).map_err(|e| format!("解压失败: {e}"))?;
    Ok(out)
}

/// 压缩并加密：明文 -> gzip -> AES-256-GCM(随机16字节IV) -> [IV | ciphertext | authTag]
/// 与 decrypt_and_decompress 对称，输出布局与 TS 端、OSS 现存 .enc 逐字节一致。
pub fn encrypt_and_compress(plain: &[u8], serial: &str) -> Result<Vec<u8>, String> {
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(plain).map_err(|e| format!("压缩失败: {e}"))?;
    let compressed = gz.finish().map_err(|e| format!("压缩失败: {e}"))?;

    let mut iv = [0u8; IV_LENGTH];
    rand::thread_rng().fill_bytes(&mut iv);

    let key = derive_key(serial);
    let cipher = Aes256Gcm16::new_from_slice(&key).map_err(|e| e.to_string())?;
    let nonce = Nonce::<aes_gcm::aead::consts::U16>::from_slice(&iv);
    let ct_and_tag = cipher
        .encrypt(nonce, compressed.as_ref())
        .map_err(|_| "加密失败".to_string())?;

    let mut out = Vec::with_capacity(IV_LENGTH + ct_and_tag.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(&ct_and_tag);
    Ok(out)
}

#[tauri::command]
pub async fn save_lingmiao_credentials(api_key: String, serial: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = crate::storage::lingmiao_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = credentials_path()?;
        // 保留已有 git_token，仅更新 api_key/serial
        let git_token = if path.exists() {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str::<LingmiaoCredentials>(&raw).ok())
                .map(|c| c.git_token)
                .unwrap_or_default()
        } else {
            String::new()
        };
        let creds = LingmiaoCredentials { api_key, serial, git_token };
        let raw = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;
        std::fs::write(path, raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_lingmiao_credentials() -> Result<LingmiaoCredentials, String> {
    tokio::task::spawn_blocking(|| {
        let path = credentials_path()?;
        if !path.exists() {
            return Ok(LingmiaoCredentials::default());
        }
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 仅更新 git_token，保留已有 api_key/serial（读改写）
#[tauri::command]
pub async fn save_lingmiao_git_token(git_token: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = crate::storage::lingmiao_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = credentials_path()?;
        let mut creds: LingmiaoCredentials = if path.exists() {
            let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            serde_json::from_str(&raw).unwrap_or_default()
        } else {
            LingmiaoCredentials::default()
        };
        creds.git_token = git_token;
        let raw = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;
        std::fs::write(path, raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 同步读取 git_token（无则空串），供 lingmiao_init 注入使用。
pub fn load_git_token_blocking() -> String {
    credentials_path()
        .ok()
        .filter(|p| p.exists())
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<LingmiaoCredentials>(&raw).ok())
        .map(|c| c.git_token)
        .unwrap_or_default()
}

async fn download_enc(serial: &str, file: &str) -> Result<Vec<u8>, String> {
    if serial.is_empty()
        || !serial
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("序列号格式非法".to_string());
    }
    let url = format!("{OSS_BASE}/{serial}/{file}");
    let resp = reqwest::Client::new()
        .get(&url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("序列号无效或配置不存在".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

#[tauri::command]
pub async fn fetch_common_configs(serial: String) -> Result<serde_json::Value, String> {
    let enc = download_enc(&serial, "commonConfigs.enc").await?;
    let value = tokio::task::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let json_bytes = decrypt_and_decompress(&enc, &serial)?;
        let value: serde_json::Value =
            serde_json::from_slice(&json_bytes).map_err(|e| format!("解析失败: {e}"))?;
        let cache = common_configs_cache_path()?;
        if let Some(dir) = cache.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&cache, serde_json::to_string_pretty(&value).unwrap_or_default());
        Ok(value)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(value)
}

#[tauri::command]
pub async fn fetch_api_configs(serial: String) -> Result<serde_json::Value, String> {
    let enc = download_enc(&serial, "apiConfigs.enc").await?;
    let json_bytes = tokio::task::spawn_blocking(move || decrypt_and_decompress(&enc, &serial))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_slice(&json_bytes).map_err(|e| format!("解析失败: {e}"))
}

/// 判定是否需要当日刷新：mtime 缺失或不在「今天」（本地自然日）则需要刷新。
fn needs_daily_refresh(
    mtime: Option<std::time::SystemTime>,
    now: chrono::DateTime<chrono::Local>,
) -> bool {
    use chrono::{DateTime, Local};
    match mtime {
        None => true,
        Some(t) => {
            let mtime_local: DateTime<Local> = t.into();
            mtime_local.date_naive() != now.date_naive()
        }
    }
}

/// 每日首次启动时调用：当日未刷新则拉取 common_configs，
/// 若 acemcp 凭证变化且进程在跑则热重启。全程失败仅记日志，不向上抛断启动。
pub(crate) async fn run_daily_refresh() {
    let serial = match load_lingmiao_credentials().await {
        Ok(c) if !c.serial.is_empty() => c.serial,
        Ok(_) => return, // 未配置 serial，跳过
        Err(e) => {
            eprintln!("[daily-refresh] 读取凭证失败: {e}");
            return;
        }
    };

    // mtime 判定（文件不存在 -> None -> 需要刷新）
    let mtime = common_configs_cache_path()
        .ok()
        .and_then(|p| std::fs::metadata(p).ok())
        .and_then(|m| m.modified().ok());
    if !needs_daily_refresh(mtime, chrono::Local::now()) {
        return;
    }

    // 刷新前基线
    let old = crate::dev_tools::current_acemcp_credentials();

    if let Err(e) = fetch_common_configs(serial).await {
        eprintln!("[daily-refresh] 拉取 common_configs 失败: {e}");
        return; // 保留旧配置
    }

    // 刷新后新凭证
    let new = crate::dev_tools::current_acemcp_credentials();
    match crate::dev_tools::reload_acemcp_if_running(&old, &new.0, &new.1) {
        Ok(true) => eprintln!("[daily-refresh] acemcp 凭证已更新并重启"),
        Ok(false) => {}
        Err(e) => eprintln!("[daily-refresh] acemcp 重启失败: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_needs_daily_refresh() {
        use chrono::{Local, TimeZone};
        let now = Local.with_ymd_and_hms(2026, 6, 15, 9, 0, 0).unwrap();
        // 文件不存在 -> 需要刷新
        assert!(needs_daily_refresh(None, now));
        // mtime 同一天 -> 不需要
        let today = Local.with_ymd_and_hms(2026, 6, 15, 1, 0, 0).unwrap();
        assert!(!needs_daily_refresh(Some(today.into()), now));
        // mtime 昨天 -> 需要
        let yesterday = Local.with_ymd_and_hms(2026, 6, 14, 23, 59, 0).unwrap();
        assert!(needs_daily_refresh(Some(yesterday.into()), now));
    }

    fn encrypt_and_compress(plain: &[u8], serial: &str) -> Vec<u8> {
        super::encrypt_and_compress(plain, serial).unwrap()
    }

    #[test]
    fn test_encrypt_round_trip_random_iv() {
        let serial = "TEST-SERIAL-123";
        let plain = br#"{"acemcp":{"baseUrl":"https://x/","token":"t"}}"#;
        let enc = super::encrypt_and_compress(plain, serial).unwrap();
        let got = decrypt_and_decompress(&enc, serial).unwrap();
        assert_eq!(got, plain.to_vec());
    }

    #[test]
    fn test_encrypt_uses_random_iv() {
        let serial = "TEST-SERIAL-123";
        let plain = b"same plaintext";
        let a = super::encrypt_and_compress(plain, serial).unwrap();
        let b = super::encrypt_and_compress(plain, serial).unwrap();
        // 随机 IV ⇒ 两次密文必然不同；但都能解回同一明文
        assert_ne!(a, b, "IV 未随机化：两次加密结果相同");
        assert_eq!(decrypt_and_decompress(&a, serial).unwrap(), plain.to_vec());
        assert_eq!(decrypt_and_decompress(&b, serial).unwrap(), plain.to_vec());
    }

    #[test]
    fn test_decrypt_round_trip() {
        let serial = "TEST-SERIAL-123";
        let plain = br#"[{"name":"Claude","config":{"env":{"ANTHROPIC_BASE_URL":"https://api.nexus.lingmiaoai.com"},"model":"opus"}}]"#;
        let enc = encrypt_and_compress(plain, serial);
        let got = decrypt_and_decompress(&enc, serial).unwrap();
        assert_eq!(got, plain.to_vec());
    }

    #[test]
    fn test_wrong_serial_fails() {
        let enc = encrypt_and_compress(b"hello", "RIGHT");
        assert!(decrypt_and_decompress(&enc, "WRONG").is_err());
    }

    #[test]
    fn test_too_short_input() {
        // 长度不足 IV(16)+tag(16)，应命中"加密数据过短"分支
        assert!(decrypt_and_decompress(&[0u8; 10], "ANY").is_err());
    }

    #[test]
    fn test_tampered_ciphertext() {
        let serial = "TEST-SERIAL-123";
        let mut enc = encrypt_and_compress(b"hello world payload", serial);
        // 翻转密文区中间某字节（避开 IV 前 16 字节），破坏 GCM 完整性
        enc[20] ^= 0xFF;
        assert!(decrypt_and_decompress(&enc, serial).is_err());
    }

    #[test]
    fn test_credentials_git_token_default_and_roundtrip() {
        // 旧 JSON（无 git_token）反序列化应得空串，不报错
        let old: LingmiaoCredentials =
            serde_json::from_str(r#"{"api_key":"k","serial":"s"}"#).unwrap();
        assert_eq!(old.git_token, "");
        // 带 git_token 的往返
        let c = LingmiaoCredentials {
            api_key: "k".into(),
            serial: "s".into(),
            git_token: "ghp_xxx".into(),
        };
        let raw = serde_json::to_string(&c).unwrap();
        let back: LingmiaoCredentials = serde_json::from_str(&raw).unwrap();
        assert_eq!(back.git_token, "ghp_xxx");
    }
}
