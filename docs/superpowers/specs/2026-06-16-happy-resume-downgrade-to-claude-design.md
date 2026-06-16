# happy 任务完成后降级为 claude resume

- **日期**：2026-06-16
- **类型**：Bugfix / 行为修正
- **Tier**：1（< 1 天小修，纯前端 resume 决策收敛）
- **范围**：仅本轮——happy resume 修复。导入已有 claude 会话为独立后续，不在本 spec。

---

## 1. 背景与问题

happy 是 nezha 的第三种 agent，本质是 claude 的包装：本地任务直接 spawn `happy` PTY，happy 内部跑的就是 claude（产出 claude 的 `.jsonl` transcript）。

**现状问题**（用户实测）：

- happy 任务**新建**无误。
- 任务标记 done 后**恢复（resume）有问题**：resume 走的是 `happy resume <happySessionId>`，实际经常变成在 happy 上**新建一个会话**，而非续接原会话。
- done 后**回放/恢复显示不出内容**。

**根因**（已读码确认）：

1. resume 的 sessionId 选择对 happy 一律取 `happySessionId`（happy 自分配的 cuid）：
   - `src/App.tsx` `handleResumeTask`（约 711–716 行）
   - `src/App.tsx` `handleReconnectTask`（约 746–751 行）
   - `src/components/RunningView.tsx` `resumeSessionId`（约 113–118 行）
2. `invokeResumeTask`（`src/App.tsx` 约 691–696 行）把 `agent: task.agent`（=`"happy"`）传给后端 `resume_task`。
3. 后端 `resume_task`（`src-tauri/src/pty.rs` 约 911–916 行）按 `agent` 选命令，happy 分支执行 `happy resume <session_id>`。happy 的 resume 语义不在 nezha 掌控，导致重开新会话。

**关键事实**：`updateTaskSession`（`src/App.tsx` 约 1046 行）已经把 happy 任务跑出的 **claude transcript 存进了 `claudeSessionId` + `claudeSessionPath`**（happy 与 claude 共用同一存储分支）。也就是说，「以 claude 身份恢复」所需的数据在任务运行期间就已落盘，无需任何新增采集。

---

## 2. 方案

**happy 只负责"新建任务"。任务一旦进入 done/failed，就完全按 claude 任务对待**：resume 走 `claude --resume <claudeSessionId>`，回放走 `claudeSessionPath`。

理由：

- happy 跑的就是 claude，claude transcript 已落盘，降级是无损的。
- 不依赖、不修改 happy CLI 的 resume 行为（不可控、风险高）。
- 不改持久化数据（`task.agent` 不变）、不改 schema、无数据迁移——符合 AGENTS.md「不在未考虑迁移方案的情况下修改文件存储 schema」。

**被否决的备选**：

- 修 happy resume 本身——happy resume 语义不在我们掌控，daemon 反编译显示 happy 会话语义复杂，风险高收益低。
- 完成时物理重写 `task.agent = "claude"`——改持久化数据、不可逆（丢失"happy 起的"信息）、违反 schema 迁移约束。

---

## 3. 核心机制

新增一个纯函数统一 resume 目标决策（agent + sessionId 必须一起决定，因为后端按 agent 选命令）：

```ts
// src/utils.ts
export function resolveResumeTarget(task: Task): {
  agent: AgentType;
  sessionId: string | undefined;
} {
  if (task.agent === "codex") return { agent: "codex", sessionId: task.codexSessionId };
  // happy 跑的就是 claude：完成后一律以 claude 身份 resume。
  // claudeSessionId 由 task-session 事件在任务运行时写入（App.tsx updateTaskSession）。
  // 未发现 claude transcript（claudeSessionId 为空）→ sessionId undefined → UI 置灰。
  if (task.agent === "happy") return { agent: "claude", sessionId: task.claudeSessionId };
  return { agent: "claude", sessionId: task.claudeSessionId };
}
```

**会话发现失败的处理**：happy 任务若日志解析未拿到 claude session id（30s 超时），`claudeSessionId` 为空，`resolveResumeTarget` 返回 `sessionId: undefined`。RunningView 既有的 `disabled={!resumeSessionId}` + 透明度 0.45 / `cursor: not-allowed` 逻辑会自动把 resume **按钮置灰**。不回退到 `happy resume`。

happy 与 claude 两支合并后逻辑等价，但保留显式 happy 分支让意图清晰可读。

---

## 4. 改动点

### 前端（4 处调用点收敛到 1 个纯函数）

| # | 文件 | 位置 | 改动 |
|---|------|------|------|
| 1 | `src/utils.ts` | 新增 | `resolveResumeTarget(task)` 纯函数 |
| 2 | `src/App.tsx` | `handleResumeTask`（~711–716） | 用 `resolveResumeTarget` 取 `{agent, sessionId}` |
| 3 | `src/App.tsx` | `invokeResumeTask`（~691–696） | `resume_task` 的 `agent` 参数由 `task.agent` 改为传入的 resolved agent（**关键修复**） |
| 4 | `src/App.tsx` | `handleReconnectTask`（~746–751） | 同样用 `resolveResumeTarget` |
| 5 | `src/components/RunningView.tsx` | `resumeSessionId`（~113–118） | 改为 `resolveResumeTarget(task).sessionId`，置灰逻辑不变 |

> 注：`invokeResumeTask` 当前签名是 `(task, project, sessionId)`，需调整为同时接收 resolved agent（或接收整个 target 对象），确保传给后端的 `agent` 与 `sessionId` 来自同一次决策。

### 后端

**零改动。** `resume_task` 收到 `agent="claude"` 自然走 claude 分支（`claude --resume <claudeSessionId>`）。happy 分支仅在极端遗留数据下可能触发，但已被前端置灰拦截。

### 回放（SessionView）

**零改动。** 已使用 `claudeSessionPath`（happy 存的就是它）。

### 数据层

**零改动。** 不动 `task.agent`、不改持久化 schema、无迁移。`happySessionId` 字段保留作历史记录。

---

## 5. 测试

### 单元测试（`src/utils.test.ts`）

`resolveResumeTarget` 四个分支：

- happy + 有 `claudeSessionId` → `{ agent: "claude", sessionId: <claudeId> }`
- happy + 无 `claudeSessionId` → `{ agent: "claude", sessionId: undefined }`
- codex → `{ agent: "codex", sessionId: <codexId> }`
- claude → `{ agent: "claude", sessionId: <claudeId> }`

### 手动验证

1. 起 happy 任务 → 标记 done → 点 resume → 确认后端起的是 `claude --resume`（非 happy 新会话），且会话回放正常显示历史内容。
2. happy 任务会话发现失败（无 claudeSessionId）→ 确认 resume 按钮置灰、不可点。
3. 回归：claude / codex 任务 resume 行为不变。

---

## 6. 影响面与约束

- 纯前端 resume 决策收敛，不触及后端、数据 schema、happy CLI 行为。
- 无数据迁移风险。
- happy 仍可正常新建任务；仅"完成后的恢复路径"从 happy resume 切换为 claude resume。
- 不在本轮范围：从 happy 导入「本 app 没有、但 happy 里已存在的 claude 会话 ID」——作为独立 spec 后续设计。
