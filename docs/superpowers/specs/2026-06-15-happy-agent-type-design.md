# Happy 作为同级 Agent 类型 — 设计文档

- **日期**：2026-06-15
- **状态**：设计待评审
- **作者**：chb（与 AI 协作）
- **关联记忆**：`nezha-happy-mobile-sync-disabled`、`nezha-happy-session-id-passthrough`、`nezha-cargo-stable-toolchain`

---

## 1. 背景与目标

### 1.1 历史

nezha 曾把 happy 作为 claude code 的"同步到移动端"开关（claude/codex 混用 + 复选框）。该方案失败并撤回，根因实测明确：

- happy 是 claude/codex 的 **TUI 同步包装层**，会拦截 nezha 向 PTY 注入的 `/status` 命令，导致 nezha 抓不到 claude 真实 session id → 任务完成后会话点不开。
- happy **忽略透传的 `--session-id`**，自行分配 claude session，nezha 无法靠预生成 session-id 做 resume。

### 1.2 新目标

把 happy 提升为与 **Claude Code / Codex 同级的第三种 agent 类型**，达成：

1. **本地任务**：在 nezha 任务里直接跑 happy，保留实时终端体验（同 claude/codex），且 happy 进程自连 backend → web/app 可见。
2. **远程可见**：把 daemon/mobile 远程发起的 happy 会话以**只读列表**形式在 nezha 内管理（可 stop）。

### 1.3 非目标（YAGNI 明确砍掉）

- ❌ 不在 Rust 侧复刻 happy backend 的端到端加密协议 / Socket.IO 客户端。
- ❌ 初版不支持 happy 的 codex/gemini 后端（仅 claude 后端）。
- ❌ 远程列表不显示富信息（标题/cwd/lastActivity）——受 daemon `/list` 字段限制。
- ❌ 不做 local↔remote 实时切换 UI（启动模式由启动时 `--happy-starting-mode` 决定）。

---

## 2. 关键决策记录

| 决策点 | 选定方案 | 理由 |
|---|---|---|
| 接管路径 | **混合**：本地 PTY 直 spawn happy + daemon 代理只读远程列表 | 本地体验不倒退；远程会话可见但不深陷加密复刻 |
| 远程可见方式 | **daemon HTTP 代理**（list/stop/spawn 现成本地接口） | 把连 backend+加密+Socket.IO 全甩给 happy 官方代码维护 |
| 会话 resume | **用 happy 自己的 session id**（`happy resume <id>`） | 实测 `--session-id` 被忽略；不再抓 claude 真实 session |
| 初期后端 | **仅 claude 后端**（`happy` 不加子命令 = claude） | 跑通最常用场景，权限映射最简单 |
| daemon 生命周期 | **按需拉起 + 不接管停** | daemon 需常驻服务 mobile，nezha 只读其状态 |

### 2.1 前置条件

> 旧 happy 残留代码（`use_happy` / `resolve_happy_launch` / `status_session_watcher` 的 happy 分支 / `HAPPY_SYNC_ENABLED` / `check_happy_available` / `useHappy` 字段等）由**独立分支清理完毕**。本设计在干净的"三类型前"基线上重建，不复用旧 happy 代码。

---

## 3. 整体架构：双通路

happy 与 claude/codex 的本质区别是它有**两条互不相交的会话池**，nezha 用两条通路分别管理：

```
nezha
├── 通路①「本地任务」(复用现有 PTY 通路)
│     Task.agent = "happy"  →  spawn `happy [--yolo|--permission-mode ...]`
│     ├─ 实时终端输出 (Channel + RAF，同 claude/codex)
│     ├─ happy 进程自连 backend → web/app 可见
│     ├─ 会话发现：解析 ~/.happy/logs/*-pid-*.log 的 hookServer 行
│     └─ resume：happy resume <happySessionId>
│
└── 通路②「远程会话只读列表」(新增 daemon 代理)
      nezha → 本机 happy daemon HTTP (127.0.0.1:<httpPort>)
      ├─ POST /list          列出 daemon/mobile 远程发起的会话
      ├─ POST /stop-session  停止远程会话
      └─ 只读视图，不嵌实时流（detached 进程拿不到 stdout）
```

**重要事实**：daemon `/list` 只返回 **daemon 自己 spawn 的子进程**（`getChildren()` 来自 `pidToTrackedSession`），且只含 `startedBy`/`happySessionId`/`pid` 三字段。nezha 本地 spawn 的 happy 进程不在此列；本地任务与远程列表是两个独立池子，UI 上分离展示。

---

## 4. 数据模型变更

> 修改 Task 结构必须**同步** `types.ts`（TS）与 `storage.rs`（Rust），否则新字段序列化时被静默丢弃。

```typescript
// types.ts
agent: "claude" | "codex" | "happy";   // 扩展联合类型

interface Task {
  // ...现有字段...
  happySessionId?: string;                  // happy 自分配的 session id，用于 resume
  happyStartingMode?: "local" | "remote";   // 启动模式（默认 local）
  // 注意：不预生成 --session-id（实测被忽略），无 happy 预生成字段
}
```

```rust
// storage.rs — Task 结构体同步新增
#[serde(rename = "happySessionId", default, skip_serializing_if = "Option::is_none")]
pub happy_session_id: Option<String>,
#[serde(rename = "happyStartingMode", default, skip_serializing_if = "Option::is_none")]
pub happy_starting_mode: Option<String>,
```

**权限模式 → happy 启动标志映射**（happy 透传所有 claude flag，复用现有三态）：

| nezha permissionMode | happy 启动标志 |
|---|---|
| `ask` | `happy --permission-mode default` |
| `auto_edit` | `happy --permission-mode acceptEdits` |
| `full_access` | `happy --yolo`（= `--dangerously-skip-permissions`）|

---

## 5. 通路① 本地任务（happy PTY）

happy 在 PTY 层本质是"带前缀的 claude 启动器"，本地任务通路几乎完全复用 claude 路径，仅三处分叉。

### 5.1 启动命令构建（`pty.rs`）

- 新增 `build_happy_cmd(agent_bin, permission_mode)`，agent_bin = `detect_path("happy")`。
- agent 分发从 `is_codex: bool` 升级为三态枚举 `AgentKind { Claude, Codex, Happy }`，避免再加 `is_happy` 第二个布尔造成状态组合膨胀。

### 5.2 会话发现：日志解析（不走 /status）

这是与上次失败的根本分野。happy 把 claude 真实 session 写在：

```
~/.happy/logs/<date>-pid-<pid>.log
行格式：
[hookServer] Received session hook: {"session_id":"...","transcript_path":"...","cwd":"...","hook_event_name":"SessionStart"}
```

新增 `spawn_happy_session_watcher`：

1. 拿到任务进程 pid 后，tail 对应 pid 的 happy log。
2. 正则提取 `session_id` → 存入 `Task.happySessionId`（用于 resume）。
3. 同时提取 `transcript_path` → 可选存入 `claudeSessionPath`，复用现有会话查看器回放（附带能力，低成本）。
4. **兜底**：日志解析不到时，任务仍正常标 done（不像上次卡死点不开）；`happySessionId` 留空。

### 5.3 resume（`resume_task`）

happy 任务 resume = `happy resume <happySessionId>`（happy 自己的 id，非 claude uuid）。新增 happy 分支，不复用 claude 的 `--resume`。`happySessionId` 为空时禁用 resume 并提示。

### 5.4 唯一未验证假设（强制 spike）

> nezha spawn 的是 happy 进程的 pid，happy 内部再 spawn claude。需实测 `~/.happy/logs/*-pid-<pid>.log` 文件名用的是哪个 pid。
>
> - 若一致：按 pid 直查 log。
> - 若不一致：退化为按 `cwd` + 时间窗口在 logs 目录找最新匹配 hook 行。

---

## 6. 通路② daemon 代理 + 远程只读列表

### 6.1 daemon 生命周期

- nezha 不主动管 daemon 生死。需要时读 `~/.happy/daemon.state.json` 拿 `pid` + `httpPort`。
- state 缺失或 pid 已死 → 调 `happy daemon start` 拉起，轮询直到 state 就绪。
- nezha 退出时**不** stop daemon。

daemon.state.json 实测结构（字段已确认）：

```json
{ "pid": 13433, "httpPort": 52167, "startTime": "...", "startedWithCliVersion": "1.1.8", "lastHeartbeat": "...", "daemonLogPath": "..." }
```

### 6.2 新增 Rust 模块 `happy.rs`

与 git.rs/analytics.rs 同级，全部命令用 `tokio::task::spawn_blocking` 包裹（HTTP + 文件 IO，遵守不阻塞主线程铁律）。

| Tauri 命令 | 实现 | 说明 |
|---|---|---|
| `happy_daemon_status` | 读 daemon.state.json + `kill(pid,0)` 探活 | 返回 running/port |
| `happy_daemon_ensure` | 缺失/死则 `happy daemon start`，轮询直到 ready | 按需拉起 |
| `happy_list_remote_sessions` | POST `http://127.0.0.1:<port>/list` | 返回 children 数组 |
| `happy_stop_remote_session` | POST `/stop-session {sessionId}` | 停远程会话 |

需在 `lib.rs` 的 `invoke_handler!` 注册全部 4 命令。HTTP client 选型：确认 reqwest 是否已在依赖；若无，评估引入或用现有 client（避免新增重依赖）。

### 6.3 远程列表的字段贫瘠现实

daemon `/list` 仅返回 `{children:[{startedBy, happySessionId, pid}]}`，**无标题/目录/状态**。故远程列表初版只显示：

- `happySessionId` + `startedBy`（daemon/terminal）+ `pid`
- 一个 stop 按钮
- 若是 tmux 起的：显示 `tmux attach -t <name>` 复制提示

富信息只能从 backend 拉取，已被否决（避免加密复刻深坑）。

### 6.4 前端 HappyRemotePanel

- 新增右侧面板，挂在 `RightToolbar`，与 FileExplorer/GitChanges 同级（同时仅一个激活）。
- 数据流：

```
HappyRemotePanel 打开
  → invoke("happy_daemon_status")
  → 若未运行: invoke("happy_daemon_ensure")
  → 周期(5-10s 或手动刷新) invoke("happy_list_remote_sessions")
  → 渲染只读列表
  → stop 按钮 → invoke("happy_stop_remote_session", {sessionId})
```

- 本地 happy 任务仍走现有 TaskList/RunningView/TerminalView，与远程列表分离，两个池子不混淆。

---

## 7. 错误处理

| 场景 | 处理 |
|---|---|
| happy 未安装（`detect_path("happy")` 空）| 创建 happy 任务前置校验，UI 灰掉 happy 选项 + 提示安装；不静默 fallback 到 claude |
| happy log 解析不到 session_id | 任务仍正常标 done；`happySessionId` 留空 → resume 禁用并提示"无法恢复" |
| daemon 未运行且 ensure 拉起超时 | `happy_daemon_ensure` 返回明确错误；面板显示"daemon 不可用"空态 + 重试 |
| daemon `/list` HTTP 失败/超时 | 复用官方 10s timeout；前端降级空列表 + 错误提示，不崩面板 |
| pid 探活发现 state 陈旧 | 只读不写 happy state；触发一次 ensure |
| resume 时 happySessionId 失效 | `happy resume` 报错透传终端，任务标 failed + failureReason |

---

## 8. 测试策略

**Rust 单测：**
- `build_happy_cmd` 三种 permission_mode → 正确 flag（纯函数，必测）。
- happy log 行解析正则：样例 hook 行 → 提取 session_id/transcript_path/cwd（含畸形行、多行、无匹配边界）。
- daemon.state.json 解析 + pid 探活（mock 文件）。

**Rust 集成（可选）：** 依赖真实 happy 的用例标 `#[ignore]`，手动跑。

**前端（vitest）：**
- AgentKind="happy" 时 NewTaskView 渲染（权限选项、happy 不可用禁用）。
- HappyRemotePanel 三态（加载/空/有数据）+ stop 调用。

---

## 9. 实施切片（建议顺序，每片可独立验证）

1. **Spike**：验证 pid↔log 文件名对应关系，写结论。（§5.4，不可跳）
2. **数据模型**：`types.ts` + `storage.rs` 加 `happy` agent 类型 + 新字段（双侧同步）。
3. **通路① 后端**：`AgentKind` 枚举重构 + `build_happy_cmd` + `spawn_happy_session_watcher` + resume 分支。
4. **通路① 前端**：NewTaskView agent 选择加 happy + 权限映射 UI + 安装校验。
5. **通路② 后端**：`happy.rs` 模块 + 4 命令 + lib.rs 注册。
6. **通路② 前端**：HappyRemotePanel + RightToolbar 接入。
7. **测试 + 文档**：补单测、更新 AGENTS.md / CHANGELOG.md。

---

## 10. 风险与缓解

| 风险 | 等级 | 缓解 |
|---|---|---|
| pid↔log 对应关系不成立 | 高 | 切片 1 强制 spike；退化为 cwd+时间窗口匹配 |
| happy 仍在 beta（1.1.10-beta.x），日志格式/CLI 标志变动 | 中 | 解析逻辑集中单一模块；日志格式写测试锁定；标志变更影响面隔离在 build_happy_cmd |
| daemon /list 字段过少导致 UI 价值有限 | 中 | 初版定位"轻量遥控"；明确告知用户富信息需 web/app |
| reqwest 引入增加构建体积 | 低 | 优先复用现有 HTTP client；评估后再决定 |
| 编译工具链 | 低 | cargo 命令须加 `+stable`（见记忆 nezha-cargo-stable-toolchain）|
