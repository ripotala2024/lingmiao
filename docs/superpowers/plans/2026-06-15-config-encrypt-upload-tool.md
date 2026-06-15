# 配置加密上传工具迁移 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 nezha（src-tauri）内新增 Rust 开发者命令行工具，复用现有加密算法把 commonConfigs/apiConfigs/search-ak 三个明文配置加密并经 ossutil 上传 OSS，替代 dev-helper 的 TS 脚本。

**Architecture:** 把 `common_config.rs` 中仅存在于测试模块的 `encrypt_and_compress` 提升为生产函数并改用随机 IV；新增 cargo bin `config_upload` 编排「读 serial → 逐文件加密 → ossutil cp 上传」；明文放工程内 `configs/` 并 gitignore，仅入库 `.example` 模板与瘦包装脚本。GUI 运行时完全不动（只读拉取/解密）。

**Tech Stack:** Rust（aes-gcm 0.10、flate2、pbkdf2、sha2 已有；新增 rand 0.8）、cargo bin、ossutil CLI、serde_json。

**关键约束：**
- 后端 cargo 命令一律加 `+stable`（默认 nightly 会因 pathfinder_simd 报错，见项目 memory）。
- 加密输出布局必须严格 `[IV(16) | ciphertext | authTag(16)]`，与解密端 `decrypt_and_decompress`、TS 端、OSS 现存 `.enc` 逐字节一致。
- 中国镜像：cargo 走 crates 镜像（若 `~/.cargo/config.toml` 已配则自动生效）。

---

## 文件结构

| 文件 | 动作 | 职责 |
|------|------|------|
| `src-tauri/Cargo.toml` | 改 | 新增 `rand = "0.8"` 依赖；新增 `[[bin]] config_upload` 段 |
| `src-tauri/src/lib.rs` | 改 | `mod common_config` → `pub mod common_config`（bin 需引用） |
| `src-tauri/src/common_config.rs` | 改 | `encrypt_and_compress` 从测试态提升为生产函数（随机 IV）；新增随机性测试 |
| `src-tauri/src/bin/config_upload.rs` | 新建 | 编排：读 serial → 逐文件加密 → ossutil cp 上传；纯函数部分含单测 |
| `configs/commonConfigs.json.example` | 新建 | commonConfigs 结构模板（入库） |
| `configs/apiConfigs-cc.json.example` | 新建 | apiConfigs 结构模板（入库） |
| `configs/search-ak.yaml.example` | 新建 | search-ak 结构模板（入库） |
| `configs/upload.sh` | 新建 | 瘦包装脚本，一键 `cargo +stable run --bin config_upload`（入库） |
| `.gitignore` | 改 | 忽略 `configs/` 真实明文与 `*.enc` |

**依赖事实（已核实）：**
- `aes-gcm = "0.10"`、`flate2`、`pbkdf2 0.12`、`sha2 0.10` 已在 `[dependencies]`。
- `rand` 不在依赖中，需新增 `rand = "0.8"`（lock 里的 rand_core 0.5/getrandom 0.1 是 chrono 老链拉的，版本不匹配，不可复用）。
- crate lib 名 `lingmiao_lib`（含 `rlib`），bin 可 `use lingmiao_lib::common_config::encrypt_and_compress`。
- `src-tauri/src/bin/` 目录当前不存在，需创建。
- `common_config.rs` 已有：`derive_key`、`decrypt_and_decompress`(pub)、`Aes256Gcm16` 类型别名、常量 `SALT/PBKDF2_ITERATIONS/KEY_LENGTH/IV_LENGTH/AUTH_TAG_LENGTH`、`LingmiaoCredentials`、`load_lingmiao_credentials`。
- 测试模块当前的 `encrypt_and_compress` 用固定 IV `[7u8;16]`，**生产不可用**。

---

## Task 1: 新增 rand 依赖与 bin 声明

**Files:**
- Modify: `src-tauri/Cargo.toml`

- [ ] **Step 1: 在 [dependencies] 末尾加入 rand**

在 `sha2 = "0.10"` 那一行（约第 48 行）之后追加：

```toml
rand = "0.8"
```

- [ ] **Step 2: 在 Cargo.toml 文件末尾追加 bin 声明**

```toml
[[bin]]
name = "config_upload"
path = "src/bin/config_upload.rs"
```

- [ ] **Step 3: 验证依赖可解析**

Run: `cd src-tauri && cargo +stable fetch 2>&1 | tail -5`
Expected: 成功拉取 rand（无版本冲突报错）。若报镜像/网络错，提示用户检查 `~/.cargo/config.toml` 镜像配置。

- [ ] **Step 4: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "build(src-tauri): 新增 rand 依赖与 config_upload bin 声明"
```

---

## Task 2: 导出 common_config 模块

**Files:**
- Modify: `src-tauri/src/lib.rs:12`

- [ ] **Step 1: 把 common_config 改为 pub mod**

将第 12 行：

```rust
mod common_config;
```

改为：

```rust
pub mod common_config;
```

- [ ] **Step 2: 验证编译通过**

Run: `cd src-tauri && cargo +stable build --lib 2>&1 | tail -5`
Expected: 编译成功（可能有 dead_code 警告，正常）。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/lib.rs
git commit -m "refactor(common_config): 导出模块供 bin 引用"
```

---

## Task 3: 加密函数生产化（随机 IV）

**Files:**
- Modify: `src-tauri/src/common_config.rs`（顶部 import 区第 1-8 行；生产函数插入到第 74 行 `decrypt_and_decompress` 之后；测试模块第 252 行起）
- Test: 同文件 `#[cfg(test)] mod tests`

加密算法与解密对称：`明文 → gzip → AES-256-GCM(随机16字节IV) → [IV|ciphertext||tag]`。aes-gcm 的 `encrypt` 返回 `ciphertext||tag`，前面拼 IV 即得最终布局。

- [ ] **Step 1: 写失败测试（随机性 + round-trip）**

在测试模块 `mod tests` 内，**删除**现有的固定 IV 辅助函数 `fn encrypt_and_compress(...)`（第 273-289 行整段），然后新增两个测试（`test_decrypt_round_trip` 已存在，改为调用生产函数 `super::encrypt_and_compress`）：

```rust
    #[test]
    fn test_encrypt_round_trip_random_iv() {
        let serial = "TEST-SERIAL-123";
        let plain = br#"{"acemcp":{"baseUrl":"https://x/","token":"t"}}"#;
        let enc = encrypt_and_compress(plain, serial).unwrap();
        let got = decrypt_and_decompress(&enc, serial).unwrap();
        assert_eq!(got, plain.to_vec());
    }

    #[test]
    fn test_encrypt_uses_random_iv() {
        let serial = "TEST-SERIAL-123";
        let plain = b"same plaintext";
        let a = encrypt_and_compress(plain, serial).unwrap();
        let b = encrypt_and_compress(plain, serial).unwrap();
        // 随机 IV ⇒ 两次密文必然不同；但都能解回同一明文
        assert_ne!(a, b, "IV 未随机化：两次加密结果相同");
        assert_eq!(decrypt_and_decompress(&a, serial).unwrap(), plain.to_vec());
        assert_eq!(decrypt_and_decompress(&b, serial).unwrap(), plain.to_vec());
    }
```

同时把现有 `test_decrypt_round_trip` 内的 `encrypt_and_compress(plain, serial)` 调用改为 `encrypt_and_compress(plain, serial).unwrap()`（生产函数返回 `Result`）。

- [ ] **Step 2: 运行测试验证失败**

Run: `cd src-tauri && cargo +stable test --lib common_config 2>&1 | tail -15`
Expected: 编译失败或 FAIL —— 模块级 `encrypt_and_compress` 不存在（已删测试版、未加生产版）。

- [ ] **Step 3: 顶部补 import**

在文件第 1-8 行 import 区，把第 4 行 `use flate2::read::GzDecoder;` 之后补上写侧 import：

```rust
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rand::RngCore;
use std::io::Write;
```

（`std::io::Read` 已在第 7 行；不要重复。）

- [ ] **Step 4: 插入生产函数**

在第 74 行 `decrypt_and_decompress` 函数结束的 `}` 之后、`#[tauri::command]` 之前，插入：

```rust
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
```

- [ ] **Step 5: 运行测试验证通过**

Run: `cd src-tauri && cargo +stable test --lib common_config 2>&1 | tail -15`
Expected: PASS —— 含 `test_encrypt_round_trip_random_iv`、`test_encrypt_uses_random_iv`、`test_decrypt_round_trip`、`test_wrong_serial_fails`、`test_tampered_ciphertext` 全绿。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/common_config.rs
git commit -m "feat(common_config): encrypt_and_compress 提升为生产函数（随机 IV）"
```

---

## Task 4: config_upload bin —— serial 解析纯函数 + 测试

**Files:**
- Create: `src-tauri/src/bin/config_upload.rs`
- Test: 同文件 `#[cfg(test)] mod tests`

先建文件，只放可单测的纯逻辑（serial 解析与校验、文件清单），main 编排在 Task 5 补。

- [ ] **Step 1: 创建文件骨架与纯函数**

创建 `src-tauri/src/bin/config_upload.rs`：

```rust
//! 开发者工具：加密 configs/ 下明文并经 ossutil 上传 OSS。
//! 用法：cargo +stable run --bin config_upload -- [--only common|api|search] [--serial <s>]
use lingmiao_lib::common_config::{encrypt_and_compress, LingmiaoCredentials};
use std::path::{Path, PathBuf};
use std::process::Command;

/// 单个待处理配置文件的规格
struct FileSpec {
    /// 相对工程根的源明文路径
    src: &'static str,
    /// 上传到 OSS 的目标文件名
    oss_name: &'static str,
    /// true=JSON（加密前校验语法），false=纯文本（如 yaml，不校验）
    json_mode: bool,
    /// --only 选择器关键字
    key: &'static str,
}

fn file_specs() -> Vec<FileSpec> {
    vec![
        FileSpec { src: "configs/commonConfigs.json", oss_name: "commonConfigs.enc", json_mode: true, key: "common" },
        FileSpec { src: "configs/apiConfigs-cc.json", oss_name: "apiConfigs.enc", json_mode: true, key: "api" },
        FileSpec { src: "configs/search-ak.yaml", oss_name: "search-ak.enc", json_mode: false, key: "search" },
    ]
}

/// serial 优先级：命令行参数 > 环境变量 SERIAL_NUMBER > lingmiao.json 的 serial 字段
fn resolve_serial(
    arg: Option<String>,
    env: Option<String>,
    lingmiao_json: Option<&str>,
) -> Result<String, String> {
    let from_file = lingmiao_json
        .and_then(|raw| serde_json::from_str::<LingmiaoCredentials>(raw).ok())
        .map(|c| c.serial)
        .filter(|s| !s.is_empty());
    let serial = arg
        .filter(|s| !s.is_empty())
        .or_else(|| env.filter(|s| !s.is_empty()))
        .or(from_file)
        .ok_or_else(|| "未找到序列号：请用 --serial 传入，或设置 SERIAL_NUMBER，或在 GUI 灵妙设置里保存序列号".to_string())?;
    validate_serial(&serial)?;
    Ok(serial)
}

/// 序列号字符集校验（与 download_enc 同款：仅 [A-Za-z0-9_-]）
fn validate_serial(serial: &str) -> Result<(), String> {
    if serial.is_empty()
        || !serial.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("序列号格式非法".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_serial_priority() {
        let file = r#"{"api_key":"k","serial":"FROMFILE","git_token":""}"#;
        // 参数优先
        assert_eq!(
            resolve_serial(Some("ARG".into()), Some("ENV".into()), Some(file)).unwrap(),
            "ARG"
        );
        // 无参数 -> 环境变量
        assert_eq!(
            resolve_serial(None, Some("ENV".into()), Some(file)).unwrap(),
            "ENV"
        );
        // 无参数无环境 -> 文件
        assert_eq!(resolve_serial(None, None, Some(file)).unwrap(), "FROMFILE");
        // 全空 -> 报错
        assert!(resolve_serial(None, None, None).is_err());
        // 空字符串视为未提供
        assert_eq!(
            resolve_serial(Some("".into()), None, Some(file)).unwrap(),
            "FROMFILE"
        );
    }

    #[test]
    fn test_validate_serial() {
        assert!(validate_serial("nKlt485EPFrsXpV8").is_ok());
        assert!(validate_serial("with-dash_under").is_ok());
        assert!(validate_serial("bad/slash").is_err());
        assert!(validate_serial("bad space").is_err());
        assert!(validate_serial("").is_err());
    }

    #[test]
    fn test_file_specs_complete() {
        let specs = file_specs();
        assert_eq!(specs.len(), 3);
        assert!(specs.iter().any(|s| s.key == "common" && s.json_mode));
        assert!(specs.iter().any(|s| s.key == "search" && !s.json_mode));
    }
}

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    eprintln!("config_upload: 占位，待 Task 5 实现");
    0
}
```

- [ ] **Step 2: 运行测试验证通过**

Run: `cd src-tauri && cargo +stable test --bin config_upload 2>&1 | tail -15`
Expected: PASS —— 3 个测试全绿（`test_resolve_serial_priority`、`test_validate_serial`、`test_file_specs_complete`）。`encrypt_and_compress` import 此时未使用会有 warning，正常。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/bin/config_upload.rs
git commit -m "feat(config_upload): serial 解析与文件清单纯函数 + 单测"
```

---

## Task 5: config_upload bin —— 编排逻辑（加密 + ossutil 上传）

**Files:**
- Modify: `src-tauri/src/bin/config_upload.rs`（替换占位的 `run()`，并新增辅助函数）

- [ ] **Step 1: 替换占位 run() 并补辅助函数**

把 Task 4 的占位 `run()` 整段替换为下面的实现，并在 `run()` 上方插入辅助函数 `read_lingmiao_json`、`ossutil_exists`、`process_one`：

```rust
/// 读取 ~/.lingmiao/lingmiao.json 原文（不存在返回 None）
fn read_lingmiao_json() -> Option<String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()?;
    let path = PathBuf::from(home).join(".lingmiao").join("lingmiao.json");
    std::fs::read_to_string(path).ok()
}

/// 检测 ossutil 是否可用
fn ossutil_exists() -> bool {
    Command::new("ossutil")
        .arg("--version")
        .output()
        .map(|o| o.status.success() || !o.stdout.is_empty() || !o.stderr.is_empty())
        .unwrap_or(false)
}

/// 处理单个文件：读 ->（JSON 校验）-> 加密 -> 写临时 .enc -> ossutil cp 上传
/// 返回 Ok(true)=已处理上传，Ok(false)=源文件不存在已跳过
fn process_one(spec: &FileSpec, serial: &str, root: &Path) -> Result<bool, String> {
    let src_path = root.join(spec.src);
    if !src_path.exists() {
        eprintln!("⚠️  跳过：源文件不存在 {}", spec.src);
        return Ok(false);
    }
    eprintln!("正在加密 {} ...", spec.src);
    let bytes = std::fs::read(&src_path).map_err(|e| format!("读取 {} 失败: {e}", spec.src))?;
    if spec.json_mode {
        serde_json::from_slice::<serde_json::Value>(&bytes)
            .map_err(|e| format!("{} 不是合法 JSON: {e}", spec.src))?;
    }
    let enc = encrypt_and_compress(&bytes, serial)?;
    let enc_path = src_path.with_extension("enc");
    std::fs::write(&enc_path, &enc).map_err(|e| format!("写入 {:?} 失败: {e}", enc_path))?;
    eprintln!("✅ 加密完成 {} ({} 字节)", spec.oss_name, enc.len());

    let oss_uri = format!("oss://lingmiao-download/ccs/{serial}/{}", spec.oss_name);
    eprintln!("正在上传 {oss_uri} ...");
    let status = Command::new("ossutil")
        .args(["cp", "-f"])
        .arg(&enc_path)
        .arg(&oss_uri)
        .status()
        .map_err(|e| format!("调用 ossutil 失败: {e}"))?;
    if !status.success() {
        return Err(format!("ossutil 上传失败：{} (exit {:?})", spec.oss_name, status.code()));
    }
    eprintln!("✅ 上传完成 {oss_uri}\n");
    Ok(true)
}

fn run() -> i32 {
    let args: Vec<String> = std::env::args().collect();
    let only = arg_value(&args, "--only");
    let serial_arg = arg_value(&args, "--serial");

    // 工程根 = 当前工作目录（约定从 src-tauri 上层或经 upload.sh 切到工程根运行）
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    let serial = match resolve_serial(
        serial_arg,
        std::env::var("SERIAL_NUMBER").ok(),
        read_lingmiao_json().as_deref(),
    ) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("❌ {e}");
            return 1;
        }
    };
    eprintln!("序列号: {}***", &serial.chars().take(3).collect::<String>());

    if !ossutil_exists() {
        eprintln!("❌ 未找到 ossutil，请先安装并配置 ~/.ossutilconfig");
        return 1;
    }

    let specs = file_specs();
    let selected: Vec<&FileSpec> = match &only {
        Some(k) => {
            let v: Vec<&FileSpec> = specs.iter().filter(|s| s.key == k).collect();
            if v.is_empty() {
                eprintln!("❌ --only 取值非法：{k}（可选 common|api|search）");
                return 1;
            }
            v
        }
        None => specs.iter().collect(),
    };

    let mut uploaded = 0;
    for spec in selected {
        match process_one(spec, &serial, &root) {
            Ok(true) => uploaded += 1,
            Ok(false) => {}
            Err(e) => {
                eprintln!("❌ {e}");
                return 1;
            }
        }
    }
    eprintln!("========== 完成：上传 {uploaded} 个文件 ==========");
    0
}

/// 从 argv 取 `--flag value` 形式的值
fn arg_value(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1).cloned())
}
```

- [ ] **Step 2: 为 arg_value 补单测**

在 `mod tests` 内追加：

```rust
    #[test]
    fn test_arg_value() {
        let args = vec![
            "bin".to_string(),
            "--only".to_string(),
            "common".to_string(),
            "--serial".to_string(),
            "ABC".to_string(),
        ];
        assert_eq!(arg_value(&args, "--only"), Some("common".to_string()));
        assert_eq!(arg_value(&args, "--serial"), Some("ABC".to_string()));
        assert_eq!(arg_value(&args, "--missing"), None);
    }
```

- [ ] **Step 3: 运行测试 + 编译验证**

Run: `cd src-tauri && cargo +stable test --bin config_upload 2>&1 | tail -15`
Expected: PASS —— 4 个测试全绿，无编译错误。

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/bin/config_upload.rs
git commit -m "feat(config_upload): 加密 + ossutil 上传编排"
```

---

## Task 6: configs 目录 —— example 模板、upload.sh、gitignore

**Files:**
- Create: `configs/commonConfigs.json.example`
- Create: `configs/apiConfigs-cc.json.example`
- Create: `configs/search-ak.yaml.example`
- Create: `configs/upload.sh`
- Modify: `.gitignore`

- [ ] **Step 1: 创建 commonConfigs.json.example**

```json
{
  "acemcp": {
    "baseUrl": "https://your-proxy.example.com/",
    "token": "<acemcp-token>"
  },
  "diansi": {
    "devServerPort": 62678
  },
  "dify": {
    "apiUrl": "https://your-dify.example.com",
    "apiKey": "dataset-<your-key>",
    "datasetId": "<dataset-id>"
  }
}
```

- [ ] **Step 2: 创建 apiConfigs-cc.json.example**

```json
[
  {
    "name": "Claude",
    "config": {
      "env": { "ANTHROPIC_BASE_URL": "https://api.example.com" },
      "model": "opus"
    }
  }
]
```

- [ ] **Step 3: 创建 search-ak.yaml.example**

```yaml
# search-ak 配置（YAML 文本，加密时走文本模式不校验）
provider: example
apiKey: "<your-search-ak>"
```

- [ ] **Step 4: 创建 configs/upload.sh**

```bash
#!/bin/bash
# 配置加密上传瘦包装：加密 configs/ 明文并经 ossutil 上传 OSS。
# 用法：
#   ./configs/upload.sh                  # 全部三个文件
#   ./configs/upload.sh --only common    # 仅 commonConfigs
#   SERIAL_NUMBER=xxx ./configs/upload.sh # 覆盖序列号
set -e
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"
cargo +stable run --manifest-path src-tauri/Cargo.toml --bin config_upload -- "$@"
```

- [ ] **Step 5: 追加 .gitignore 规则**

在 `.gitignore` 末尾追加：

```
# 配置加密工具：真实明文与加密产物不入库（仅 *.example 与 upload.sh 入库）
configs/commonConfigs.json
configs/apiConfigs-cc.json
configs/search-ak.yaml
configs/*.enc
```

- [ ] **Step 6: 验证 gitignore 生效**

Run: `chmod +x configs/upload.sh && printf '{}' > configs/commonConfigs.json && git status --porcelain configs/ && rm configs/commonConfigs.json`
Expected: 输出只含 `configs/*.example` 与 `configs/upload.sh`，**不含** `commonConfigs.json`（被忽略）。

- [ ] **Step 7: Commit**

```bash
git add configs/*.example configs/upload.sh .gitignore
git commit -m "feat(configs): example 模板 + upload.sh 瘦包装 + gitignore"
```

---

## Task 7: 全量验证

**Files:** 无（仅运行验证）

- [ ] **Step 1: 全量测试**

Run: `cd src-tauri && cargo +stable test --lib --bins 2>&1 | tail -20`
Expected: common_config 与 config_upload 全部测试 PASS。

- [ ] **Step 2: lint/类型检查（前端不受影响，确认 Rust clippy）**

Run: `cd src-tauri && cargo +stable build --bins 2>&1 | tail -10`
Expected: 编译成功。

- [ ] **Step 3: 端到端手动验证（需用户参与，真实密钥不经 AI）**

交付给用户手动执行，不在自动化范围：
1. 用户把 dev-helper `configs/` 三个真实明文拷到 nezha `configs/`。
2. 跑 `./configs/upload.sh`，确认三文件加密上传成功。
3. 在 GUI 灵妙设置「验证并拉取」，确认能正常解密（同一序列号，钥匙对得上）。

- [ ] **Step 4: 更新 CHANGELOG（若项目有）**

检查根目录是否有 `CHANGELOG.md`，有则追加一条：

```
- 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），替代 dev-helper TS 脚本
```

无则跳过。

- [ ] **Step 5: Commit（若改了 CHANGELOG）**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): 配置加密上传工具迁移"
```

---

## Self-Review 结果

- **Spec 覆盖**：①加密生产化→Task 3；②cargo bin→Task 4/5；③lib.rs pub→Task 2；④configs+gitignore+example+upload.sh→Task 6；rand 依赖→Task 1；端到端+迁移步骤→Task 7。全覆盖。
- **占位扫描**：Task 4 的 `run()` 占位在 Task 5 Step 1 明确替换，非遗留 TODO。无其他占位。
- **类型一致**：`encrypt_and_compress(&[u8], &str) -> Result<Vec<u8>, String>` 在 Task 3 定义、Task 5 `process_one` 调用一致；`FileSpec`/`resolve_serial`/`arg_value` 跨 Task 4/5 签名一致；`LingmiaoCredentials` 复用自 common_config（已 pub）。

