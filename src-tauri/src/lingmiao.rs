use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::storage::{atomic_write, lingmiao_dir};

/// 编译期内置的 Fable5 系统提示词（源文件位于 src-tauri/assets/）。
const FABLE5_BUILTIN: &str = include_str!("../assets/CLAUDE-FABLE-5.md");
/// 内置提示词版本号。调整 assets/CLAUDE-FABLE-5.md 内容时必须 +1，
/// 否则已释放且用户未改过的文件不会被升级。
const FABLE5_VERSION: u32 = 1;

const PROMPT_FILE_NAME: &str = "CLAUDE-FABLE-5.md";
const META_FILE_NAME: &str = ".CLAUDE-FABLE-5.meta.json";

#[derive(Serialize, Deserialize)]
struct Fable5Meta {
    version: u32,
    sha256: String,
}

fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// 确保 ~/.lingmiao/CLAUDE-FABLE-5.md 存在并按版本策略更新，返回其绝对路径。
/// 策略（方案 A）：
/// 1. 文件不存在 → 释放内置内容 + 写 sidecar。
/// 2. 文件存在 + sidecar.sha256 == 当前文件 sha（用户未改）+ sidecar.version < 内置版本 → 升级覆盖。
/// 3. 文件存在 + 当前文件 sha != sidecar.sha256（用户改过）→ 不动。
/// 4. sidecar 缺失/损坏 → 视为用户文件，仅当主文件缺失才释放。
pub fn ensure_fable5_prompt() -> Result<PathBuf, String> {
    let dir = lingmiao_dir()?;
    ensure_in_dir(&dir)
}

fn ensure_in_dir(dir: &std::path::Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let prompt_path = dir.join(PROMPT_FILE_NAME);
    let meta_path = dir.join(META_FILE_NAME);
    let builtin_sha = sha256_hex(FABLE5_BUILTIN);

    if !prompt_path.exists() {
        release(&prompt_path, &meta_path, &builtin_sha)?;
        return Ok(prompt_path);
    }

    let current = std::fs::read_to_string(&prompt_path).map_err(|e| e.to_string())?;
    let current_sha = sha256_hex(&current);
    let meta: Option<Fable5Meta> = std::fs::read_to_string(&meta_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok());

    if let Some(meta) = meta {
        // 用户未改过(sha 一致) 且 内置版本更新 → 升级
        if meta.sha256 == current_sha && meta.version < FABLE5_VERSION {
            release(&prompt_path, &meta_path, &builtin_sha)?;
        }
    }
    // 其余情况(用户改过 / sidecar 缺失 / 同版本) → 保持不动
    Ok(prompt_path)
}

fn release(
    prompt_path: &std::path::Path,
    meta_path: &std::path::Path,
    sha: &str,
) -> Result<(), String> {
    atomic_write(prompt_path, FABLE5_BUILTIN)?;
    let meta = Fable5Meta {
        version: FABLE5_VERSION,
        sha256: sha.to_string(),
    };
    let raw = serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?;
    atomic_write(meta_path, &raw)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(p: &std::path::Path) -> String {
        std::fs::read_to_string(p).unwrap()
    }

    #[test]
    fn releases_when_absent() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), FABLE5_BUILTIN);
        let meta: Fable5Meta = serde_json::from_str(&read(&dir.join(META_FILE_NAME))).unwrap();
        assert_eq!(meta.version, FABLE5_VERSION);
        assert_eq!(meta.sha256, sha256_hex(FABLE5_BUILTIN));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn upgrades_when_unmodified_and_older() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // 模拟旧版本：写入旧内容 + sidecar version=0 且 sha 与旧内容一致（未改过）
        let old = "OLD PROMPT";
        atomic_write(&dir.join(PROMPT_FILE_NAME), old).unwrap();
        let meta = Fable5Meta {
            version: 0,
            sha256: sha256_hex(old),
        };
        atomic_write(
            &dir.join(META_FILE_NAME),
            &serde_json::to_string(&meta).unwrap(),
        )
        .unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), FABLE5_BUILTIN); // 已升级
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_user_modified() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // sidecar 记录旧 sha，但文件已被用户改成别的内容（sha 不符）
        let user = "USER EDITED";
        atomic_write(&dir.join(PROMPT_FILE_NAME), user).unwrap();
        let meta = Fable5Meta {
            version: 0,
            sha256: sha256_hex("SOMETHING ELSE"),
        };
        atomic_write(
            &dir.join(META_FILE_NAME),
            &serde_json::to_string(&meta).unwrap(),
        )
        .unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), user); // 不覆盖
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_when_same_version() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        let path = ensure_in_dir(&dir).unwrap(); // 首次释放，version=当前
        let before = read(&path);
        let again = ensure_in_dir(&dir).unwrap(); // 同版本再调
        assert_eq!(read(&again), before);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_when_sidecar_missing() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let user = "USER FILE NO SIDECAR";
        atomic_write(&dir.join(PROMPT_FILE_NAME), user).unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), user); // sidecar 缺失视为用户文件，不覆盖
        std::fs::remove_dir_all(&dir).ok();
    }
}
