use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::aes::Aes256;
use aes_gcm::{AesGcm, Nonce};
use flate2::read::GzDecoder;
use pbkdf2::pbkdf2_hmac;
use sha2::Sha256;
use std::io::Read;

// 与 lingmiao-ai-dev-helper/src/utils/cryptoHelper.ts 严格一致
const SALT: &[u8] = b"lingmiao-rainbow-bridge-2024";
const PBKDF2_ITERATIONS: u32 = 100_000;
const KEY_LENGTH: usize = 32;
const IV_LENGTH: usize = 16;
const AUTH_TAG_LENGTH: usize = 16;

// GCM 使用 16 字节 nonce（非标准 12），需自定义类型
type Aes256Gcm16 = AesGcm<Aes256, aes_gcm::aead::consts::U16>;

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

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn encrypt_and_compress(plain: &[u8], serial: &str) -> Vec<u8> {
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(plain).unwrap();
        let compressed = gz.finish().unwrap();

        let key = derive_key(serial);
        let cipher = Aes256Gcm16::new_from_slice(&key).unwrap();
        let iv = [7u8; IV_LENGTH]; // 固定 IV 便于测试
        let nonce = Nonce::<aes_gcm::aead::consts::U16>::from_slice(&iv);
        let ct_and_tag = cipher.encrypt(nonce, compressed.as_ref()).unwrap();

        // 输出布局 [IV | ciphertext | tag]；aes-gcm 的输出已是 ciphertext||tag
        let mut out = Vec::new();
        out.extend_from_slice(&iv);
        out.extend_from_slice(&ct_and_tag);
        out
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
}
