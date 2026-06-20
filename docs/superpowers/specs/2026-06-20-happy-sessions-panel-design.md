# Happy 会话面板重构设计

> 状态：GATE 实测后重定方案（见 §10/§11，单一本机会话面板）
> 日期：2026-06-20
> 关联记忆：happy 同级 agent 类型设计、happy resume 降级、本地 backend 取数链路

> **⚠️ 重要：§2–§8 为初版「双 TAB + 远程」设计，已被 Task 1 GATE 实测否决。
> 最终生效方案见 §11。阅读顺序：§1 背景 → §10 GATE 结论 → §11 最终方案。**

## 1. 背景与问题

当前 `HappyRemotePanel`（`src/components/HappyRemotePanel.tsx`）调用 daemon `/list`
（`happy_list_remote_sessions`），存在三个问题：

1. **只显示本机 daemon 子进程**，看不到其他装了 happy 的机器跑的会话。daemon
   `/list` 仅返回本机 daemon 自己 spawn 的子进程。
2. **只显示会话 ID**（裸 cuid），无标题、无项目，多会话无法区分。
3. **不分项目、不分机器**，全部平铺。

### 调研确认的硬约束

- daemon `/list` 字段仅 `startedBy / happySessionId / pid`，**无标题、无 cwd**，
  且只覆盖本机活进程。
- `~/.happy/sessions.json`（本地，按 happySessionId 索引）含明文 `encryptionKey`
  + `metadata.path`（项目 cwd）+ `machineId` + `host` + `lifecycleState`，
  但**无标题字段**。
- 真标题（happy 的 `mcp__happy__change_title` 工具写入）只存在于加密 backend。
- **唯一能同时拿到「远程机器会话 + 真标题 + 项目路径」的本地可行链路**：
  backend `GET /v1/sessions`，凭据为 `~/.happy/access.key`（JSON `{encryption, token}`），
  返回的加密 metadata 用本地 `encryptionKey` 解密。

## 2. 目标

- TAB 按**机器**切分：本机 / 远程机器（按 `machineId == 本机 machineId` 判定）。
- 顶部全局开关：仅当前项目（默认）/ 全部项目。
- 每行显示**标题**（拿不到则回退「项目名 · 短id」），副标题为项目名 · flavor · 状态。
- 本机活进程行：绿点 + stop 按钮。
- 远程机器行：支持「在本机 resume」（`happy resume <id>`），落到该会话原项目。

### 非目标（YAGNI）

- 不做轮询刷新（手动 + 进入时各一次）。
- 不在本期支持自建 backend serverUrl 配置（读 happy 自身 config 的默认值）。
- 不做远程进程的跨机 stop（本机 daemon 停不了远程进程）。
- legacy 加密变体（nacl secretbox）：本期仅做防御性识别，实测全为 dataKey；
  真遇到 legacy 再引 nacl 依赖。

## 3. 架构

```
┌──────────────── 前端 HappyRemotePanel ────────────────┐
│  顶部：标题 + [仅本项目 ⇄ 全部] 开关 + 🔄 刷新           │
│  TAB：[ 本机 ] [ 远程机器 ]                             │
│  列表：HappySessionRow（memo 化）                       │
└───────────────────────┬───────────────────────────────┘
                        │ invoke
        ┌───────────────▼────────────────┐
        │ Rust happy_list_all_sessions()  │
        │  1. 读 access.key → token+key   │
        │  2. 读 settings.json → 本机 mid  │
        │  3. GET /v1/sessions (Bearer)   │
        │  4. 解密每条 metadata (aes-gcm) │
        │  5. daemon /list → active 集合  │
        │  6. 组装 HappySession[]         │
        └─────────────────────────────────┘
```

数据沿用现有模式：前端 `invoke<HappySession[]>`，密钥/token 不出 Rust。

## 4. 后端设计（`src-tauri/src/happy.rs`）

### 4.1 数据结构

```rust
#[derive(Debug, Serialize)]
pub struct HappySession {
    pub id: String,               // happySessionId (cuid)
    pub title: Option<String>,    // 解密 metadata 得；拿不到为 None
    pub project_path: String,     // metadata.path（会话原 cwd）
    pub machine_id: String,       // metadata.machineId
    pub host: String,             // metadata.host
    pub is_local_machine: bool,   // machine_id == 本机 machineId
    pub active: bool,             // id 在本机 daemon /list 活进程集合内
    pub flavor: Option<String>,   // claude / codex
    pub lifecycle_state: String,  // running / ...
}
```

### 4.2 新命令

```rust
#[tauri::command]
pub async fn happy_list_all_sessions() -> Result<Vec<HappySession>, String>
```

流程（全程 `spawn_blocking` 包阻塞操作）：

1. **凭据**：读 `~/.happy/access.key` → `{ encryption, token }`。
   - 文件缺失 → `Err("HAPPY_NOT_LOGGED_IN")`（前端识别为「请在终端运行 happy 登录」）。
2. **本机标识**：读 `~/.happy/settings.json` 的 `machineId`。
3. **拉取**：`GET {serverUrl}/v1/sessions`，头：
   - `Authorization: Bearer <token>`
   - `X-Happy-Client: cli-coding-session/<ver>`
   - 超时 10s；HTTP 401 → `Err("HAPPY_AUTH_EXPIRED")`。
4. **解密**：对每条 session 的加密 `metadata`（base64）：
   - `encryptionVariant == "dataKey"` → aes-256-gcm：`bundle[0]==0`，
     `nonce = bundle[1..13]`，`authTag = bundle[末16]`，`ciphertext = 中间`，
     key 来自本地 `sessions.json` 该会话的 `encryptionKey`（或 access.key.encryption）。
   - `encryptionVariant == "legacy"` → nacl secretbox（本期仅识别，命中则跳过 + 日志）。
   - 单条解密失败 → **跳过该条**（不整体失败），debug 日志记录。
5. **活进程**：调一次本机 daemon `/list`（复用 `happy_list_remote_sessions` 内部逻辑），
   得到活进程 id 集合 → 标 `active`。daemon 不可用时 `active` 全 false（不阻断列表）。
6. 组装返回 `Vec<HappySession>`。

`serverUrl` 从 happy config 读取默认官方地址（实施切片确认读取位置）。

### 4.3 命令增删

- **新增** `happy_list_all_sessions`（注册进 `lib.rs` 的 `invoke_handler!`）。
- **删除** `happy_list_remote_sessions`（被取代；其 daemon `/list` 逻辑抽成内部
  函数供 active 集合复用）。
- **保留** `happy_stop_remote_session`（stop 本机活进程用）。
- **保留** `happy_daemon_ensure` / `happy_daemon_status`（取活进程用）。

## 5. 前端设计（`src/components/HappyRemotePanel.tsx`）

### 5.1 布局

```
┌─────────────────────────────────────┐
│ 📱 Happy 会话    [仅本项目 ⇄ 全部] 🔄 │
├─────────────────────────────────────┤
│  [ 本机* ]   [ 远程机器 ]            │  * 默认选中
├─────────────────────────────────────┤
│ ● 修复登录态丢失的 bug                │
│   nezha · claude · 活跃       [停止]  │
│ ○ 重构 happy 面板                     │
│   nezha · claude                      │
└─────────────────────────────────────┘
```

### 5.2 行为

- **全局开关**：默认「仅本项目」——按 `project_path` 与当前项目路径
  （canonicalize 归一化后）匹配过滤。「全部」时每行副标题前缀显示项目名。
- **TAB**：`本机`（`is_local_machine`）默认；`远程机器`（!is_local_machine），
  远程行副标题额外显示 `host`。
- **每行**：
  - 主标题 = `title ?? "项目名 · 短id"`。
  - 副标题 = `项目名 · flavor · 状态`（全部项目模式下含项目名）。
  - `active` → 绿点。
  - 本机行 `active` → stop 按钮；远程行 → resume 按钮（见 §6）；远程行无 stop。
- **刷新**：进入时一次 + 手动按钮；resume/stop 后局部刷新。无轮询。

### 5.3 错误/空态

- `HAPPY_NOT_LOGGED_IN` / `HAPPY_AUTH_EXPIRED` → 「未登录 Happy，请在终端运行
  `happy` 登录后刷新」。
- 网络错误 → 错误文案 + 重试。
- 当前 TAB/过滤无结果 → 友好空态。

### 5.4 规范

- 行内 `style` 迁入 `src/styles/`（panels 模块）；行抽成 memo 化 `HappySessionRow`。
- TAB 优先用已装 Radix（无 Tabs 包则简单按钮组）。
- i18n：新增 key（中/英）覆盖 TAB 名、开关、登录提示、resume/stop。

## 6. 远程会话「本机 resume」流程

点远程行 resume：

1. 取该会话 `project_path`。
2. 在本机已打开 nezha 项目中查找 `project.path` 与之匹配者（归一化比较）。
3. **匹配到** → 在该项目下新建 Task（`agent: "happy"`, `happySessionId: <id>`,
   `happyStartingMode: "local"`），走现有 `resume_task`（`pty.rs`）拉起
   `happy resume <id>`，本机可见实时终端。
4. **未匹配（path 在本机无对应项目）** → inline/toast **明确报错**，不创建任务。
   不静默、不让用户选目录（本期）。

复用现有 `resume_task`，不新增 Rust resume 逻辑。`App.tsx` 向面板传入
「在指定项目创建并 resume happy 任务」的回调。

## 7. 测试

### Rust 单测（`+stable` 工具链）

- aes-256-gcm dataKey 解密：固定向量 round-trip。
- machineId 本机判定。
- project_path 归一化匹配（含 macOS `/tmp`→`/private/tmp`）。
- access.key 解析：正常 / 缺失 / 字段缺失分支。
- metadata 单条解密失败时跳过、不影响其余条目。

### 前端测（扩展 `src/test/happy-remote-panel.test.tsx`）

- TAB 切换显示对应机器会话。
- 全局开关过滤当前项目 / 全部。
- 标题回退（无 title → 项目名+短id）。
- 401 → 登录提示空态。
- 本机活进程行有 stop；远程行有 resume、无 stop。
- resume 调用回调 / path 未匹配报错。

## 8. 实施切片建议

1. **Spike**：Rust 跑通 access.key 读取 + `/v1/sessions` 拉取 + 解密一条 metadata，
   **打印解密后完整 metadata 确认真标题字段名**（schema 仅声明 path/flavor/...
   但 passthrough，标题字段名需实测）。拿不到标题 → 回退方案生效。
2. 后端 `happy_list_all_sessions` 完整实现 + 单测 + 命令增删注册。
3. 前端面板重构（TAB + 开关 + 行 + 样式迁移 + i18n）+ 前端测。
4. 远程 resume 回调接 `App.tsx` + `resume_task`。
5. 自测：`pnpm build` + `pnpm test` + `cargo +stable test`。

## 9. 风险

- **真标题字段名未知**：切片 1 spike 确认；拿不到则回退「项目名 · 短id」，
  不阻断其余功能。
- **token 过期**：明确提示重登，不静默失败。
- **legacy 变体**：实测全 dataKey，本期不实现；命中则跳过并日志。

## 10. Task 1 GATE 实测结论（2026-06-20）

环境：自建服务器 `HAPPY_SERVER_URL=https://happy-api.nexus.lingmiaoai.com`
（来自用户 `.zshrc`，nezha 经 `platform::login_shell_env()` 可取；happy CLI 逻辑为
`process.env.HAPPY_SERVER_URL || "https://api.cluster-fluster.com"`，无配置文件回退）。
`GET /v1/sessions` 带 `Bearer <access.key.token>` → HTTP 200，返回 `{sessions:[…]}`，
每条含 `id/seq/createdAt/updatedAt/active/activeAt/metadata(密文)/metadataVersion/`
`agentState(密文)/dataEncryptionKey/lastMessage`。

### 10.1 真标题字段名（修正 §4.2）

标题在解密后 metadata 的 **`summary.text`**（对象，非字符串）：
`summary: { text: "…", updatedAt: <ms> }`。其余字段确认：`path`/`machineId`/`host`/
`flavor`/`lifecycleState` 均与 §4.1 一致。

### 10.2 解密可行性（GATE 关键，否决 §2 远程目标）

CLI 解密链：每条 session 的 `dataEncryptionKey = [variant] + box(ephPub32+nonce24+ct)`，
`decryptBoxBundle` 用 `tweetnacl.box.open(ct, nonce, ephPub, recipientSecretKey)` 解出
per-session key，再用该 key 做 aes-256-gcm 解 metadata。`recipientSecretKey` 来自
`deriveContentKeyPair(credentials.secret)`，**仅 legacy 凭据有 `secret`**。

本机 access.key 是 **dataKey 型**：`{encryption:{publicKey, machineKey}, token}`，
**无 `secret` → 无 contentKeyPair → 无法解任何会话的 box**。实测确认：
- 用 `machineKey` 解 box → `CryptoError`（连本机会话的 box 也解不开）。
- `scalarmult_base(machineKey) != publicKey`，machineKey 不是 box 私钥。

**结论：**
- **本机会话**（在 `~/.happy/sessions.json`，实测 21/100 条）：sessions.json 缓存
  明文 `encryptionKey`（32B，每会话不同）→ aes-256-gcm 直接解 metadata，**可拿真标题** ✅。
- **远程会话**（不在本机 sessions.json，实测 79/100 条）：metadata/agentState 全密文，
  box 解不开 → **拿不到标题/项目路径/机器信息，对 nezha 是黑盒** ❌。

### 10.3 对设计的影响

§2 目标「远程机器 TAB + 远程真标题 + 远程 resume」**在 dataKey 凭据下不可实现**
（远程会话信息无法解密）。需用户决策方案走向（见交接）。本机会话侧的真标题/项目过滤
/stop 仍完全可行。

### 10.4 为何 web 能显示标题，本机不能（根因，已查实）

服务器只存**密文** metadata（实测 backend 返回的 metadata 是 13KB 密文 base64），
服务端不知标题。端到端加密：标题在客户端解密后才可见。
- **Web** 登录时浏览器持有账户主密钥 `secret`，派生 `contentKeyPair` 解每条会话的
  `dataEncryptionKey` box → 拿 per-session key → 解 metadata → 显示 `summary.text`。
- **本机** 走 **dataKey 配对**（CLI 配对代码：收到授权方响应后若 `decrypted[0]==0`
  则只取 `publicKey=decrypted.slice(1,33)`，`machineKey` 本机随机生成，**secret 不下发**）。
  解 box 必需的 `secret` 被刻意排除在本机之外——这是安全设计，非缺陷。
- 解历史/远程会话需本机存在 `~/.happy/agent.key`（含 `secret`，由 `happy-agent auth
  login` 生成）。本机全盘无此文件，CLI 自身也因此拒绝 resume 历史会话。

## 11. 最终方案（用户决策：只做本机 TAB + 联网取真标题）

### 11.1 范围

- **单一会话面板**，无远程 TAB（删除「本机/远程」TAB 概念）。
- 只展示**本机会话**（`metadata.machineId == 本机 machineId`）。
- 标题取真值 `summary.text`，**需联网**：本机 `sessions.json` 缓存的 metadata 的
  `summary` 为 None（实测 0/34），真标题只在 backend 的加密 metadata 里。
- 项目过滤 + 全部/仅本项目开关；活进程绿点 + stop。
- **无远程 resume**（§6 作废）。

### 11.2 数据链路（已全部实测验证）

1. **serverUrl**：经 `crate::platform::login_shell_env()` 读 `HAPPY_SERVER_URL`，
   缺省回退 `https://api.cluster-fluster.com`（与 happy CLI `process.env.HAPPY_SERVER_URL
   || 默认` 一致）。**不写死、不读进程 env（桌面应用进程无此 env）**。
2. **token**：读 `~/.happy/access.key` 的 `token`。缺失 → `Err("HAPPY_NOT_LOGGED_IN")`。
3. **本机 machineId**：读 `~/.happy/settings.json` 的 `machineId`。
4. **本机解密 key 表**：读 `~/.happy/sessions.json`，建 `{ sessionId -> encryptionKey(明文b64) }`。
5. **拉取**：`GET {serverUrl}/v1/sessions`，头 `Authorization: Bearer <token>` +
   `X-Happy-Client: cli-coding-session/<ver>`，超时 10s。HTTP 401 → `Err("HAPPY_AUTH_EXPIRED")`。
6. **筛选 + 解密**：仅处理 `id ∈ 本机 sessions.json` 的会话（有明文 key 才解得了）：
   - aes-256-gcm 解 `metadata`：`bundle[0]==0`，`nonce=bundle[1..13]`，
     `ct||tag=bundle[13..]`，key=该会话明文 `encryptionKey`（32B）。
   - 取 `summary.text` 为标题，`path`/`machineId`/`host`/`flavor`/`lifecycleState` 为其余字段。
   - 再用 `machineId == 本机 machineId` 二次确认本机（防御）。
   - 单条解密失败 → 跳过 + debug 日志。
7. **活进程**：daemon `/list` 拿活进程 id 集合 → 标 `active`；daemon 不可用则全 false。

### 11.3 后端命令（`src-tauri/src/happy.rs`）

```rust
#[derive(Debug, Serialize, PartialEq)]
pub struct HappySession {
    pub id: String,
    pub title: Option<String>,     // summary.text；拿不到为 None
    pub project_path: String,      // metadata.path
    pub machine_id: String,
    pub host: String,
    pub active: bool,              // 在 daemon /list 活进程集合内
    pub flavor: Option<String>,
    pub lifecycle_state: String,
}

#[tauri::command]
pub async fn happy_list_local_sessions() -> Result<Vec<HappySession>, String>
```

- 阻塞操作（读文件、HTTP、解密）全包 `spawn_blocking`。
- 命令增删：**新增** `happy_list_local_sessions`；**删除** `happy_list_remote_sessions`
  （daemon `/list` 逻辑抽内部函数 `fetch_daemon_children` 复用）；**保留**
  `happy_stop_remote_session` / `happy_daemon_*`。
- `is_local_machine` 字段移除（面板只剩本机，无需该位）。

### 11.4 前端（`src/components/HappyRemotePanel.tsx`）

- **无 TAB**。顶部：标题 + [仅本项目 ⇄ 全部] 开关 + 🔄 刷新。
- 列表：memo 化 `HappySessionRow`。每行：
  - 主标题 = `title ?? "项目名 · 短id"`。
  - 副标题 = `项目名（全部模式）· flavor · 状态`。
  - `active` → 绿点 + stop 按钮。
- 错误态：`HAPPY_NOT_LOGGED_IN` / `HAPPY_AUTH_EXPIRED` → 对应提示；网络错误 → 文案+重试；
  空态友好提示。
- 行内 style 迁入 `src/styles/panels.ts`；i18n 中英新增 key（开关、刷新、登录/过期提示）。
- **不再有** resume/远程相关 UI 与回调（原 Task 4 作废）。

### 11.5 测试

- Rust 单测（`+stable`）：aes-256-gcm dataKey round-trip；access.key token 解析
  （正常/缺失/无 token）；machineId 判定；单条解密失败跳过。
- 前端测（重写 `happy-remote-panel.test.tsx`）：列表渲染真标题；标题回退；项目过滤
  + 全部开关；stop 调用 `happy_stop_remote_session`；401 → 登录提示。
- 自测：`pnpm build` + `pnpm test` + `cargo +stable test`。

### 11.6 计划 Task 调整

- Task 1：✅ 完成（本节即结论）。
- Task 2：实现 `happy_list_local_sessions`（标题 `summary.text`、serverUrl 经
  `login_shell_env`、仅本机会话），非原「全量+远程」。
- Task 3：单面板（无 TAB），其余（过滤/开关/memo 行/i18n/样式）保留。
- **Task 4 作废**（无远程 resume）。
- Task 5：测试相应调整。
