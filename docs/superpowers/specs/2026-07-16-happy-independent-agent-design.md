# happy 提升为独立平级 agent — 设计文档

- 日期：2026-07-16
- 状态：待实现
- 关联记忆：`nezha-happy-agent-type-design`、`nezha-happy-mobile-sync-disabled`、`nezha-happy-session-id-passthrough`

## 1. 背景与动机

happy 在类型层面早已是与 claude / codex 平级的第三种 agent（`agent: "claude" | "codex" | "happy"`，权限三态独立映射，本地直 spawn happy PTY + daemon 只读远程列表的双通路架构均已落地）。

但在**生命周期与 session 层面，happy 被刻意「往下压」成 claude**：

- `resolveResumeTarget`（`src/utils.ts`）：happy 任务 resume 时把 agent 强制改回 `"claude"`，用 `claudeSessionId` 走 `claude --resume`，**完全绕过 `happy resume <cuid>`**。
- `downgradeHappyOnTerminal`（`src/utils.ts`）：任务进终态（done/failed/cancelled）时把 `task.agent` 从 `"happy"` **永久改写成 `"claude"`**，happy 身份丢失。
- `happySessionId` 仅作「历史痕迹」，resume 不依赖它。

当初做这个降级的原因（见 `docs/superpowers/plans/2026-06-16-happy-resume-downgrade-to-claude.md`）：早期 happy 版本（1.1.10-beta 时期）`happy resume <cuid>` 不可控——`~/.happy/sessions.json` 的 `lifecycleState` 全部卡在 running，resume 行为不可预期。

## 2. 前置验证：happy resume 已可用（2026-07-16 实测）

将本地 happy 从 `1.1.8` 升级到 npm latest 稳定版 `1.2.0`（包名 `happy`，slopus/happy）后做黑盒验证：

1. headless（`happy -p --yolo`）起会话，让它记住魔术数字 `8472`，拿到 happy cuid `cmrmdfwha...` + 底层 claude session `fd2f992f...`
2. `happy resume <cuid>` 交互式打开 → **复用同一个 claude jsonl（`fd2f992f`），历史消息完整回放，没有新建会话文件**
3. 通过目录信任确认后追问「刚才的魔术数字」→ assistant 回 `8472`，**上下文记忆完整保留**

结论：当初「resume 不可控」的根因在 1.2.0 已不复现，`happy resume` 真正续接底层 claude 会话。降级策略的前提消失，可以让 happy 真正独立 resume。

对设计有影响的事实：
- `happy resume` 只接受 session id，**不接受 `-p` 或任何额外参数**（会报 `Unexpected arguments`），固定进交互式 TUI。nezha 本来就是 spawn PTY 交互，吻合。
- happy cuid 与 claude uuid 是两套 id：日志 `Session created:` 行给 cuid，`SessionStart hook` 行给 claude uuid + transcript_path。

## 3. 核心思路

**后端早已具备 happy 独立能力**——`build_happy_cmd`（`pty.rs`，权限三态映射 ask/auto_edit/full_access → default/acceptEdits/`--yolo`）、`resume_task` 的 happy 分支（`pty.rs`，`happy resume <session_id>`）、`spawn_happy_session_watcher`（`session.rs`，双 id 发现）全都在。**病根在前端两个函数把 happy 强行改道 claude，让后端的 happy resume 分支永远走不到。**

因此本次改造约 90% 在前端，后端基本不动。

**关键设计原则：resume 身份与回放数据源解耦**
- **resume 身份**：走 `happySessionId`（happy cuid）+ 后端 happy 分支 → `happy resume <cuid>`
- **回放 / 导出数据源**：继续用 `claudeSessionPath`（happy 底层跑的就是 claude，transcript 是 claude jsonl）

这正是诉求里的「独立 session 映射」：Task 直接以 `happySessionId` 作 resume 主键，不再绕道 `claudeSessionId`。

### 数据流（改造后）

```
启动 happy 任务 → 后端 spawn happy PTY
   ├→ task-happy-session 事件 → happySessionId (happy cuid)   ← resume 用这个
   └→ task-session 事件 → claudeSessionId/Path (claude jsonl) ← 回放/导出用这个
任务终态 → agent 保持 "happy"（不再降级）
resume → resolveResumeTarget 返回 {agent:"happy", sessionId:happySessionId}
       → 后端 happy 分支 → happy resume <cuid>
回放/导出 → 仍用 claudeSessionPath
```

## 4. 改动清单

### 前端

| # | 文件 | 位置 | 改动 |
|---|------|------|------|
| ① | `src/utils.ts` | `resolveResumeTarget` | happy 分支改为 `return { agent: "happy", sessionId: task.happySessionId }` |
| ② | `src/utils.ts` | `downgradeHappyOnTerminal` | **删除函数**，连同 `src/App.tsx` 中调用（约 1336-1337）一起删 |
| ③ | `src/components/RunningView.tsx` | 头部显示（约 536） | 三分：`task.agent === "codex" ? "⬡ Codex" : task.agent === "happy" ? "❤ Happy" : "✦ Claude Code"` |
| ④ | `src/components/RunningView.tsx` | usage insights（约 539） | happy 底层是 claude，usage 快照复用 claude 分支：条件改为 `(task.agent === "claude" || task.agent === "happy")` |

**无需改（happy 落「非 codex 即 claude」分支正好正确）：**
- `RunningView.tsx` 的 `isCodex` / export sessionId（约 211/218）：happy 落 claude 分支，导出用 claude transcript，正确。
- `App.tsx` 的 `updateTaskSession`（约 1357）：已含 `task.agent === "claude" || task.agent === "happy"`，claude transcript 正确写入 claudeSession\*。
- `TodoTaskView.tsx`（约 135）：已是 codex/happy/claude 三分，正确。

### 后端

基本不动。确认 `resume_task`（`pty.rs`，约 1116）happy 分支已正确用 `session_id`（前端传入的 happySessionId）跑 `happy resume`。前端 ② 改完后这条路径才真正被激活。

## 5. 边界处理

**边界 1：happySessionId 未发现时 resume 置灰**
happySessionId 靠 `task-happy-session` 事件异步写入（日志 watcher，最长等 120s）。任务过快结束、cuid 没抓到时，`resolveResumeTarget` 返回 `sessionId: undefined` → RunningView 的 `disabled={!resumeSessionId}` 天然置灰。行为与现状一致，不算退化。

**边界 2：存量数据不迁移**
已存在、之前被降级成 `agent="claude"` 的 happy 任务，其 `~/.nezha/projects/*/tasks.json` 已写死，信息已丢失，**无法自动认回 happy**。策略：**不迁移**。存量任务 claudeSessionId 齐全，继续以 claude 身份正常 resume。只有新任务走新逻辑。不动用户历史数据、不冒损坏风险。

**边界 3：happy 目录信任确认**
`happy resume` 首次进新目录（如 worktree）会弹「trust this folder」。这不是本次改造引入的（现有 happy 启动同样如此），保持现状，不在本 spec 处理。

**边界 4：detached 重连**
`handleReconnectTask`（`src/App.tsx`，约 1011）也走 `resolveResumeTarget`，改动自动生效——happy detached 后 reconnect 会走 happy resume。测试需覆盖。

## 6. 测试

### 单测（`src/utils.test.ts`）
- 改写 `resolveResumeTarget` 的 happy 用例：happy + 有 happySessionId → `{ agent: "happy", sessionId: <cuid> }`
- 新增：happy + 无 happySessionId → `{ agent: "happy", sessionId: undefined }`（UI 置灰）
- codex / claude 用例保持
- **删除** `downgradeHappyOnTerminal` 全部用例

### 手动端到端
1. 起 happy 任务 → 完成 → resume → 确认走 `happy resume`（查 happy 日志出现新 pid、且续接同一 claude session）→ 全程 agent 保持 happy
2. happy detached → reconnect → 确认走 happy resume
3. 回归：claude / codex 任务 resume 正常
4. happy 任务完成后头部显示「❤ Happy」而非「⬡ Codex」

## 7. 影响面与风险

- 触及：resume 生命周期、任务 schema 语义（happySessionId 转为 resume 主键）、UI 显示分支。
- 后端不改逻辑，只激活既有分支，风险低。
- 存量数据不迁移，无损坏风险。
- happy 依赖 1.2.0+：低版本 `happy resume` 不可靠。可在文档 / 设置面板注明最低版本（本 spec 不强制实现版本校验，列为可选后续项）。

## 8. 非目标（YAGNI）

- 不做存量降级任务的回迁。
- 不做 happy 版本强校验（可选后续项）。
- 不动 claude / codex 头部图标（happy 用协调的 unicode 符号即可）。
- 不改 happy 远程会话面板（`HappyRemotePanel`）与 daemon 逻辑。
