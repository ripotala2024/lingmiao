# happy 提升为独立平级 agent 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 happy 任务全程保持独立 agent 身份，resume 走 `happy resume <happySessionId>`，不再降级为 claude。

**Architecture:** 后端 happy resume 分支早已具备（`pty.rs::resume_task`），病根在前端两个函数把 happy 强改为 claude。改动集中前端：`resolveResumeTarget` 改用 happySessionId、删除 `downgradeHappyOnTerminal`、补 RunningView 两处显示分支。回放/导出继续用 claude transcript（happy 底层就是 claude）。

**Tech Stack:** React 19 + TypeScript + Vitest（前端）；后端 Tauri 2 + Rust 不改逻辑。

## Global Constraints

- resume 身份主键：happy 用 `happySessionId`（happy cuid），claude 用 `claudeSessionId`，codex 用 `codexSessionId`。
- 回放/导出数据源：happy 复用 `claudeSessionPath`（底层 claude jsonl）。
- 存量数据不迁移：已被降级成 `agent="claude"` 的历史任务不回迁。
- happy 头部图标符号：`❤ Happy`（claude=`✦ Claude Code`、codex=`⬡ Codex` 不动）。
- 后端不改逻辑，仅前端改动激活既有 happy 分支。
- 命令：`pnpm test` 跑 Vitest，`pnpm build` 做 tsc 类型检查 + 打包，`pnpm lint` 跑 ESLint。

---

### Task 1: resolveResumeTarget 改用 happySessionId

**Files:**
- Modify: `src/utils.ts`（`resolveResumeTarget`，约 186-193）
- Test: `src/utils.test.ts`（`describe("resolveResumeTarget")`，约 18-38）

**Interfaces:**
- Consumes: `Task` 类型的 `agent` / `happySessionId` / `claudeSessionId` / `codexSessionId` 字段（已存在于 `src/types.ts`）。
- Produces: `resolveResumeTarget(task: Task): { agent: AgentType; sessionId: string | undefined }`。happy 分支返回 `{ agent: "happy", sessionId: task.happySessionId }`。App.tsx 的 `handleResumeTask` / `handleReconnectTask` 与 RunningView 依赖此签名（签名不变，仅 happy 分支行为变）。

- [ ] **Step 1: 改写 resolveResumeTarget 的 happy 单测**

把 `src/utils.test.ts` 中 `describe("resolveResumeTarget")` 内的两个 happy 用例（约 19-27）替换为：

```ts
  it("happy 任务有 happySessionId → 以 happy 身份 resume", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "claude-uuid", happySessionId: "cuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "happy", sessionId: "cuid" });
  });

  it("happy 任务无 happySessionId → sessionId undefined（UI 置灰）", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "claude-uuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "happy", sessionId: undefined });
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- src/utils.test.ts -t resolveResumeTarget`
Expected: 两个 happy 用例 FAIL（当前实现返回 `{ agent: "claude", ... }`）。

- [ ] **Step 3: 改实现**

将 `src/utils.ts` 中 `resolveResumeTarget` 的 happy 分支（约 191）：

```ts
  if (task.agent === "happy") return { agent: "claude", sessionId: task.claudeSessionId };
```

改为：

```ts
  if (task.agent === "happy") return { agent: "happy", sessionId: task.happySessionId };
```

同时更新该函数上方注释（约 177-185），说明 happy 走独立 resume：

```ts
/**
 * 决定任务 resume 时使用的 agent 与 sessionId（二者必须一起决定：
 * 后端 resume_task 按 agent 选择启动命令）。
 *
 * happy 是独立 agent：resume 走 `happy resume <happySessionId>`（happy 自己的 cuid）。
 * happySessionId 由 task-happy-session 事件异步写入；未发现时 sessionId 为
 * undefined → UI 置灰、不可 resume。回放/导出仍用 claudeSessionPath（底层 claude jsonl）。
 */
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm test -- src/utils.test.ts -t resolveResumeTarget`
Expected: resolveResumeTarget 全部 4 个用例 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/utils.ts src/utils.test.ts
git commit -m "feat(happy): resume via happySessionId instead of downgrading to claude"
```

---

### Task 2: 删除 downgradeHappyOnTerminal（终态不再降级）

**Files:**
- Modify: `src/utils.ts`（删除 `downgradeHappyOnTerminal`，约 195-220）
- Modify: `src/App.tsx`（删除 import 与调用，约 46、1335-1337）
- Test: `src/utils.test.ts`（删除 `describe("downgradeHappyOnTerminal")` 及 import，约 2、40-80）

**Interfaces:**
- Consumes: 无（本任务只删除代码）。
- Produces: `downgradeHappyOnTerminal` 不再存在。App.tsx 的 status 更新逻辑不再改写 happy 的 agent 字段——happy 任务终态后 `task.agent` 保持 `"happy"`。

- [ ] **Step 1: 删除 utils.test.ts 中的 downgradeHappyOnTerminal 测试块**

删除 `src/utils.test.ts` 整个 `describe("downgradeHappyOnTerminal", ...)` 块（约 40-80），并把顶部 import（约 2）从：

```ts
import { downgradeHappyOnTerminal, resolveResumeTarget } from "./utils";
```

改为：

```ts
import { resolveResumeTarget } from "./utils";
```

- [ ] **Step 2: 删除 App.tsx 中的 downgrade 调用**

在 `src/App.tsx` status 更新处（约 1335-1337），删除这三行：

```ts
        // happy 终态降级为 claude，避免完成后被 UI 二分判断误当 Codex。
        const downgrade = downgradeHappyOnTerminal(updated, status);
        if (downgrade) updated.agent = downgrade.agent;
```

删除后 `updated` 直接进入 `return updated;`。

- [ ] **Step 3: 删除 App.tsx 中的 import**

将 `src/App.tsx` 约 46 行：

```ts
import { downgradeHappyOnTerminal, resolveResumeTarget, shouldApplyGeneratedName } from "./utils";
```

改为：

```ts
import { resolveResumeTarget, shouldApplyGeneratedName } from "./utils";
```

- [ ] **Step 4: 删除 utils.ts 中的函数**

删除 `src/utils.ts` 中整个 `downgradeHappyOnTerminal` 函数（约 195-220），连同其上方 JSDoc 注释块。

- [ ] **Step 5: 运行测试 + 类型检查确认通过**

Run: `pnpm test -- src/utils.test.ts && pnpm build`
Expected: utils.test.ts 全部 PASS（仅剩 resolveResumeTarget 与 shouldApplyGeneratedName 等），tsc 无 `downgradeHappyOnTerminal` 未定义/未使用报错。

- [ ] **Step 6: 提交**

```bash
git add src/utils.ts src/utils.test.ts src/App.tsx
git commit -m "refactor(happy): drop terminal-state downgrade, keep happy identity"
```

---

### Task 3: RunningView 头部补齐 happy 显示分支

**Files:**
- Modify: `src/components/RunningView.tsx`（头部 agent 标签约 536；usage insights 分支约 539）

**Interfaces:**
- Consumes: `task.agent`（`"claude" | "codex" | "happy"`）、`usageSnapshot`（含 `claude` / `codex` 子对象）。
- Produces: 无新导出。仅修复显示：happy 任务显示 `❤ Happy`（而非误落 `⬡ Codex`），usage insights 复用 claude 快照。

> 说明：本任务是纯 UI 显示分支，无独立单测（RunningView 无对应单测覆盖此行）。验证靠 tsc + Task 5 手动端到端。步骤仍拆细并即时 build 验证。

- [ ] **Step 1: 头部 agent 标签改为三分**

将 `src/components/RunningView.tsx` 约 536 行：

```tsx
            {task.agent === "claude" ? "✦ Claude Code" : "⬡ Codex"} ·{" "}
```

改为：

```tsx
            {task.agent === "codex"
              ? "⬡ Codex"
              : task.agent === "happy"
                ? "❤ Happy"
                : "✦ Claude Code"}{" "}
            ·{" "}
```

- [ ] **Step 2: usage insights 分支纳入 happy**

将 `src/components/RunningView.tsx` 约 539 行：

```tsx
          {ENABLE_AGENT_USAGE_INSIGHTS && usageSnapshot && (task.agent === "claude"
```

改为（happy 底层是 claude，usage 快照走 claude 分支）：

```tsx
          {ENABLE_AGENT_USAGE_INSIGHTS && usageSnapshot && (task.agent !== "codex"
```

- [ ] **Step 3: 类型检查 + lint 确认通过**

Run: `pnpm build && pnpm lint`
Expected: tsc 无报错，ESLint 无新增告警。

- [ ] **Step 4: 提交**

```bash
git add src/components/RunningView.tsx
git commit -m "fix(happy): show Happy label and usage in running header"
```

---

### Task 4: 全量回归 + 手动端到端验证

**Files:**
- 无代码改动（验证任务）。

**Interfaces:**
- Consumes: Task 1-3 的全部改动。
- Produces: 验证记录（口头/PR 描述），确认 happy 独立 resume 生效且无回归。

**前置：** 本地 happy ≥ 1.2.0（`happy --version` 确认；低于此版本 `happy resume` 不可靠）。

- [ ] **Step 1: 全量单测 + 构建**

Run: `pnpm test && pnpm build && pnpm lint`
Expected: 全部 PASS，无类型错误、无 lint 新增告警。

- [ ] **Step 2: 手动端到端 — happy 完成后独立 resume**

启动完整应用：`pnpm tauri dev`。

1. 新建 happy 任务（agent 选 Happy），跑一个能建立上下文的 prompt（如「记住数字 8472」），等它进 done。
2. 确认任务完成后头部显示 `❤ Happy`（不是 `⬡ Codex`），任务在列表中 agent 图标仍为 happy。
3. 点 Resume。
4. 验证走的是 `happy resume`：查 `~/.happy/logs/` 最新 log 出现新 pid，且续接同一 claude session（问「刚才的数字」应答 8472）。

Expected: resume 成功续接，agent 全程保持 happy。

- [ ] **Step 3: 手动端到端 — happy detached 后 reconnect**

1. 启动 happy 任务，运行中关闭/断开终端使其进 detached。
2. 点 Reconnect。
3. 确认走 happy resume（同 Step 2 验证方式），agent 保持 happy。

Expected: reconnect 成功，走 happy 分支。

- [ ] **Step 4: 回归 — claude / codex resume 正常**

分别起 claude、codex 任务，完成后 resume，确认各自走 `claude --resume` / `codex resume`，显示标签正确。

Expected: claude / codex 行为无变化。

- [ ] **Step 5: 边界 — happySessionId 未发现时置灰**

起一个极短 happy 任务（happy cuid 可能未被日志 watcher 抓到），完成后确认：若 happySessionId 缺失，Resume 按钮置灰（`disabled` + tooltip `resumeUnavailable`）。

Expected: 无 happySessionId 时 resume 置灰，不报错。

- [ ] **Step 6: 提交验证记录（如有需要）**

无代码改动则跳过提交；将验证结果写入 PR 描述（附 happy 日志片段/截图作为 resume 走 happy 分支的证据）。




