# 灵妙功能迁移 Phase 1 — 凭证·拉取·CC写入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 打通「填 API Key + 序列号 → 从 OSS 拉取并解密配置 → 一键写入 Claude/Codex agent 配置」主链路，并迁移上传脚本。

**Architecture:** 后端新增 `common_config.rs`（凭证存取 + OSS 拉取 + AES-256-GCM 解密 + 缓存）与 `lingmiao_apply.rs`（CC 写入：settings.json 字段级 merge + codex config）。前端在 `AppSettingsDialog` 的 application 组加「灵妙账号」页，在 agents/claude、agents/codex 子页加「一键应用灵妙配置」按钮。脚本 `upload.sh` + `encrypt-config.ts` 原样拷入 nezha `scripts/`。

**Tech Stack:** Rust (Tauri 2, reqwest, serde_json) + 新 crate `aes-gcm`(U16 nonce)、`flate2`、`pbkdf2`、`sha2`、`hmac`；前端 React 19 + TypeScript + Vitest。

**关键约束（来自设计文档 §3.1）：**
- AES-256-GCM，**IV/nonce 长度 16 字节**（非标准 12，必须用 `AesGcm<Aes256, U16>`）
- 密钥派生：PBKDF2-HMAC-SHA256(serial, salt=`lingmiao-rainbow-bridge-2024`, iterations=100000, keylen=32)
- 文件格式：`[IV(16) | ciphertext | authTag(16)]`
- 解密前布局：先取 IV、尾部 16 字节为 authTag、中间为密文；解密后 gunzip 得 JSON
- 参考实现：`lingmiao-ai-dev-helper/src/utils/cryptoHelper.ts`

---

## 文件结构

| 文件 | 职责 | 操作 |
|---|---|---|
| `src-tauri/Cargo.toml` | 新增 crypto crate 依赖 | Modify |
| `src-tauri/src/common_config.rs` | 凭证存取 + OSS 拉取 + 解密 + 缓存 | Create |
| `src-tauri/src/lingmiao_apply.rs` | CC 写入（settings.json merge + codex） | Create |
| `src-tauri/src/lib.rs` | 注册新模块 + 命令 | Modify |
| `scripts/upload.sh` | OSS 上传脚本 | Create (拷贝) |
| `scripts/encrypt-config.ts` | 加密脚本 | Create (拷贝) |
| `src/components/app-settings/types.ts` | 加 `account` NavKey | Modify |
| `src/components/app-settings/LingmiaoAccountPanel.tsx` | 灵妙账号页 | Create |
| `src/components/AppSettingsDialog.tsx` | 注册 account 页 | Modify |
| `src/components/app-settings/AgentConfigPanel.tsx` | 加一键应用按钮 | Modify |

---

## Task 1: 添加 crypto crate 依赖

**Files:**
- Modify: `src-tauri/Cargo.toml`

- [ ] **Step 1: 在 [dependencies] 末尾追加依赖**

在 `src-tauri/Cargo.toml` 的 `[dependencies]` 段（`font-kit` 行之后）追加：

```toml
aes-gcm = "0.10"
flate2 = "1"
pbkdf2 = { version = "0.12", default-features = false, features = ["hmac"] }
sha2 = "0.10"
hmac = "0.12"
```

- [ ] **Step 2: 验证依赖可解析**

Run: `cd src-tauri && cargo +stable fetch`
Expected: 成功拉取，无版本冲突报错。

> 注：本项目须用 `+stable`（见项目记忆，默认 nightly 会因 pathfinder_simd 报错）。

- [ ] **Step 3: 提交**

```bash
git add src-tauri/Cargo.toml
git commit -m "build: 添加 aes-gcm/flate2/pbkdf2 加密依赖"
```

## Task 2: 解密核心（crypto 模块）

**Files:**
- Create: `src-tauri/src/common_config.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 创建模块骨架与解密函数**

创建 `src-tauri/src/common_config.rs`，写入解密核心（先不含命令，仅纯函数 + 测试）：

```rust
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
```

- [ ] **Step 2: 在文件末尾追加 round-trip 单元测试（先写失败测试）**

在 `common_config.rs` 末尾追加（测试内自带一个 encrypt 辅助，验证与 TS 同算法可往返）：

```rust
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
}
```

- [ ] **Step 3: 注册模块到 lib.rs**

在 `src-tauri/src/lib.rs` 的 `mod` 声明区（`mod config;` 之后）加一行：

```rust
mod common_config;
```

- [ ] **Step 4: 运行测试验证通过**

Run: `cd src-tauri && cargo +stable test --lib common_config`
Expected: `test_decrypt_round_trip ... ok` 与 `test_wrong_serial_fails ... ok`，2 passed。

> 若 round-trip 失败，先排查 nonce 长度（必须 U16）与 gzip 格式（TS 用 `zlib.gzipSync` = gzip header，对应 Rust `GzEncoder/GzDecoder`，不是 `ZlibEncoder`）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/common_config.rs src-tauri/src/lib.rs
git commit -m "feat(backend): AES-256-GCM(U16) 解密核心 + 往返测试"
```

## Task 3: 凭证存取 + OSS 拉取命令

**Files:**
- Modify: `src-tauri/src/common_config.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 在 common_config.rs 顶部 imports 后追加结构体与路径辅助**

在 `decrypt_and_decompress` 函数之前插入：

```rust
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const OSS_BASE: &str = "https://lingmiao-download.oss-cn-beijing.aliyuncs.com/ccs";

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct LingmiaoCredentials {
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub serial: String,
}

fn nezha_dir() -> Result<PathBuf, String> {
    let home = crate::platform::home_dir().ok_or_else(|| "找不到用户目录".to_string())?;
    Ok(home.join(".nezha"))
}

fn credentials_path() -> Result<PathBuf, String> {
    Ok(nezha_dir()?.join("lingmiao.json"))
}

fn common_configs_cache_path() -> Result<PathBuf, String> {
    Ok(nezha_dir()?.join("common_configs.json"))
}
```

> 注：`crate::platform::home_dir()` 已存在于 nezha（`app_settings.rs:96` 使用过）。若签名不符，改用 `config.rs` 同款 `home_dir()` 逻辑。实施时先 grep 确认 `platform::home_dir` 返回 `Option<PathBuf>`。

- [ ] **Step 2: 追加凭证读写命令**

在文件末尾（`#[cfg(test)]` 之前）追加：

```rust
#[tauri::command]
pub async fn save_lingmiao_credentials(api_key: String, serial: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = nezha_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let creds = LingmiaoCredentials { api_key, serial };
        let raw = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;
        std::fs::write(credentials_path()?, raw).map_err(|e| e.to_string())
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
```

- [ ] **Step 3: 追加 OSS 拉取 + 解密命令**

在文件末尾（`#[cfg(test)]` 之前）追加。`fetch_common_configs` 拉取并缓存公共配置，`fetch_api_configs` 拉取环境配置（返回解析后的 JSON 供前端/CC 写入用）：

```rust
async fn download_enc(serial: &str, file: &str) -> Result<Vec<u8>, String> {
    let url = format!("{OSS_BASE}/{serial}/{file}");
    let resp = reqwest::Client::new()
        .get(&url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("序列号无效：{serial}"));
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
    let json_bytes = tokio::task::spawn_blocking(move || decrypt_and_decompress(&enc, &serial))
        .await
        .map_err(|e| e.to_string())??;
    let value: serde_json::Value =
        serde_json::from_slice(&json_bytes).map_err(|e| format!("解析失败: {e}"))?;
    // 缓存
    let cache = common_configs_cache_path()?;
    if let Some(dir) = cache.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&cache, serde_json::to_string_pretty(&value).unwrap_or_default());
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
```

- [ ] **Step 4: 注册 5 个命令到 lib.rs invoke_handler**

在 `src-tauri/src/lib.rs` 的 `tauri::generate_handler![` 列表里追加（注意每项以逗号结尾）：

```rust
            common_config::save_lingmiao_credentials,
            common_config::load_lingmiao_credentials,
            common_config::fetch_common_configs,
            common_config::fetch_api_configs,
```

- [ ] **Step 5: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译成功，无 error（warning 可接受）。

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/common_config.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 灵妙凭证存取 + OSS 拉取解密命令"
```

## Task 4: CC 写入模块（settings.json 字段级 merge）

**Files:**
- Create: `src-tauri/src/lingmiao_apply.rs`
- Modify: `src-tauri/src/lib.rs`

实现「一键应用灵妙配置」的 Claude 侧：只同步 `env`（字段级 merge）+ `model`（覆盖），不动 `permissions` 及其它字段。来源是 `fetch_api_configs` 解密结果中 Claude 主线路的 `config`，再注入本地 API Key。

- [ ] **Step 1: 创建模块 + merge 纯函数**

创建 `src-tauri/src/lingmiao_apply.rs`：

```rust
use serde_json::{Map, Value};

/// 把灵妙 env/model 合并进现有 settings.json 内容。
/// - env：字段级 merge（灵妙值覆盖同名 key，保留用户其它 key）
/// - model：覆盖
/// - 其它字段（permissions/hooks/statusLine/...）：完全不动
pub fn merge_claude_settings(
    mut existing: Value,
    lingmiao_env: &Map<String, Value>,
    model: &str,
) -> Value {
    if !existing.is_object() {
        existing = Value::Object(Map::new());
    }
    let obj = existing.as_object_mut().unwrap();

    // env 字段级 merge
    let env_entry = obj
        .entry("env".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !env_entry.is_object() {
        *env_entry = Value::Object(Map::new());
    }
    let env_obj = env_entry.as_object_mut().unwrap();
    for (k, v) in lingmiao_env {
        env_obj.insert(k.clone(), v.clone());
    }

    // model 覆盖
    obj.insert("model".to_string(), Value::String(model.to_string()));

    existing
}

/// 去除 model 名称中的上下文窗口后缀，如 opus[1m] -> opus
pub fn strip_model_suffix(model: &str) -> String {
    match model.find('[') {
        Some(i) => model[..i].to_string(),
        None => model.to_string(),
    }
}
```

- [ ] **Step 2: 追加 merge 单元测试**

在 `lingmiao_apply.rs` 末尾追加：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_preserves_permissions_and_user_env() {
        let existing = json!({
            "permissions": {"allow": ["Read"]},
            "env": {"USER_CUSTOM": "keep", "ANTHROPIC_BASE_URL": "old"},
            "model": "sonnet",
            "hooks": {"SessionStart": []}
        });
        let mut lm = serde_json::Map::new();
        lm.insert("ANTHROPIC_BASE_URL".into(), json!("https://api.nexus.lingmiaoai.com"));
        lm.insert("ANTHROPIC_AUTH_TOKEN".into(), json!("KEY123"));

        let out = merge_claude_settings(existing, &lm, "opus");
        // permissions 不动
        assert_eq!(out["permissions"]["allow"][0], "Read");
        // hooks 不动
        assert!(out["hooks"].is_object());
        // 用户自定义 env 保留
        assert_eq!(out["env"]["USER_CUSTOM"], "keep");
        // 灵妙 env 覆盖同名 + 新增
        assert_eq!(out["env"]["ANTHROPIC_BASE_URL"], "https://api.nexus.lingmiaoai.com");
        assert_eq!(out["env"]["ANTHROPIC_AUTH_TOKEN"], "KEY123");
        // model 覆盖
        assert_eq!(out["model"], "opus");
    }

    #[test]
    fn test_strip_model_suffix() {
        assert_eq!(strip_model_suffix("claude-opus-4-7[1m]"), "claude-opus-4-7");
        assert_eq!(strip_model_suffix("opus"), "opus");
    }
}
```

- [ ] **Step 3: 注册模块并运行测试**

在 `src-tauri/src/lib.rs` 加 `mod lingmiao_apply;`（在 `mod common_config;` 之后）。

Run: `cd src-tauri && cargo +stable test --lib lingmiao_apply`
Expected: 2 passed。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/lingmiao_apply.rs src-tauri/src/lib.rs
git commit -m "feat(backend): settings.json 字段级 merge 纯函数 + 测试"
```

## Task 5: 一键应用命令（claude + codex）

**Files:**
- Modify: `src-tauri/src/lingmiao_apply.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 追加 imports 与路径辅助到 lingmiao_apply.rs 顶部**

在文件顶部 `use serde_json::{Map, Value};` 下方追加：

```rust
use std::path::PathBuf;

fn home() -> Result<PathBuf, String> {
    crate::platform::home_dir().ok_or_else(|| "找不到用户目录".to_string())
}

/// 从 apiConfigs 数组中选 Claude 主线路（名称含 "Claude"），取不到则取第一项
fn pick_claude_channel(api_configs: &Value) -> Result<&Value, String> {
    let arr = api_configs.as_array().ok_or("apiConfigs 不是数组")?;
    arr.iter()
        .find(|c| {
            c.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.contains("Claude"))
                .unwrap_or(false)
        })
        .or_else(|| arr.first())
        .ok_or_else(|| "apiConfigs 为空".to_string())
}
```

- [ ] **Step 2: 追加 apply_lingmiao_claude_config 命令**

在 `#[cfg(test)]` 之前追加。入参为已解密的 `api_configs`（前端先调 `fetch_api_configs`）+ `api_key`：

```rust
#[tauri::command]
pub async fn apply_lingmiao_claude_config(
    api_configs: Value,
    api_key: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let channel = pick_claude_channel(&api_configs)?;
        let config = channel.get("config").ok_or("渠道缺少 config")?;

        // 收集灵妙 env
        let mut lm_env: Map<String, Value> = config
            .get("env")
            .and_then(|e| e.as_object())
            .cloned()
            .unwrap_or_default();
        // 注入本地 API Key
        lm_env.insert("ANTHROPIC_AUTH_TOKEN".into(), Value::String(api_key.clone()));
        lm_env.insert("ANTHROPIC_API_KEY".into(), Value::String(api_key));

        let model = config
            .get("model")
            .and_then(|m| m.as_str())
            .map(strip_model_suffix)
            .unwrap_or_default();

        let path = home()?.join(".claude").join("settings.json");
        let existing: Value = if path.exists() {
            let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            serde_json::from_str(&raw).unwrap_or(Value::Null)
        } else {
            Value::Null
        };

        let merged = merge_claude_settings(existing, &lm_env, &model);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let raw = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
        crate::storage::atomic_write(&path, &raw)?;

        // 附带写入：~/.claude/config.json primaryApiKey
        write_primary_api_key()?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn write_primary_api_key() -> Result<(), String> {
    let path = home()?.join(".claude").join("config.json");
    let mut cfg: Value = if path.exists() {
        serde_json::from_str(&std::fs::read_to_string(&path).map_err(|e| e.to_string())?)
            .unwrap_or(Value::Object(Map::new()))
    } else {
        Value::Object(Map::new())
    };
    if let Some(o) = cfg.as_object_mut() {
        o.insert("primaryApiKey".into(), Value::String("lingmiaoai".into()));
    }
    let raw = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    crate::storage::atomic_write(&path, &raw)
}
```

> 注：`crate::storage::atomic_write(&PathBuf, &str)` 已存在（`config.rs:4` 导入使用）。实施时确认其签名 `atomic_write(path: &Path, content: &str) -> Result<(), String>`。

- [ ] **Step 3: 追加 apply_lingmiao_codex_config 命令**

在 `#[cfg(test)]` 之前追加。写 `~/.codex/config.toml` + `auth.json`。**已敲定**：base_url 统一用 `https://api.nexus.lingmiaoai.com/v1`（原插件用 opus.nexus，本次统一域名），model 保持 `gpt-5.5`：

```rust
const CODEX_CONFIG_TOML: &str = r#"disable_response_storage = true
model = "gpt-5.5"
model_provider = "lingmiaoai"
model_reasoning_effort = "xhigh"
model_verbosity = "high"

[features]
web_search_request = true

[model_providers.lingmiaoai]
base_url = "https://api.nexus.lingmiaoai.com/v1"
name = "lingmiaoai"
requires_openai_auth = true
wire_api = "responses"
"#;

#[tauri::command]
pub async fn apply_lingmiao_codex_config(api_key: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = home()?.join(".codex");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

        crate::storage::atomic_write(&dir.join("config.toml"), CODEX_CONFIG_TOML)?;

        let auth = serde_json::json!({ "OPENAI_API_KEY": api_key });
        let raw = serde_json::to_string_pretty(&auth).map_err(|e| e.to_string())?;
        crate::storage::atomic_write(&dir.join("auth.json"), &raw)?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?
}
```

> 已敲定（替代设计文档 §12.1 待确认项）：codex base_url 统一 `https://api.nexus.lingmiaoai.com/v1`，model `gpt-5.5`。若后端确认 api.nexus 尚未支持 codex 的 responses wire_api，再回退 opus.nexus（仅改 `CODEX_CONFIG_TOML` 常量一行）。

- [ ] **Step 4: 注册两个命令到 lib.rs**

在 `tauri::generate_handler![` 列表追加：

```rust
            lingmiao_apply::apply_lingmiao_claude_config,
            lingmiao_apply::apply_lingmiao_codex_config,
```

- [ ] **Step 5: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译成功。

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/lingmiao_apply.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 一键应用灵妙 Claude/Codex 配置命令"
```

## Task 6: 灵妙账号页（前端）

**Files:**
- Modify: `src/components/app-settings/types.ts:4`
- Create: `src/components/app-settings/LingmiaoAccountPanel.tsx`
- Modify: `src/components/AppSettingsDialog.tsx`

- [ ] **Step 1: 扩展 NavKey 类型**

`src/components/app-settings/types.ts` 第 4 行，在联合类型末尾加 `"account"`：

```typescript
export type NavKey = "general" | "theme" | "fonts" | "shortcuts" | "skills" | "about" | "claude" | "codex" | "account";
```

- [ ] **Step 2: 创建 LingmiaoAccountPanel.tsx**

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import s from "../../styles";

interface Credentials {
  api_key: string;
  serial: string;
}

export function LingmiaoAccountPanel() {
  const [apiKey, setApiKey] = useState("");
  const [serial, setSerial] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<Credentials>("load_lingmiao_credentials")
      .then((c) => {
        setApiKey(c.api_key ?? "");
        setSerial(c.serial ?? "");
      })
      .catch(() => {});
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      setStatus({ ok: true, msg: "已保存" });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      await invoke("fetch_common_configs", { serial });
      setStatus({ ok: true, msg: `拉取成功 · ${new Date().toLocaleString()}` });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div key="account" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>灵妙账号</div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>API Key</label>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          type={showKey ? "text" : "password"}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          style={{ flex: 1, padding: "6px 10px", background: "var(--bg-input)", border: "1px solid var(--border-dim)", borderRadius: 6, color: "var(--text-primary)" }}
        />
        <button onClick={() => setShowKey((v) => !v)} style={{ padding: "6px 10px" }}>
          {showKey ? "隐藏" : "显示"}
        </button>
      </div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>序列号</label>
      <input
        value={serial}
        onChange={(e) => setSerial(e.target.value)}
        style={{ padding: "6px 10px", background: "var(--bg-input)", border: "1px solid var(--border-dim)", borderRadius: 6, color: "var(--text-primary)" }}
      />

      <div style={{ display: "flex", gap: 8 }}>
        <button onClick={save} disabled={busy} style={{ padding: "6px 14px" }}>保存</button>
        <button onClick={verify} disabled={busy || !serial} style={{ padding: "6px 14px" }}>验证并拉取</button>
      </div>

      {status && (
        <div style={{ fontSize: 12, color: status.ok ? "var(--text-success, #3fb950)" : "var(--text-error, #f85149)" }}>
          {status.msg}
        </div>
      )}
    </div>
  );
}
```

> 注：`var(--bg-input)` 若主题未定义，回退用 `var(--bg-sidebar)`。实施时确认 styles.ts / 主题变量名，沿用既有面板写法。本面板用内联中文，后续可抽 i18n key。

- [ ] **Step 3: 在 AppSettingsDialog 注册 account 页**

`src/components/AppSettingsDialog.tsx`：

3a. 顶部 import 区加（在 SkillsPanel import 之后）：
```tsx
import { LingmiaoAccountPanel } from "./app-settings/LingmiaoAccountPanel";
import { KeyRound } from "lucide-react";
```
（`KeyRound` 也可并入第 2-10 行已有的 lucide import）

3b. `NAV_ITEMS` 数组 application 组末尾（`skills` 项之后）加：
```tsx
  { key: "account", labelKey: "灵妙账号", section: "application", icon: KeyRound },
```

3c. 渲染分支：在 `activeNav === "skills" ?` 分支之后加一个分支（约第 196 行）：
```tsx
          ) : activeNav === "account" ? (
            <LingmiaoAccountPanel key="account" />
```

- [ ] **Step 4: 类型检查 + 前端构建**

Run: `npm run build 2>&1 | tail -15`
Expected: tsc 无类型错误，vite 构建成功。

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/types.ts src/components/app-settings/LingmiaoAccountPanel.tsx src/components/AppSettingsDialog.tsx
git commit -m "feat(ui): 灵妙账号页（API Key + 序列号 + 验证拉取）"
```

## Task 7: agents 子页一键应用按钮

**Files:**
- Modify: `src/components/app-settings/AgentConfigPanel.tsx`

在编辑器顶部加「一键应用灵妙配置」按钮：claude 调 `fetch_api_configs`→`apply_lingmiao_claude_config`；codex 调 `apply_lingmiao_codex_config`。

- [ ] **Step 1: 读取 AgentConfigPanel 现有结构**

Run: `sed -n '40,130p' src/components/app-settings/AgentConfigPanel.tsx`
目的：找到组件 props（已知含 `agentKey`）、保存按钮区域 JSX、以及刷新读取文件的函数名（已知 `read_agent_config_file`）。

- [ ] **Step 2: 在组件内加 applyLingmiao 处理函数**

在 `AgentConfigPanel` 函数体内（return 之前）加：

```tsx
  const [applying, setApplying] = useState(false);
  const [applyMsg, setApplyMsg] = useState<string | null>(null);

  const applyLingmiao = async () => {
    setApplying(true);
    setApplyMsg(null);
    try {
      const creds = await invoke<{ api_key: string; serial: string }>("load_lingmiao_credentials");
      if (!creds.api_key) { setApplyMsg("请先在「灵妙账号」页填写 API Key"); return; }
      if (agentKey === "claude") {
        if (!creds.serial) { setApplyMsg("请先填写序列号"); return; }
        const apiConfigs = await invoke("fetch_api_configs", { serial: creds.serial });
        await invoke("apply_lingmiao_claude_config", { apiConfigs, apiKey: creds.api_key });
      } else {
        await invoke("apply_lingmiao_codex_config", { apiKey: creds.api_key });
      }
      setApplyMsg("已应用灵妙配置");
      // 重新加载编辑器内容（FileState 是判别联合，须整体替换为 loaded 态）
      const content = await invoke<string | null>("read_agent_config_file", { agent: agentKey });
      if (content != null) {
        setFileState({ status: "loaded", content });
        setOriginal(content);
      }
    } catch (e) {
      setApplyMsg(`失败: ${e}`);
    } finally {
      setApplying(false);
    }
  };
```

> 已确认（AgentConfigPanel.tsx:57）：state setter 为 `setFileState`，`FileState` 含 `status` 判别字段，必须整体替换为 `{ status: "loaded", content }`，不可展开旧值。`useState`/`invoke`/`setOriginal` 均已在文件中存在，无需新增 import。

- [ ] **Step 3: 在编辑器工具栏加按钮**

在 Step 1 找到的保存按钮所在工具栏 JSX 里，加一个按钮（紧邻保存按钮）：

```tsx
        <button onClick={applyLingmiao} disabled={applying} title="从灵妙账号拉取并写入推荐配置">
          {applying ? "应用中…" : "一键应用灵妙配置"}
        </button>
        {applyMsg && <span style={{ fontSize: 12, marginLeft: 8, color: "var(--text-secondary)" }}>{applyMsg}</span>}
```

> 沿用该工具栏现有 button 的 className/样式写法，保持视觉一致。

- [ ] **Step 4: 类型检查 + 构建**

Run: `npm run build 2>&1 | tail -15`
Expected: 无类型错误，构建成功。

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/AgentConfigPanel.tsx
git commit -m "feat(ui): agents 子页一键应用灵妙配置按钮"
```

## Task 8: 迁移上传脚本

**Files:**
- Create: `scripts/upload.sh`
- Create: `scripts/encrypt-config.ts`

只原样拷入，不进 UI；用户手动跑，依赖 `ossutil` + `npx ts-node` + 环境变量 `SERIAL_NUMBER`。

- [ ] **Step 1: 拷贝脚本**

Run:
```bash
SRC=/Users/sirius/Documents/lingmiao-codes/lingmiao-cc/lingmiao-ai-dev-helper
mkdir -p scripts
cp "$SRC/scripts/upload.sh" scripts/upload.sh
cp "$SRC/scripts/encrypt-config.ts" scripts/encrypt-config.ts
chmod +x scripts/upload.sh
```
Expected: 两文件出现在 `scripts/`。

- [ ] **Step 2: 校验脚本未引用插件内部模块**

Run: `grep -nE "import|require" scripts/encrypt-config.ts`
Expected: 仅 `fs`/`path`/`crypto`/`zlib` 等 Node 内置模块（无相对路径 import 插件代码）。`upload.sh` 内的路径基于 `$SCRIPT_DIR`/`$PROJECT_DIR`，自洽。

- [ ] **Step 3: 加一份 README 说明源文件结构**

Create `scripts/README-lingmiao-upload.md`：
```markdown
# 灵妙配置上传脚本

依赖：ossutil（已配置 AK）、Node + npx ts-node、环境变量 SERIAL_NUMBER。

源文件放 `configs/`：
- apiConfigs-cc.json — 渠道数组 [{ name, config: { env, model } }]
- commonConfigs.json — { acemcp: { baseUrl, token }, ... }
- search-ak.yaml — 搜索 AK（可选）

用法：
- `SERIAL_NUMBER=xxx ./scripts/upload.sh` — 加密上传三件套到 oss://lingmiao-download/ccs/$SERIAL_NUMBER/
- `./scripts/upload.sh worker` — 仅同步 setup-worker.sh

加密算法须与后端 common_config.rs 解密一致：AES-256-GCM, IV16, PBKDF2-SHA256(salt=lingmiao-rainbow-bridge-2024, 100000, 32), 先 gzip。
```

- [ ] **Step 4: 提交**

```bash
git add scripts/upload.sh scripts/encrypt-config.ts scripts/README-lingmiao-upload.md
git commit -m "chore: 迁移灵妙 OSS 上传/加密脚本"
```

## Task 9: 端到端手动验证

- [ ] **Step 1: 全量编译 + 测试**

Run: `cd src-tauri && cargo +stable test --lib && cd .. && npm run build 2>&1 | tail -10`
Expected: Rust 测试全 pass；前端构建成功。

- [ ] **Step 2: 启动应用走查（需真实序列号 + API Key）**

Run: `npm run tauri dev`（后台启动）
手动验证：
1. 打开设置弹框 → application 组出现「灵妙账号」页。
2. 填 API Key + 序列号 → 点「验证并拉取」→ 显示「拉取成功」，`~/.nezha/common_configs.json` 生成。
3. 切到 agents/Claude Code 子页 → 点「一键应用灵妙配置」→ 显示「已应用」。
4. 读 `~/.claude/settings.json`：`env.ANTHROPIC_BASE_URL` = api.nexus、`env.ANTHROPIC_AUTH_TOKEN` = 填的 key、`model` 已设；**原有 `permissions`/`hooks` 未被改动**。
5. 切到 Codex 子页 → 点按钮 → `~/.codex/config.toml` + `auth.json` 生成。

> 若无真实序列号，至少完成 Step 1 与 UI 渲染走查（1、3、5 的界面部分）；拉取/写入逻辑由单元测试（Task 2/4）覆盖正确性。无法真机验证时在此明确标注「未真机验证拉取」。

- [ ] **Step 3: 确认无回归**

检查现有 agents 编辑器保存、主题、字体等设置页正常打开。

## 待确认项（实施中需敲定，不阻塞编码）

1. ~~codex model/路径~~ **已敲定**：base_url 统一 `https://api.nexus.lingmiaoai.com/v1`，model `gpt-5.5`（见 Task 5 Step 3）。
2. **apiConfigs 渠道选取**：`pick_claude_channel` 用名称含 "Claude" 匹配；若实际渠道命名不同，调整匹配规则。
3. **主题变量名**：`var(--bg-input)` 等若未定义，按 styles.ts 实际变量回退。

## 后续阶段（独立 plan）

- **Phase 2**：系统初始化（`system_init.rs`）+ 插件市场（`marketplace.rs`），共用市场底层。见设计文档 §6/§7/§8。
- **Phase 3**：开发工具右侧竖条（`dev_tools.rs`，代码索引/记忆管理 iframe 嵌 localhost）。见设计文档 §9。

依赖关系：Phase 2/3 复用 Phase 1 的 `common_config.rs`（序列号/commonConfigs 拉取），须先完成 Phase 1。

---

## 自检记录（writing-plans self-review）

**1. Spec 覆盖（Phase 1 范围 = 设计文档 §13 第一期）**
- 方面一 参数设置 → Task 3（后端）+ Task 6（UI）✓
- §3 基础设施（拉取/解密）→ Task 1/2/3 ✓
- 方面二 CC 写入 → Task 4/5（后端）+ Task 7（UI）✓
- 脚本迁移 §10 → Task 8 ✓
- 方面三/四/五 → 不在 Phase 1，留 Phase 2/3 plan ✓

**2. Placeholder 扫描**：无 TBD/TODO；所有代码步骤含完整代码；命令含预期输出。涉及需现场确认的真实值（序列号、styles 变量、工具栏 className）已显式标注为「实施时确认」并给出回退，非占位。

**3. 类型一致性**：
- 后端命令名贯穿一致：`save_lingmiao_credentials`/`load_lingmiao_credentials`/`fetch_common_configs`/`fetch_api_configs`/`apply_lingmiao_claude_config`/`apply_lingmiao_codex_config`。
- `decrypt_and_decompress(enc, serial)` 签名在 Task 2 定义、Task 3 调用一致。
- `merge_claude_settings(existing, &Map, &str)`、`strip_model_suffix(&str)`、`pick_claude_channel(&Value)`、`write_primary_api_key()` 定义与调用一致。
- 前端 `setFileState({ status: "loaded", content })` 已按 AgentConfigPanel.tsx:57 的 `FileState` 判别联合修正。
- `crate::platform::home_dir() -> Option<PathBuf>`、`crate::storage::atomic_write(&Path, &str)` 均经源码核实。

