# happy 任务完成后降级为 claude resume — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** happy 任务完成后的 resume/reconnect 一律以 claude 身份续接（`claude --resume <claudeSessionId>`），不再走不可控的 `happy resume`。

**Architecture:** 新增纯函数 `resolveResumeTarget(task)` 同时决定 resume 的 agent 与 sessionId，前端 3 处 resume 决策点 + `invokeResumeTask` 收敛到它。后端、数据 schema、回放逻辑零改动。happy 任务未发现 claude session 时返回 undefined → UI 既有置灰逻辑自动生效。

**Tech Stack:** React 19 + TypeScript（前端）· Vitest（测试）· Tauri 2（后端，本计划不改）

**Spec:** `docs/superpowers/specs/2026-06-16-happy-resume-downgrade-to-claude-design.md`

**检索约定：** 代码检索优先用 acemcp `search_context` MCP 工具；定义/引用导航用 LSP（goToDefinition / findReferences）；纯文本兜底用 ripgrep。

---

## File Structure

| 文件 | 责任 | 操作 |
|------|------|------|
| `src/utils.ts` | 新增 `resolveResumeTarget` 纯函数（UI 无关、可单测） | Modify（追加） |
| `src/utils.test.ts` | `resolveResumeTarget` 单元测试 | Create |
| `src/App.tsx` | `handleResumeTask` / `handleReconnectTask` / `invokeResumeTask` 改用决策函数 | Modify |
| `src/components/RunningView.tsx` | `resumeSessionId` 改用决策函数 | Modify |

---

## Task 1: `resolveResumeTarget` 纯函数 + 单元测试

**Files:**
- Modify: `src/utils.ts`（文件末尾追加；当前 173 行，无 import 语句）
- Test: `src/utils.test.ts`（新建）

> 背景：`src/types.ts:11` 定义 `export type AgentType = "claude" | "codex" | "happy"`；`src/types.ts:58` 定义 `export interface Task`，含 `agent`、`claudeSessionId?`、`codexSessionId?`、`happySessionId?` 字段。`utils.ts` 目前没有任何 import，需新增类型导入。

- [ ] **Step 1: 写失败测试**

新建 `src/utils.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { resolveResumeTarget } from "./utils";
import type { Task } from "./types";

function makeTask(partial: Partial<Task>): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "hi",
    agent: "claude",
    permissionMode: "ask",
    status: "done",
    createdAt: 0,
    ...partial,
  } as Task;
}

describe("resolveResumeTarget", () => {
  it("happy 任务有 claudeSessionId → 以 claude 身份 resume", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "claude-uuid", happySessionId: "cuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: "claude-uuid" });
  });

  it("happy 任务无 claudeSessionId → sessionId undefined（UI 置灰）", () => {
    const task = makeTask({ agent: "happy", happySessionId: "cuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: undefined });
  });

  it("codex 任务 → 用 codexSessionId", () => {
    const task = makeTask({ agent: "codex", codexSessionId: "codex-id" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "codex", sessionId: "codex-id" });
  });

  it("claude 任务 → 用 claudeSessionId", () => {
    const task = makeTask({ agent: "claude", claudeSessionId: "claude-id" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: "claude-id" });
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm test -- src/utils.test.ts`
Expected: FAIL —— `resolveResumeTarget` is not exported / not a function。

- [ ] **Step 3: 写最小实现**

在 `src/utils.ts` **文件顶部**新增类型导入（文件当前无任何 import，加在第 1 行之前）：

```ts
import type { AgentType, Task } from "./types";
```

在 `src/utils.ts` **文件末尾**追加：

```ts
/**
 * 决定任务 resume 时使用的 agent 与 sessionId（二者必须一起决定：
 * 后端 resume_task 按 agent 选择启动命令）。
 *
 * happy 跑的就是 claude，claude transcript 在任务运行时已存入 claudeSessionId
 * （App.tsx updateTaskSession）。故 happy 任务完成后一律以 claude 身份 resume：
 * `claude --resume <claudeSessionId>`，不再走不可控的 `happy resume <cuid>`。
 * 未发现 claude transcript 时 sessionId 为 undefined → UI 置灰、不可 resume。
 */
export function resolveResumeTarget(task: Task): {
  agent: AgentType;
  sessionId: string | undefined;
} {
  if (task.agent === "codex") return { agent: "codex", sessionId: task.codexSessionId };
  if (task.agent === "happy") return { agent: "claude", sessionId: task.claudeSessionId };
  return { agent: "claude", sessionId: task.claudeSessionId };
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm test -- src/utils.test.ts`
Expected: PASS（4 个用例全过）。

- [ ] **Step 5: 提交**

```bash
git add src/utils.ts src/utils.test.ts
git commit -m "feat(resume): 新增 resolveResumeTarget 决策函数 + 单测"
```

---

## Task 2: `invokeResumeTask` 接收 resolved agent

**Files:**
- Modify: `src/App.tsx`（`invokeResumeTask` ~690–706 行）

> 关键修复：当前 `invokeResumeTask` 把 `agent: task.agent` 传给后端（happy 任务即 `"happy"`，导致 `happy resume`）。改为接收调用方传入的 resolved agent。

- [ ] **Step 1: 改签名与 agent 传参**

把 `src/App.tsx` 中的：

```tsx
  function invokeResumeTask(task: Task, project: Project, sessionId: string) {
    invoke("resume_task", {
      taskId: task.id,
      projectPath: task.worktreePath ?? project.path,
      agent: task.agent,
      sessionId,
```

改为：

```tsx
  function invokeResumeTask(task: Task, project: Project, agent: AgentType, sessionId: string) {
    invoke("resume_task", {
      taskId: task.id,
      projectPath: task.worktreePath ?? project.path,
      agent,
      sessionId,
```

其余函数体（prompt / permissionMode / cols / rows / onOutput / catch）保持不变。

- [ ] **Step 2: 确认 `AgentType` 已在 App.tsx 导入**

Run: `rg -n "AgentType" src/App.tsx | head`
Expected: 已存在 `AgentType` 导入（types 中导出）。若无，在 App.tsx 顶部的 types 导入里补上 `AgentType`。

> 注：此步暂不编译通过——调用方（Task 3）尚未更新为 4 参数。这是预期的，Task 3 完成后统一验证。

## Task 3: `handleResumeTask` 改用 `resolveResumeTarget`

**Files:**
- Modify: `src/App.tsx`（`handleResumeTask` ~708–741 行）

- [ ] **Step 1: 改 sessionId/agent 决策与调用**

把 `src/App.tsx` 中的：

```tsx
  function handleResumeTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    // happy resume 用 happy 自己的 cuid（happySessionId），claude/codex 用各自的 session id。
    const sessionId =
      task?.agent === "codex"
        ? task.codexSessionId
        : task?.agent === "happy"
          ? task.happySessionId
          : task?.claudeSessionId;
    if (!task) return;
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }
```

改为：

```tsx
  function handleResumeTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    // happy 完成后以 claude 身份 resume；agent 与 sessionId 由 resolveResumeTarget 统一决定。
    const { agent, sessionId } = resolveResumeTarget(task);
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }
```

- [ ] **Step 2: 改 pendingResumeStarts 回调传参**

把同函数末尾的：

```tsx
    pendingResumeStartsRef.current[taskId] = () => {
      invokeResumeTask(task, project, sessionId);
    };
```

改为：

```tsx
    pendingResumeStartsRef.current[taskId] = () => {
      invokeResumeTask(task, project, agent, sessionId);
    };
```

- [ ] **Step 3: 确认 `resolveResumeTarget` 已导入 App.tsx**

Run: `rg -n "resolveResumeTarget|from \"./utils\"|from './utils'" src/App.tsx`
Expected: 若 utils 导入已存在，把 `resolveResumeTarget` 加入其中；否则新增 `import { resolveResumeTarget } from "./utils";`。

## Task 4: `handleReconnectTask` 改用 `resolveResumeTarget`

**Files:**
- Modify: `src/App.tsx`（`handleReconnectTask` ~743–764 行）

- [ ] **Step 1: 改 sessionId 决策**

把 `src/App.tsx` 中的：

```tsx
  async function handleReconnectTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const sessionId =
      task.agent === "codex"
        ? task.codexSessionId
        : task.agent === "happy"
          ? task.happySessionId
          : task.claudeSessionId;
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }
```

改为：

```tsx
  async function handleReconnectTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const { sessionId } = resolveResumeTarget(task);
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }
```

> `handleReconnectTask` 末尾调用 `handleResumeTask(taskId)`（已在 Task 3 改好），无需再传 agent，此处只需 sessionId 做可用性判断。函数其余部分（`reset_task_process` 调用等）保持不变。

- [ ] **Step 2: 运行类型检查**

Run: `pnpm build`
Expected: tsc 类型检查通过（`invokeResumeTask` 4 参数调用已对齐）。若报 `agent` 未使用等错误，回查 Task 3 Step 2 是否传了 agent。

- [ ] **Step 3: 提交**

```bash
git add src/App.tsx
git commit -m "fix(resume): App.tsx resume/reconnect 经 resolveResumeTarget 降级 happy 为 claude"
```

## Task 5: `RunningView` 的 `resumeSessionId` 改用 `resolveResumeTarget`

**Files:**
- Modify: `src/components/RunningView.tsx`（`resumeSessionId` ~113–118 行）

> 置灰逻辑已存在：`disabled={!resumeSessionId}`（~572 行）+ 透明度 0.45 / `cursor: not-allowed`（~569–570 行）。本任务只换 `resumeSessionId` 来源，置灰行为自动对 happy 无 claudeSessionId 的情况生效。

- [ ] **Step 1: 改 resumeSessionId 来源**

把 `src/components/RunningView.tsx` 中的：

```tsx
  const resumeSessionId =
    task.agent === "codex"
      ? task.codexSessionId
      : task.agent === "happy"
        ? task.happySessionId
        : task.claudeSessionId;
```

改为：

```tsx
  const resumeSessionId = resolveResumeTarget(task).sessionId;
```

- [ ] **Step 2: 导入 `resolveResumeTarget`**

确认 `RunningView.tsx` 顶部从 `utils` 导入。

Run: `rg -n "from \"../utils\"|from '../utils'|resolveResumeTarget" src/components/RunningView.tsx`
Expected: 若已有 `../utils` 导入，把 `resolveResumeTarget` 加入；否则新增 `import { resolveResumeTarget } from "../utils";`（路径相对 `src/components/` 为 `../utils`）。

- [ ] **Step 3: 运行类型检查 + 全量测试**

Run: `pnpm build && pnpm test`
Expected: tsc 通过；Vitest 全绿（含 Task 1 的 4 用例）。

- [ ] **Step 4: 提交**

```bash
git add src/components/RunningView.tsx
git commit -m "fix(resume): RunningView resumeSessionId 经 resolveResumeTarget 决策"
```

## Task 6: 手动验证 + CHANGELOG

**Files:**
- Modify: `CHANGELOG.md`（如存在；记录行为变更）

- [ ] **Step 1: 启动应用手动验证**

Run: `pnpm tauri dev`

验证清单：
1. 新建 happy 任务 → 运行至 done。点 resume → 后端启动的是 `claude --resume <uuid>`（非 happy 新会话）；会话回放正常显示历史。
   - 佐证：观察终端首行命令 / `~/.claude/projects/.../*.jsonl` 是否续接同一文件。
2. happy 任务会话发现失败场景（无 `claudeSessionId`，如 30s 超时未解析到日志）→ resume 按钮置灰、不可点。
3. 回归：claude 任务 resume 正常；codex 任务 resume 正常。

- [ ] **Step 2: 更新 CHANGELOG**

若 `CHANGELOG.md` 存在，在最新版本区块追加（中文）：

```markdown
### Fixed
- happy 任务完成后的恢复（resume/reconnect）改为以 claude 身份续接（`claude --resume`），修复此前 `happy resume` 重开新会话、完成后回放显示不出内容的问题。happy 未发现 claude 会话时恢复按钮置灰。
```

- [ ] **Step 3: 提交**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): happy 完成后降级 claude resume"
```

---

## 验证总览

- 单测：`pnpm test`（`resolveResumeTarget` 4 分支）
- 类型：`pnpm build`
- 手动：happy done→resume 走 claude；happy 无 claude session→置灰；claude/codex 回归
- 后端：零改动，无需重启 `tauri dev` 之外的验证

## 不在本计划范围

- 从 happy 导入「本 app 没有、happy 里已存在的 claude 会话 ID」——独立 spec 后续设计。
- 修改 happy CLI 的 resume 行为 / daemon 创建会话路线——已在 spec 否决。

