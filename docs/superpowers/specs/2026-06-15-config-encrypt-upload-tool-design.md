# 配置加密上传工具迁移设计

> 把「编辑明文配置 → 加密 → 上传 OSS」这套开发者侧能力，从 `lingmiao-ai-dev-helper`（VSCode 扩展，TS 脚本）迁入 nezha 工程（Rust），以后不再回 dev-helper 维护这些配置。

日期：2026-06-15
状态：设计已确认，待写实现计划

---

## 1. 背景与目标

### 现状

- **消费端（nezha，已有）**：`src-tauri/src/common_config.rs` 已实现 OSS 拉取 + 解密（`fetch_common_configs` / `fetch_api_configs`），GUI 灵妙设置页「验证并拉取」用的就是它。只有读方向。
- **加密上传端（dev-helper，待迁走）**：
  - 明文源文件在 `configs/`：`commonConfigs.json`、`apiConfigs-cc.json`、`search-ak.yaml`。
  - `scripts/encrypt-config.ts`：gzip + AES-256-GCM 加密（盐 `lingmiao-rainbow-bridge-2024`，PBKDF2 10 万次，16 字节 IV，布局 `[IV|密文|authTag]`）。
  - `scripts/upload.sh`：编排「加密 → `ossutil cp` 上传」到 `oss://lingmiao-download/ccs/{SERIAL_NUMBER}/`。
  - 序列号来自环境变量 `SERIAL_NUMBER`；OSS 凭证来自本机 `ossutil` + `~/.ossutilconfig`。

### 目标

在 nezha `src-tauri/` 工程内新增一套**开发者命令行工具**，复用 nezha 已有的加密算法，手动跑「加密三文件 + 上传 OSS」。

### 非目标（明确不做）

- **不改 GUI**：灵妙设置页维持现状，只读（拉取 + 解密）。本工具与 GUI 运行时完全隔离。
- 不引入阿里云 OSS SDK（继续调本机 `ossutil`）。
- 不做配置编辑 UI（明文用任意编辑器手改）。

---

## 2. 关键决策（已与用户确认）

| 项 | 决策 |
|----|------|
| 技术栈 | Rust，复用 `common_config.rs` 已有加密逻辑（加密算法单一来源） |
| 上传方式 | 调本机 `ossutil cp`，沿用 `~/.ossutilconfig` 凭证 |
| 迁移范围 | 三个文件全迁：commonConfigs、apiConfigs、search-ak（后者走文本模式） |
| 明文存放 | 工程内 `configs/`，`.gitignore` 忽略真实明文，入库 `.example` 模板 |
| 序列号来源 | 默认读 `~/.lingmiao/lingmiao.json` 的 `serial`（与 GUI 同一把钥匙），可被参数/环境变量覆盖 |
| 运行入口 | 独立 cargo bin（`config_upload`）+ 瘦包装脚本 `configs/upload.sh` |

---

## 3. 架构与目录

```
src-tauri/
  Cargo.toml              # 改：新增 [[bin]] config_upload；新增 rand 依赖（锁版本）
  src/
    lib.rs                # 改：mod common_config → pub mod common_config
    common_config.rs      # 改：encrypt_and_compress 提升为生产函数（随机 IV）
    bin/
      config_upload.rs    # 新增：编排"加密三文件 + ossutil 上传"
configs/                  # 新增目录
  commonConfigs.json      # 真实明文（gitignore）
  apiConfigs-cc.json      # 真实明文（gitignore）
  search-ak.yaml          # 真实明文（gitignore）
  commonConfigs.json.example   # 结构模板（入库）
  apiConfigs-cc.json.example   # 结构模板（入库）
  search-ak.yaml.example       # 结构模板（入库）
  upload.sh               # 瘦包装脚本（入库）
.gitignore                # 改：忽略 configs 真实明文与 .enc
```

### 数据流

```
configs/upload.sh
  └─ cargo run --bin config_upload [--only <x>] [--serial <s>]
       ├─ 读 serial（参数 > 环境变量 SERIAL_NUMBER > ~/.lingmiao/lingmiao.json）
       ├─ 检测 ossutil 是否安装
       └─ 对每个文件：
            读字节 →（JSON 模式先 serde_json 校验）→ encrypt_and_compress(随机 IV)
            → 写临时 .enc → ossutil cp -f <enc> oss://lingmiao-download/ccs/{serial}/{name}.enc
```

---

## 4. 组件设计

### 4.1 `common_config.rs` 改动（加密能力生产化）

**问题**：当前 `encrypt_and_compress` 只活在 `#[cfg(test)]` 模块内，且用**固定 IV `[7u8;16]`**（测试可复现用）。生产加密绝不可用固定 IV——AES-GCM 安全性依赖 nonce 不重复，固定 IV 会致命。

**改法**：

1. 提升为模块级生产函数，与 `decrypt_and_decompress` 对称：
   ```rust
   pub fn encrypt_and_compress(plain: &[u8], serial: &str) -> Result<Vec<u8>, String>
   ```
2. **随机 IV**：用 `rand` 生成 16 字节随机 IV（替代固定 `[7u8;16]`）。`src-tauri` 当前无 `rand`/`getrandom` 依赖，需新增 `rand`（锁版本，优先国内镜像）。
3. 输出布局保持 `[IV(16) | ciphertext | authTag(16)]`，与 TS 端、解密端、OSS 现存 `.enc` 完全一致。
4. **测试**：
   - 现有 `#[cfg(test)]` 里的固定 IV 版本删除，round-trip 测试改调新生产函数（随机 IV 不影响 round-trip，IV 已嵌密文头）。
   - 新增测试：同一明文两次加密结果不同（验证 IV 真随机）。
   - 保留现有 `test_decrypt_round_trip`、`test_wrong_serial_fails`、`test_tampered_ciphertext` 等通过。

### 4.2 `config_upload.rs`（cargo bin）

**序列号获取**（优先级）：
1. 命令行 `--serial <值>`
2. 环境变量 `SERIAL_NUMBER`
3. `~/.lingmiao/lingmiao.json` 的 `serial`（复用 `LingmiaoCredentials` 反序列化）

为空 → 报错退出。serial 字符集校验（复用 `download_enc` 同款：仅 `[A-Za-z0-9_-]`）。

**文件清单**（写死映射，与 upload.sh 对齐）：

| 源文件 | 模式 | OSS 目标名 |
|--------|------|-----------|
| `configs/commonConfigs.json` | JSON（先 `serde_json::from_slice` 校验） | `commonConfigs.enc` |
| `configs/apiConfigs-cc.json` | JSON（先校验） | `apiConfigs.enc` |
| `configs/search-ak.yaml` | 文本（不校验） | `search-ak.enc` |

- JSON 模式：加密前 `serde_json::from_slice` 校验合法性，防止把语法错误的 JSON 传上去。
- 文本模式：原始字节直接加密，不解析（YAML 不强校验，对齐 dev-helper `isJsonFile` 分支）。
- 源文件不存在 → 打印警告并跳过，不报错（对齐 upload.sh）。

**`--only` 选项**：`--only common|api|search` 只处理单个文件，默认全部。

**ossutil 调用**：
- 启动先检测 `ossutil` 是否存在（`which`/`command -v` 等价），缺失 → 报错提示安装。
- `std::process::Command::new("ossutil").args(["cp","-f",<enc_path>, <oss_uri>])`，沿用 `~/.ossutilconfig`。
- OSS URI：`oss://lingmiao-download/ccs/{serial}/{name}.enc`。

**bin 引用 lib**：crate lib 名 `lingmiao_lib`（含 `rlib`），bin 通过 `use lingmiao_lib::common_config::encrypt_and_compress` 调用。需 `lib.rs` 将 `mod common_config` 改为 `pub mod common_config` 且函数 `pub`。

### 4.3 `configs/upload.sh`（瘦包装）

对齐旧 upload.sh 手感：一键 `cargo run --bin config_upload`，透传参数。无 `worker` 子命令（那是 dev-helper 专属的 setup-worker.sh 同步，不在迁移范围）。

### 4.4 `.gitignore`

```
configs/commonConfigs.json
configs/apiConfigs-cc.json
configs/search-ak.yaml
configs/*.enc
```

`*.example` 与 `upload.sh` 正常入库。

---

## 5. 错误处理

开发者工具，fail-fast + 清晰中文报错：

- serial 缺失 / ossutil 未安装 → 立即非零退出。
- 单文件加密失败 → 报错退出，不继续传后续文件（避免传一半导致 OSS 状态不一致）。
- 上传失败 → 报错退出。
- 每步打印进度：`正在加密 xxx` / `正在上传 xxx` → `✅`/`❌`，对齐旧脚本手感。

---

## 6. 测试策略

- **加密生产函数**（`common_config.rs` 单测）：round-trip（encrypt→decrypt 还原）、随机 IV（两次加密不等）、错误序列号解密失败、密文篡改检测——其中后两者已有，复用。
- **bin 逻辑**：serial 优先级解析、JSON 校验分支、文件不存在跳过——可抽纯函数做单测（避免真调 ossutil/网络）。`ossutil cp` 实际上传为手动验证（开发者本机低频动作），不入自动化测试。
- **端到端手动验证**：迁移后跑一次 `upload.sh`，再用 GUI「验证并拉取」确认能正常解密（同一序列号，钥匙对得上）。

---

## 7. 迁移步骤（首次）

1. 实现代码（bin + 加密生产化 + gitignore + example 模板）。
2. **用户手动**：把 dev-helper `configs/` 下三个真实明文（`commonConfigs.json`、`apiConfigs-cc.json`、`search-ak.yaml`）拷到 nezha `configs/`。真实密钥不经过 AI。
3. 跑 `configs/upload.sh` 验证加密上传成功。
4. GUI「验证并拉取」确认解密正常。
5. （可选）dev-helper 端标注这些配置已迁移，不再在该工程维护。

---

## 8. 风险与缓解

| 风险 | 缓解 |
|------|------|
| 固定 IV 误入生产 | 强制随机 IV，新增"两次加密不等"测试守门 |
| 真实密钥误提交 git | `.gitignore` 忽略真实明文 + `.enc`，仅入库 example |
| 加密算法两端不一致 | Rust 单一来源，输出布局与解密端/TS 端逐字节对齐，round-trip 测试守门 |
| ossutil 未装/未配 | 启动前检测并报错提示 |
| 序列号与 GUI 不一致 | 默认读 GUI 同一份 `~/.lingmiao/lingmiao.json` |
