# Happy 会话面板重构 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重构 HappyRemotePanel：本机/远程机器双 TAB、显示真标题、按项目过滤（含全局开关）、远程会话可在本机 resume。

**Architecture:** Rust 新增 `happy_list_all_sessions` 经 backend `GET /v1/sessions` 拉全量会话，用本地 `encryptionKey`/凭据解密 metadata 得标题+项目路径+机器标识，叠加 daemon `/list` 活进程信息；前端面板按 `machineId` 切 TAB、按 `project_path` 过滤、远程行复用现有 `resume_task`。

**Tech Stack:** Rust（Tauri 2、reqwest 0.13、aes-gcm 0.10、base64 0.22）、React 19 + TypeScript、Vitest。

**关键约束（调研已确认，违反即返工）：**
- Rust 测试必须用 `cargo +stable test`（默认 nightly 因 pathfinder_simd 报错）。
- 命令内所有阻塞操作（文件读、HTTP、解密）必须包 `tokio::task::spawn_blocking`，禁止阻塞 Tauri 主线程。
- 代码检索优先 acemcp `search_context`，定义/引用导航用 LSP，文本兜底用 ripgrep。
- 本机会话（在 `~/.happy/sessions.json`）持明文 `encryptionKey`（各会话不同，32 字节）→ 直接 aes-256-gcm 解 metadata。
- 远程会话（不在本机 sessions.json）需从 `/v1/sessions` 的 `dataEncryptionKey` 解出 session key，本机 dataKey 型凭据（`access.key={encryption:{publicKey,machineKey},token}`，无 `secret`）能否解出是**方案成败 GATE**，Task 1 必须实测验证。

---

## 文件结构

| 文件 | 责任 | 动作 |
|------|------|------|
| `src-tauri/src/happy.rs` | backend 取数 + 解密 + 数据结构 + 命令 | 修改 |
| `src-tauri/src/lib.rs:223-224` | 命令注册（删旧增新） | 修改 |
| `src-tauri/Cargo.toml` | 可能新增 sealed-box 依赖 | 视 Task 1 结果 |
| `src/components/HappyRemotePanel.tsx` | 面板重构（TAB+开关+行） | 重写 |
| `src/components/HappySessionRow.tsx` | memo 化会话行 | 新建 |
| `src/styles/panels.ts` | 面板样式（迁出行内 style） | 修改 |
| `src/i18n.tsx` | 新增 i18n key（中/英） | 修改 |
| `src/App.tsx` | 远程 resume 回调 | 修改 |
| `src/components/ProjectPage.tsx:594` | 传 props 给面板 | 修改 |
| `src/test/happy-remote-panel.test.tsx` | 前端测试 | 重写 |

---

## Task 1: Spike — 验证解密链路与真标题字段名（GATE）

**目的：** 在写任何产品代码前，实测确认（a）本机会话能用明文 `encryptionKey` 解出 metadata；（b）远程会话能否用本机 dataKey 凭据解出 session key；（c）解密后 metadata 里真标题的确切字段名。这是方案成败门。

**Files:**
- Create: `src-tauri/src/bin/happy_spike.rs`（临时 spike，Task 2 完成后删除）

- [ ] **Step 1: 写 spike 程序**

```rust
// src-tauri/src/bin/happy_spike.rs
// 临时 spike：验证 happy 会话解密链路。完成验证后删除。
// 运行：cargo +stable run --bin happy_spike
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::fs;

fn home() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("HOME").unwrap())
}

/// dataKey 变体 aes-256-gcm 解密：bundle[0]==0，nonce=bundle[1..13]，
/// authTag=末16，ciphertext=中间。key 为 32 字节。
fn decrypt_data_key(bundle: &[u8], key: &[u8]) -> Option<Vec<u8>> {
    if bundle.len() < 13 + 16 || bundle[0] != 0 {
        return None;
    }
    let nonce = &bundle[1..13];
    let ct_and_tag = &bundle[13..];
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(Nonce::from_slice(nonce), ct_and_tag).ok()
}

fn main() {
    // 1) 读本机 sessions.json，取第一条带 encryptionKey 的会话。
    let sj: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home().join(".happy/sessions.json")).unwrap())
            .unwrap();
    let sessions = sj["sessions"].as_object().unwrap();
    println!("本机会话数: {}", sessions.len());

    // 2) 读 access.key 凭据结构。
    let acc: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home().join(".happy/access.key")).unwrap())
            .unwrap();
    println!("access.key 顶层字段: {:?}", acc.as_object().unwrap().keys().collect::<Vec<_>>());
    println!("有 secret 字段(legacy)吗: {}", acc.get("secret").is_some());
    println!("有 encryption 字段(dataKey)吗: {}", acc.get("encryption").is_some());

    // 3) 提示：本机 sessions.json 的 metadata 已是明文（无密文可解）。
    //    真正的密文 metadata 在 /v1/sessions 返回。此 spike 先打印结构，
    //    联网部分手动补：用 access.key.token 调 GET /v1/sessions，
    //    取一条 session 的密文 metadata + dataEncryptionKey，打印解密结果。
    let (sid, first) = sessions.iter().next().unwrap();
    println!("样例会话 {}: metadata.path={:?}, machineId={:?}, encryptionKey 前8={}",
        sid,
        first["metadata"]["path"].as_str(),
        first["metadata"]["machineId"].as_str(),
        &first.get("encryptionKey").and_then(|v| v.as_str()).unwrap_or("")[..8.min(
            first.get("encryptionKey").and_then(|v| v.as_str()).unwrap_or("").len())],
    );

    // 4) 验证算法可用：对一段自造密文 round-trip（确保 aes-gcm 接线正确）。
    let key = [7u8; 32];
    let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
    let nonce = [9u8; 12];
    let ct = cipher.encrypt(Nonce::from_slice(&nonce), b"{\"title\":\"hello\"}".as_ref()).unwrap();
    let mut bundle = vec![0u8];
    bundle.extend_from_slice(&nonce);
    bundle.extend_from_slice(&ct);
    let pt = decrypt_data_key(&bundle, &key).unwrap();
    println!("round-trip 解密: {}", String::from_utf8_lossy(&pt));
    let _ = STANDARD; // 保留 import
}
```

- [ ] **Step 2: 运行 spike，记录结果**

Run: `cargo +stable run --bin happy_spike`（在 `src-tauri/` 目录）
Expected: 打印本机会话数、access.key 字段结构、round-trip 解密出 `{"title":"hello"}`。

- [ ] **Step 3: 手动联网验证真标题字段名（人工执行，结论写回 spec）**

用 `access.key` 的 `token` 手动 curl backend（serverUrl 见 Step 4）：
```bash
TOKEN=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.happy/access.key')))['token'])")
# serverUrl 默认见下方 Step 4；替换 <SERVER>
curl -s -H "Authorization: Bearer $TOKEN" -H "X-Happy-Client: cli-coding-session/1.1.10" \
  <SERVER>/v1/sessions | python3 -m json.tool | head -60
```
观察返回结构：每条 session 是否有独立 `dataEncryptionKey`、`metadata`（密文 base64）、`seq` 等字段。

**判定门（GATE）：**
- 若本机凭据能解出远程会话 metadata 且含标题字段 → 记录字段名（如 `summary`/`title`），继续 Task 2 全量实现。
- 若**无法解出远程会话**（dataKey 凭据缺 secret，box 解不开）→ **降级方案**：远程 TAB 仅显示 `dataEncryptionKey` 解不出时回退「项目名+短id」（项目路径仍可能在 metadata 明文或 sessions.json 拿到）。在 spec §9 风险处记录实测结论，Task 2 按实测能力实现。

- [ ] **Step 4: 确认 serverUrl 读取位置**

Run（在 happy 安装目录）：
```bash
rg -o "https://[a-z.]*happy[a-z.]*|serverUrl[^,;]{0,80}|api\.cluster" \
  ~/.nvm/versions/node/*/lib/node_modules/happy/dist/*.cjs | sort -u | head
```
Expected: 找到默认 backend URL（形如 `https://api.cluster-fluster.com` 或类似）。记录到 spec，Task 2 写死为常量（本期不做自定义，见 spec §2 非目标）。

- [ ] **Step 5: 提交 spike 结论（不提交 spike 代码，下一 Task 删）**

```bash
git add docs/superpowers/specs/2026-06-20-happy-sessions-panel-design.md
git commit -m "docs(spec): 记录 happy 解密链路 spike 实测结论（真标题字段名/serverUrl/远程可解性）"
```

---

## Task 2: 后端 `happy_list_all_sessions` + 数据结构 + 单测

**Files:**
- Modify: `src-tauri/src/happy.rs`
- Modify: `src-tauri/src/lib.rs:223-224`
- Delete: `src-tauri/src/bin/happy_spike.rs`（Task 1 的 spike）

> 实现以 Task 1 实测结论为准：标题字段名用实测值；远程不可解则按降级方案。下方代码以「远程可解 + 标题字段名为 `summary`」为基准，若实测不同，替换字段名 / 退化逻辑。

- [ ] **Step 1: 删除 spike 文件**

```bash
rm src-tauri/src/bin/happy_spike.rs
```

- [ ] **Step 2: 在 happy.rs 抽出 daemon /list 内部函数（供 active 集合复用）**

把现有 `happy_list_remote_sessions` 的 HTTP 取数逻辑抽成内部函数（命令本身 Task 末删除）：

```rust
/// 调本机 daemon /list 拿活进程会话（仅 startedBy/happySessionId/pid）。
/// daemon 不可用时返回空 Vec（不报错，调用方据此把 active 全标 false）。
async fn fetch_daemon_children() -> Vec<RemoteSession> {
    let Ok(port) = daemon_port_or_err().await else {
        return Vec::new();
    };
    let url = format!("http://127.0.0.1:{}/list", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({}))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await;
    match resp {
        Ok(r) => match r.json::<ListResp>().await {
            Ok(body) => body.children,
            Err(_) => Vec::new(),
        },
        Err(_) => Vec::new(),
    }
}
```

- [ ] **Step 3: 写 HappySession 结构 + 解密辅助 + 单测（先失败）**

在 `happy.rs` 追加结构与纯函数（纯函数便于单测，不碰 IO）：

```rust
#[derive(Debug, Serialize, PartialEq)]
pub struct HappySession {
    pub id: String,
    pub title: Option<String>,
    pub project_path: String,
    pub machine_id: String,
    pub host: String,
    pub is_local_machine: bool,
    pub active: bool,
    pub flavor: Option<String>,
    pub lifecycle_state: String,
}

/// dataKey 变体 aes-256-gcm 解密。bundle[0]==0，nonce=bundle[1..13]，
/// 其后为 ciphertext||authTag（aes-gcm crate 的 decrypt 接受拼接形式）。
/// key 必须 32 字节。失败返回 None（调用方跳过该条）。
fn decrypt_data_key(bundle: &[u8], key: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
    if bundle.len() < 13 + 16 || bundle[0] != 0 || key.len() != 32 {
        return None;
    }
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(Nonce::from_slice(&bundle[1..13]), &bundle[13..]).ok()
}

/// 路径归一化（canonicalize 失败则原样返回去尾斜杠）。用于项目过滤前端比对，
/// 但归一化逻辑放后端无意义——前端做比对。此处仅 machineId 判定需要。
fn is_local(machine_id: &str, local_machine_id: &str) -> bool {
    !local_machine_id.is_empty() && machine_id == local_machine_id
}
```

单测（追加到 `happy.rs` 的 `#[cfg(test)] mod tests`）：

```rust
#[test]
fn decrypt_data_key_round_trip() {
    use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
    let key = [7u8; 32];
    let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
    let nonce = [9u8; 12];
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce), br#"{"summary":"hi"}"#.as_ref())
        .unwrap();
    let mut bundle = vec![0u8];
    bundle.extend_from_slice(&nonce);
    bundle.extend_from_slice(&ct);
    let pt = decrypt_data_key(&bundle, &key).expect("应解出");
    assert_eq!(&pt, br#"{"summary":"hi"}"#);
}

#[test]
fn decrypt_data_key_rejects_bad_prefix() {
    assert!(decrypt_data_key(&[1u8; 40], &[0u8; 32]).is_none());
}

#[test]
fn decrypt_data_key_rejects_wrong_key_len() {
    assert!(decrypt_data_key(&[0u8; 40], &[0u8; 16]).is_none());
}

#[test]
fn is_local_machine_judgement() {
    assert!(is_local("m1", "m1"));
    assert!(!is_local("m1", "m2"));
    assert!(!is_local("m1", "")); // 本机 id 缺失时一律非本机
}
```

- [ ] **Step 4: 运行单测确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml happy`
Expected: 编译失败或 `decrypt_data_key`/`is_local` 未定义 → 写入函数后通过。

- [ ] **Step 5: 写 access.key / settings.json 读取 + 单测**

```rust
struct AccessCredentials {
    token: String,
}

/// 读 ~/.happy/access.key。缺失 → Err("HAPPY_NOT_LOGGED_IN")。
fn read_access_credentials() -> Result<AccessCredentials, String> {
    let path = happy_home()
        .ok_or("no home")?
        .join("access.key");
    if !path.exists() {
        return Err("HAPPY_NOT_LOGGED_IN".into());
    }
    let v: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(&path).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let token = v
        .get("token")
        .and_then(|t| t.as_str())
        .ok_or("HAPPY_NOT_LOGGED_IN")?
        .to_string();
    Ok(AccessCredentials { token })
}

/// 读本机 machineId（~/.happy/settings.json）。缺失返回空串（→ 全部判为非本机）。
fn read_local_machine_id() -> String {
    happy_home()
        .map(|h| h.join("settings.json"))
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("machineId").and_then(|m| m.as_str()).map(String::from))
        .unwrap_or_default()
}
```

单测（用临时目录 mock happy_home —— 若 happy_home 不可注入，则改测纯解析逻辑，将解析抽成 `parse_access_token(&str)` / `parse_machine_id(&str)` 两个纯函数后测）：

```rust
fn parse_access_token(json: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(json)
        .ok()?
        .get("token")?
        .as_str()
        .map(String::from)
}

#[test]
fn parses_access_token() {
    assert_eq!(parse_access_token(r#"{"token":"abc","encryption":{}}"#).as_deref(), Some("abc"));
}

#[test]
fn rejects_access_without_token() {
    assert!(parse_access_token(r#"{"encryption":{}}"#).is_none());
    assert!(parse_access_token("garbage").is_none());
}
```

> 重构：`read_access_credentials` 内部改用 `parse_access_token`，保持单测覆盖纯逻辑。

- [ ] **Step 6: 运行单测确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml happy`
Expected: 所有 happy 单测 PASS。

- [ ] **Step 7: 写 happy_list_all_sessions 命令**

```rust
const HAPPY_SERVER_URL: &str = "<填入 Task1-Step4 实测的 serverUrl>";

#[derive(Deserialize)]
struct BackendSession {
    id: String,
    #[serde(rename = "dataEncryptionKey")]
    data_encryption_key: Option<String>,
    metadata: Option<String>, // 密文 base64
    #[serde(rename = "encryptionVariant")]
    encryption_variant: Option<String>,
    active: Option<bool>,
}

#[derive(Deserialize)]
struct SessionsResp {
    sessions: Vec<BackendSession>,
}

#[tauri::command]
pub async fn happy_list_all_sessions() -> Result<Vec<HappySession>, String> {
    // 1) 凭据 + 本机 machineId（阻塞读文件 → spawn_blocking）
    let (creds, local_mid, local_keys) = tokio::task::spawn_blocking(|| {
        let creds = read_access_credentials()?;
        let mid = read_local_machine_id();
        // 本机会话的明文 encryptionKey: { sessionId -> key_b64 }
        let keys = read_local_session_keys();
        Ok::<_, String>((creds, mid, keys))
    })
    .await
    .map_err(|e| e.to_string())??;

    // 2) 拉取 /v1/sessions
    let url = format!("{}/v1/sessions", HAPPY_SERVER_URL);
    let resp = reqwest::Client::new()
        .get(&url)
        .header("Authorization", format!("Bearer {}", creds.token))
        .header("X-Happy-Client", "cli-coding-session/nezha")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() == 401 {
        return Err("HAPPY_AUTH_EXPIRED".into());
    }
    let body: SessionsResp = resp.json().await.map_err(|e| e.to_string())?;

    // 3) 活进程集合
    let active_ids: std::collections::HashSet<String> = fetch_daemon_children()
        .await
        .into_iter()
        .map(|c| c.happy_session_id)
        .collect();

    // 4) 逐条解密 metadata，组装（单条失败跳过）
    let mut out = Vec::new();
    for s in body.sessions {
        match build_happy_session(&s, &local_mid, &local_keys, &active_ids) {
            Some(hs) => out.push(hs),
            None => { /* 解密失败/缺字段：跳过，debug 日志 */ }
        }
    }
    Ok(out)
}
```

辅助（解密单条 → HappySession；本机用 sessions.json 明文 key，远程按 Task1 实测能力）：

```rust
/// 读本机 sessions.json: { sessionId -> 明文 encryptionKey(b64) }
fn read_local_session_keys() -> std::collections::HashMap<String, String> {
    let mut m = std::collections::HashMap::new();
    if let Some(v) = happy_home()
        .map(|h| h.join("sessions.json"))
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    {
        if let Some(obj) = v.get("sessions").and_then(|s| s.as_object()) {
            for (sid, entry) in obj {
                if let Some(k) = entry.get("encryptionKey").and_then(|k| k.as_str()) {
                    m.insert(sid.clone(), k.to_string());
                }
            }
        }
    }
    m
}

/// 用本机明文 key 解 metadata（本机会话路径）；远程会话按 Task1 实测：
/// 可解则解、不可解则用 metadata 中明文字段或退化（project_path 尽力取，标题 None）。
fn build_happy_session(
    s: &BackendSession,
    local_mid: &str,
    local_keys: &std::collections::HashMap<String, String>,
    active_ids: &std::collections::HashSet<String>,
) -> Option<HappySession> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    // 取解密 key：本机会话用 sessions.json 明文 key
    let key_b64 = local_keys.get(&s.id)?;
    let key = STANDARD.decode(key_b64).ok()?;
    let cipher_meta = STANDARD.decode(s.metadata.as_deref()?).ok()?;
    let plain = decrypt_data_key(&cipher_meta, &key)?;
    let meta: serde_json::Value = serde_json::from_slice(&plain).ok()?;

    let machine_id = meta.get("machineId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    Some(HappySession {
        id: s.id.clone(),
        // 标题字段名以 Task1 实测为准（此处假设 "summary"）
        title: meta.get("summary").and_then(|v| v.as_str()).map(String::from),
        project_path: meta.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        is_local_machine: is_local(&machine_id, local_mid),
        machine_id,
        host: meta.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        active: active_ids.contains(&s.id) || s.active.unwrap_or(false),
        flavor: meta.get("flavor").and_then(|v| v.as_str()).map(String::from),
        lifecycle_state: meta.get("lifecycleState").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    })
}
```

> **若 Task 1 实测远程会话可用本机凭据解出**：把 `build_happy_session` 的取 key 逻辑扩展为「本机 sessions.json 没有该 id 时，从 `s.data_encryption_key` 解 box 拿 key」，并新增对应单测。否则远程会话因 `local_keys.get` 返回 None 被跳过 —— 此时退化为「远程 TAB 只显示本机 sessions.json 也记录过的会话」，在 spec 记录该限制。

- [ ] **Step 8: 删旧命令、注册新命令**

在 `happy.rs` 删除 `#[tauri::command] pub async fn happy_list_remote_sessions`（其 HTTP 逻辑已被 Step 2 的 `fetch_daemon_children` 取代）。保留 `happy_stop_remote_session`、`happy_daemon_ensure`、`happy_daemon_status`、`happy_available`。

在 `src-tauri/src/lib.rs` 改注册（当前 223 行）：

```rust
// 删除这行：
//   happy::happy_list_remote_sessions,
// 替换为：
            happy::happy_list_all_sessions,
```

- [ ] **Step 9: 编译 + 全 happy 单测**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml happy`
Expected: 编译通过，所有 happy 单测 PASS（含 decrypt_data_key_*、is_local_*、parse_access_token_*、原有 parse_daemon_state 等）。

- [ ] **Step 10: 提交**

```bash
git add src-tauri/src/happy.rs src-tauri/src/lib.rs
git commit -m "feat(happy): backend happy_list_all_sessions 经 /v1/sessions 取全量会话+解密 metadata"
```

---

## Task 3: 前端面板重构（TAB + 开关 + memo 行 + i18n）

**Files:**
- Modify: `src/i18n.tsx`（en ~509-510 / zh ~1012-1013 区块）
- Create: `src/components/HappySessionRow.tsx`
- Rewrite: `src/components/HappyRemotePanel.tsx`
- Modify: `src/styles/panels.ts`（追加样式）
- Modify: `src/components/ProjectPage.tsx:594`（传 props）

- [ ] **Step 1: 加 i18n key（中英成对）**

在 `src/i18n.tsx` 的 en 区块（`"happyRemote.stop"` 之后）追加：

```ts
    "happyRemote.tabLocal": "This machine",
    "happyRemote.tabRemote": "Remote machines",
    "happyRemote.scopeProject": "This project",
    "happyRemote.scopeAll": "All projects",
    "happyRemote.refresh": "Refresh",
    "happyRemote.resume": "Resume here",
    "happyRemote.notLoggedIn": "Not logged in to Happy. Run `happy` in a terminal, then refresh.",
    "happyRemote.authExpired": "Happy login expired. Run `happy` in a terminal to re-login, then refresh.",
    "happyRemote.loadError": "Failed to load sessions",
    "happyRemote.resumePathMissing": "Session working dir not found locally; cannot resume.",
```

在 zh 区块（`"停止会话"` 之后）追加对应：

```ts
    "happyRemote.tabLocal": "本机",
    "happyRemote.tabRemote": "远程机器",
    "happyRemote.scopeProject": "仅本项目",
    "happyRemote.scopeAll": "全部项目",
    "happyRemote.refresh": "刷新",
    "happyRemote.resume": "在本机恢复",
    "happyRemote.notLoggedIn": "未登录 Happy。请在终端运行 `happy` 后刷新。",
    "happyRemote.authExpired": "Happy 登录已过期。请在终端运行 `happy` 重新登录后刷新。",
    "happyRemote.loadError": "加载会话失败",
    "happyRemote.resumePathMissing": "该会话的工作目录在本机不存在，无法恢复。",
```

- [ ] **Step 2: 加面板样式到 panels.ts**

在 `src/styles/panels.ts` 的 `satisfies` 收尾对象前追加键（沿用现有 `var(--*)` token）：

```ts
  happyTabBar: { display: "flex", gap: 4, padding: "0 12px 8px" },
  happyTab: {
    flex: 1, padding: "6px 0", fontSize: 12, cursor: "pointer",
    background: "transparent", border: "none", borderBottom: "2px solid transparent",
    color: "var(--text-dim)",
  },
  happyTabActive: {
    flex: 1, padding: "6px 0", fontSize: 12, cursor: "pointer",
    background: "transparent", border: "none", borderBottom: "2px solid var(--accent)",
    color: "var(--text-primary)", fontWeight: 600,
  },
  happyScopeToggle: {
    fontSize: 11, cursor: "pointer", background: "transparent",
    border: "1px solid var(--border-dim)", borderRadius: 4, padding: "2px 8px",
    color: "var(--text-dim)",
  },
  happyRow: {
    display: "flex", flexDirection: "column" as const, gap: 2,
    padding: "8px 12px", borderBottom: "1px solid var(--border-dim)",
  },
  happyRowTitle: { fontSize: 13, color: "var(--text-primary)", fontWeight: 500 },
  happyRowSub: { fontSize: 11, color: "var(--text-dim)" },
  happyDot: { color: "var(--success, #3fb950)", marginRight: 4 },
} satisfies // ← 注意：把上面追加到原 satisfies 之前，保留原收尾
```

> 实现注意：上面是新增的样式键，插入到 `panels.ts` 现有对象内（`} satisfies Record<...>` 之前），不要破坏原 `satisfies` 收尾。

- [ ] **Step 3: 写 HappySessionRow.tsx（memo 行）**

```tsx
import { memo } from "react";
import s from "../styles";
import { useI18n } from "../i18n";

export interface HappySessionVM {
  id: string;
  title: string | null;
  projectPath: string;
  machineId: string;
  host: string;
  isLocalMachine: boolean;
  active: boolean;
  flavor: string | null;
  lifecycleState: string;
}

function basename(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

interface Props {
  session: HappySessionVM;
  showProjectPrefix: boolean; // 全部项目模式下 true
  onStop?: (id: string) => void;     // 仅本机活进程
  onResume?: (s: HappySessionVM) => void; // 仅远程
}

export const HappySessionRow = memo(function HappySessionRow({
  session, showProjectPrefix, onStop, onResume,
}: Props) {
  const { t } = useI18n();
  const proj = basename(session.projectPath);
  const title = session.title ?? `${proj} · ${session.id.slice(0, 8)}`;
  const subParts = [
    showProjectPrefix ? proj : null,
    session.flavor,
    session.active ? session.lifecycleState || "active" : session.lifecycleState,
    !session.isLocalMachine ? session.host : null,
  ].filter(Boolean);
  return (
    <div style={s.happyRow}>
      <div style={s.happyRowTitle}>
        {session.active && <span style={s.happyDot}>●</span>}
        {title}
      </div>
      <div style={s.happyRowSub}>
        {subParts.join(" · ")}
        {session.isLocalMachine && session.active && onStop && (
          <button
            title={t("happyRemote.stop")}
            style={s.happyScopeToggle}
            onClick={() => onStop(session.id)}
          >
            {t("happyRemote.stop")}
          </button>
        )}
        {!session.isLocalMachine && onResume && (
          <button
            title={t("happyRemote.resume")}
            style={s.happyScopeToggle}
            onClick={() => onResume(session)}
          >
            {t("happyRemote.resume")}
          </button>
        )}
      </div>
    </div>
  );
});
```

- [ ] **Step 4: 重写 HappyRemotePanel.tsx**

```tsx
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Smartphone } from "lucide-react";
import s from "../styles";
import { useI18n } from "../i18n";
import { HappySessionRow, type HappySessionVM } from "./HappySessionRow";

// 后端 HappySession（snake_case）→ 前端 VM（camelCase）
interface RawSession {
  id: string;
  title: string | null;
  project_path: string;
  machine_id: string;
  host: string;
  is_local_machine: boolean;
  active: boolean;
  flavor: string | null;
  lifecycle_state: string;
}

function normalizePath(p: string): string {
  return p.replace(/\/+$/, "");
}

interface Props {
  currentProjectPath: string;
  onResumeRemote: (session: HappySessionVM) => void;
}

export function HappyRemotePanel({ currentProjectPath, onResumeRemote }: Props) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<HappySessionVM[]>([]);
  const [tab, setTab] = useState<"local" | "remote">("local");
  const [scopeAll, setScopeAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const raw = await invoke<RawSession[]>("happy_list_all_sessions");
      setSessions(
        raw.map((r) => ({
          id: r.id, title: r.title, projectPath: r.project_path,
          machineId: r.machine_id, host: r.host, isLocalMachine: r.is_local_machine,
          active: r.active, flavor: r.flavor, lifecycleState: r.lifecycle_state,
        })),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const onStop = useCallback((id: string) => {
    invoke("happy_stop_remote_session", { sessionId: id }).then(() => load());
  }, [load]);

  const filtered = useMemo(() => {
    const cur = normalizePath(currentProjectPath);
    return sessions.filter((x) => {
      if (tab === "local" && !x.isLocalMachine) return false;
      if (tab === "remote" && x.isLocalMachine) return false;
      if (!scopeAll && normalizePath(x.projectPath) !== cur) return false;
      return true;
    });
  }, [sessions, tab, scopeAll, currentProjectPath]);

  const errMsg =
    error === "HAPPY_NOT_LOGGED_IN" ? t("happyRemote.notLoggedIn")
    : error === "HAPPY_AUTH_EXPIRED" ? t("happyRemote.authExpired")
    : error ? `${t("happyRemote.loadError")}: ${error}`
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 12 }}>
        <Smartphone size={16} />
        <span style={{ flex: 1, fontWeight: 600 }}>{t("toolbar.happyRemote")}</span>
        <button style={s.happyScopeToggle} onClick={() => setScopeAll((v) => !v)}>
          {scopeAll ? t("happyRemote.scopeAll") : t("happyRemote.scopeProject")}
        </button>
        <button style={s.happyScopeToggle} onClick={() => void load()}>
          {t("happyRemote.refresh")}
        </button>
      </div>
      <div style={s.happyTabBar}>
        <button style={tab === "local" ? s.happyTabActive : s.happyTab} onClick={() => setTab("local")}>
          {t("happyRemote.tabLocal")}
        </button>
        <button style={tab === "remote" ? s.happyTabActive : s.happyTab} onClick={() => setTab("remote")}>
          {t("happyRemote.tabRemote")}
        </button>
      </div>
      {errMsg && <div style={{ color: "var(--text-dim)", padding: 12 }}>{errMsg}</div>}
      {!errMsg && filtered.length === 0 && !loading && (
        <div style={{ color: "var(--text-dim)", padding: 12 }}>{t("happyRemote.empty")}</div>
      )}
      <div style={{ overflowY: "auto" }}>
        {filtered.map((sess) => (
          <HappySessionRow
            key={sess.id}
            session={sess}
            showProjectPrefix={scopeAll}
            onStop={tab === "local" ? onStop : undefined}
            onResume={tab === "remote" ? onResumeRemote : undefined}
          />
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 5: ProjectPage 传 props（component 现无 props）**

`src/components/ProjectPage.tsx` 当前（~594 行）：

```tsx
              <HappyRemotePanel />
```

改为（`project.path` 已在该作用域可用，见同文件多处 `projectPath={project.path}`；resume 回调从 ProjectPage 的 props 透传，来自 App.tsx，Task 4 接线）：

```tsx
              <HappyRemotePanel
                currentProjectPath={project.path}
                onResumeRemote={onResumeRemoteHappy}
              />
```

在 ProjectPage 的 props 接口加 `onResumeRemoteHappy: (session: HappySessionVM) => void`（从 `./HappySessionRow` import 类型），并在 ProjectPage 被渲染处（`src/App.tsx` 渲染 `<ProjectPage .../>`）透传同名回调。

- [ ] **Step 6: 编译前端 + 类型检查**

Run: `pnpm build`
Expected: TypeScript 编译通过，无类型错误。

- [ ] **Step 7: 提交**

```bash
git add src/i18n.tsx src/styles/panels.ts src/components/HappySessionRow.tsx src/components/HappyRemotePanel.tsx src/components/ProjectPage.tsx
git commit -m "feat(happy): 面板重构 本机/远程双TAB+项目过滤+真标题显示"
```

---

## Task 4: 远程会话「本机 resume」回调（App.tsx）

**Files:**
- Modify: `src/App.tsx`（新增 `handleResumeRemoteHappy`，透传到 ProjectPage）

- [ ] **Step 1: 写 handleResumeRemoteHappy**

在 `src/App.tsx` 中（紧邻现有 `handleResumeTask`，~741 行后）新增。逻辑：按会话 `projectPath` 归一化匹配本机已打开项目；匹配到则建一个 happy 任务并 resume，未匹配则 toast 报错。

```tsx
function handleResumeRemoteHappy(session: {
  id: string;
  projectPath: string;
}) {
  const norm = (p: string) => p.replace(/\/+$/, "");
  const project = projects.find((p) => norm(p.path) === norm(session.projectPath));
  if (!project) {
    showToast(t("happyRemote.resumePathMissing"), "warning");
    return;
  }
  const taskId = `${Date.now()}`;
  const baseTask: Task = {
    id: taskId,
    projectId: project.id,
    prompt: "",
    name: `happy-${session.id.slice(0, 8)}`,
    agent: "happy",
    permissionMode: "default",
    status: "pending",
    createdAt: Date.now(),
    happySessionId: session.id,
    happyStartingMode: "local",
  };
  setTasks((prev) => {
    const next = [baseTask, ...prev];
    persistProjectTasks(project.id, next, showToast, formatSaveTasksError);
    return next;
  });
  setActiveProject(project);
  mountProject(project.id);
  updateProjectView(project.id, { selectedTaskId: taskId, isNewTask: false });
  tm.resetTaskTerminal(taskId);
  // 复用现有 resume 通路：happy resume <happySessionId>
  invokeResumeTask(baseTask, project, "happy", session.id);
}
```

> `permissionMode` 默认值若 `"default"` 非法，取 NewTaskView 默认值（检索 `permissionMode:` 默认）。`Task` 必填字段以 `src/types.ts` 的 `Task` 接口为准，缺字段补齐。

- [ ] **Step 2: 透传回调到 ProjectPage**

在 `src/App.tsx` 渲染 `<ProjectPage>` 处加 `onResumeRemoteHappy={handleResumeRemoteHappy}`。

- [ ] **Step 3: 编译**

Run: `pnpm build`
Expected: 通过。

- [ ] **Step 4: 提交**

```bash
git add src/App.tsx src/components/ProjectPage.tsx
git commit -m "feat(happy): 远程会话在本机 resume（落会话原项目，路径缺失则报错）"
```

---

## Task 5: 前端测试重写 + 全量自测

**Files:**
- Rewrite: `src/test/happy-remote-panel.test.tsx`

- [ ] **Step 1: 写新测试（先失败）**

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappyRemotePanel } from "../components/HappyRemotePanel";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const localSession = {
  id: "local01abcdef", title: "修复登录态", project_path: "/proj/nezha",
  machine_id: "m-local", host: "mac.local", is_local_machine: true,
  active: true, flavor: "claude", lifecycle_state: "running",
};
const remoteSession = {
  id: "remote02ghijkl", title: null, project_path: "/proj/other",
  machine_id: "m-remote", host: "server.local", is_local_machine: false,
  active: false, flavor: "claude", lifecycle_state: "idle",
};

beforeEach(() => invokeMock.mockReset());

function mockList(sessions: unknown[]) {
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === "happy_list_all_sessions") return Promise.resolve(sessions);
    return Promise.resolve(true);
  });
}

describe("HappyRemotePanel", () => {
  it("本机 TAB 默认显示本机会话标题", async () => {
    mockList([localSession, remoteSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/nezha" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("修复登录态")).toBeTruthy());
    expect(screen.queryByText(/remote02/)).toBeNull();
  });

  it("切到远程 TAB 显示远程会话（标题回退项目名+短id）", async () => {
    mockList([localSession, remoteSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/other" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("happyRemote.tabRemote")).toBeTruthy());
    fireEvent.click(screen.getByText("happyRemote.tabRemote"));
    await waitFor(() => expect(screen.getByText(/other · remote02/)).toBeTruthy());
  });

  it("仅本项目过滤：非当前项目会话被隐藏", async () => {
    mockList([localSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/elsewhere" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("happyRemote.empty")).toBeTruthy());
  });

  it("全部项目开关：显示其他项目会话", async () => {
    mockList([localSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/elsewhere" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("happyRemote.empty")).toBeTruthy());
    fireEvent.click(screen.getByText("happyRemote.scopeProject"));
    await waitFor(() => expect(screen.getByText("修复登录态")).toBeTruthy());
  });

  it("本机活进程行 stop 调用 happy_stop_remote_session", async () => {
    mockList([localSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/nezha" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("修复登录态")).toBeTruthy());
    fireEvent.click(screen.getByTitle("happyRemote.stop"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("happy_stop_remote_session", { sessionId: "local01abcdef" }),
    );
  });

  it("远程行点 resume 调用回调，且无 stop 按钮", async () => {
    const onResume = vi.fn();
    mockList([remoteSession]);
    render(<HappyRemotePanel currentProjectPath="/proj/other" onResumeRemote={onResume} />);
    await waitFor(() => expect(screen.getByText("happyRemote.tabRemote")).toBeTruthy());
    fireEvent.click(screen.getByText("happyRemote.tabRemote"));
    await waitFor(() => expect(screen.getByTitle("happyRemote.resume")).toBeTruthy());
    expect(screen.queryByTitle("happyRemote.stop")).toBeNull();
    fireEvent.click(screen.getByTitle("happyRemote.resume"));
    expect(onResume).toHaveBeenCalledWith(expect.objectContaining({ id: "remote02ghijkl" }));
  });

  it("未登录显示登录提示", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_all_sessions") return Promise.reject("HAPPY_NOT_LOGGED_IN");
      return Promise.resolve(true);
    });
    render(<HappyRemotePanel currentProjectPath="/proj/nezha" onResumeRemote={() => {}} />);
    await waitFor(() => expect(screen.getByText("happyRemote.notLoggedIn")).toBeTruthy());
  });
});
```

- [ ] **Step 2: 运行测试确认失败 → 实现到通过**

Run: `pnpm test -- happy-remote-panel`
Expected: 初次 FAIL（旧实现/接口不匹配）；Task 3 组件就位后全 PASS。

- [ ] **Step 3: 全量自测**

Run（依次）：
```bash
pnpm build
pnpm test
cargo +stable test --manifest-path src-tauri/Cargo.toml
```
Expected: 三者全通过。Rust 须用 `+stable`（nightly 会因 pathfinder_simd 报错）。

- [ ] **Step 4: 手动冒烟（人工）**

启动应用，打开 Happy 面板：本机 TAB 显示带标题的本机会话、活进程有绿点和 stop；切远程 TAB 看其他机器会话（按 Task1 实测能力）；切「全部项目」看跨项目会话；远程行 resume 拉起本机任务。

- [ ] **Step 5: 提交**

```bash
git add src/test/happy-remote-panel.test.tsx
git commit -m "test(happy): 面板 TAB/过滤/标题回退/stop/resume/登录态测试"
```

---

## 自检结论

- **Spec 覆盖**：双 TAB（T3）、真标题+回退（T2/T3）、项目过滤+全局开关（T3）、本机 stop（T3）、远程 resume 落原项目+路径缺失报错（T4）、解密链路（T1/T2）、命令增删（T2）、错误/空态（T3）、测试（T2/T5）—— 全覆盖。
- **关键风险已前置**：远程会话可解性 + 真标题字段名作为 Task 1 GATE 实测，不在纸面假设上盖楼；不可解则降级，spec 记录。
- **类型一致**：后端 `HappySession`(snake_case) ↔ 前端 `RawSession`→`HappySessionVM`(camelCase) 映射在 T3-Step4 显式处理；`onStop`/`onResume` 签名跨 T3 行组件与 T4 回调一致。

## Execution Handoff

计划已保存到 `docs/superpowers/plans/2026-06-20-happy-sessions-panel.md`。两种执行方式：

1. **Subagent-Driven（推荐）** — 每个 Task 派新 subagent，Task 间复查，迭代快。
2. **Inline Execution** — 本会话内按 executing-plans 批量执行，带检查点复查。

选哪种？



