# 随时总结并修改会话标题 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 ✨ 会话标题 AI 总结按钮随时可点（含运行态），生成期间状态变化不丢结果，无 session 也能生成。

**Architecture:** 纯前端改动两处拦截。`RunningView.tsx` 解除 `isActive` 对生成按钮的禁用与视觉降级；`App.tsx` 的 `handleGenerateTaskName` 移除写入前的 status 并发校验，保留其余护栏（name / prompt / sessionPath 未变）。后端 `generate_task_name` 不动。

**Tech Stack:** React 19 + TypeScript + Vite，测试用 Vitest + @testing-library/react（jsdom）。

## 文件结构

- 修改：`src/components/RunningView.tsx` — 解除生成按钮的 `isActive` 拦截（`handleGenerateClick`、`disabled`、视觉样式）
- 修改：`src/App.tsx` — `handleGenerateTaskName` 移除 `expectedStatus` 快照与校验
- 新建：`src/test/running-view-generate.test.tsx` — 验证运行态按钮可点

## 验收命令

全部任务完成后运行：`pnpm lint && pnpm test && pnpm build`

---

### Task 1: 新建测试 — 运行态生成按钮可点

**Files:**
- Test: `src/test/running-view-generate.test.tsx`

测试目标：在 `task.status = "running"`（即 `isActive`）时，✨ 生成标题按钮**不应** disabled，点击后能触发 `onGenerateName`。这是回归测试，先写它，运行应失败（因当前实现仍把运行态按钮置灰）。

定位选择子说明：RunningView 同时存在 ✏️ 改名按钮（`title` = `task.renameTask`）和 ✨ 生成按钮（`title` = `task.generateName` / `generatingName` / `generateNameNoSession`）。测试用「生成态」相关 title 文案定位 ✨ 按钮。i18n 默认语言下需先确认文案 key 对应中文串——测试中通过渲染后 `getByRole` + title 匹配，避免硬编码具体译文。

- [ ] **Step 1: 写失败测试**

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { RunningView } from "../components/RunningView";
import { I18nProvider } from "../i18n";
import { ToastProvider } from "../components/Toast";
import type { Task } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// useUsageSnapshot 内部会调用 tauri，mock 成空快照避免副作用
vi.mock("../hooks/useUsageSnapshot", () => ({
  useUsageSnapshot: () => ({ snapshot: null }),
}));

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "重构 PTY 缓冲区到 64KB",
    agent: "claude",
    permissionMode: "ask",
    status: "running",
    createdAt: Date.now(),
    claudeSessionPath: "/tmp/p1/.claude/sess.jsonl",
    ...overrides,
  } as Task;
}

function renderView(task: Task, onGenerateName = vi.fn()) {
  const noop = () => {};
  return render(
    <I18nProvider>
      <ToastProvider>
        <RunningView
          task={task}
          projectPath="/tmp/p1"
          onCancel={noop}
          onReconnect={noop}
          onMarkDone={noop}
          onInput={noop}
          onResize={noop}
          onRegisterTerminal={() => 0}
          onTerminalReady={noop}
          onRename={noop}
          onGenerateName={onGenerateName}
          themeVariant="dark"
          terminalFontSize="medium"
          monoFontFamily="mono"
        />
      </ToastProvider>
    </I18nProvider>,
  );
}

// ✨ 生成按钮：含 Sparkles 图标的 button，title 不等于改名文案。
// 用 querySelector 找到所有 header 区按钮，✨ 是带 spin-able svg 的那个。
// 更稳妥：按渲染顺序，✏️ 改名按钮在前、✨ 生成按钮在后（见 RunningView 335-361 行）。
function getGenerateButton(container: HTMLElement): HTMLButtonElement {
  const btns = Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
  // ✨ 生成按钮是 header 区最后一个仅含 svg 的小按钮；用 lucide Sparkles 的 class 定位
  const sparkle = btns.find((b) => b.querySelector("svg.lucide-sparkles"));
  if (!sparkle) throw new Error("Sparkles 生成按钮未找到");
  return sparkle;
}

describe("RunningView 生成标题按钮", () => {
  beforeEach(() => vi.clearAllMocks());

  it("运行态(running)下生成按钮可点且不 disabled", () => {
    const onGenerateName = vi.fn().mockResolvedValue(undefined);
    const { container } = renderView(makeTask({ status: "running" }), onGenerateName);
    const btn = getGenerateButton(container);
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(onGenerateName).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- running-view-generate`
Expected: FAIL — `expect(btn.disabled).toBe(false)` 实际为 `true`（当前实现运行态置灰）。

> 注：若 `svg.lucide-sparkles` 选择子匹配不到（lucide 版本可能输出 class `lucide lucide-sparkles`），用 `b.querySelector('svg[class*="sparkles"]')` 兜底。先跑一次看报错信息再决定，但不要改成断言 disabled=true。

- [ ] **Step 3: 暂不实现**

本步无操作。实现放在 Task 2、Task 3，完成后回到 Step 4 复跑。

---

### Task 2: RunningView 解除 isActive 拦截

**Files:**
- Modify: `src/components/RunningView.tsx` — `handleGenerateClick`（约 135-145 行）、✨ 按钮（约 336-361 行）

行为契约：生成按钮的可点性只由「是否正在生成」决定，与任务是否 active 无关。运行态与完成态的按钮视觉一致。

- [ ] **Step 1: 改 handleGenerateClick 去掉 isActive 守卫**

将守卫从「生成中或运行中都拦截」改为「仅生成中拦截」：

```tsx
  const handleGenerateClick = async () => {
    if (generatingName) return;
    setGeneratingName(true);
    try {
      await onGenerateName();
    } catch {
      // toast already shown by parent handler
    } finally {
      setGeneratingName(false);
    }
  };
```

- [ ] **Step 2: 改 ✨ 按钮 disabled 与视觉**

把按钮的 `disabled` 与依赖 `isActive` 的样式分支清理掉，只保留 `generatingName` 维度：

```tsx
          {!editingTitle && (
            <button
              type="button"
              title={generateTooltip}
              disabled={generatingName}
              style={{
                ...s.taskRenameBtn,
                flexShrink: 0,
                color: "var(--text-secondary)",
                opacity: generatingName ? 1 : hoverHeader ? 1 : 0.65,
                background:
                  hoverHeader && !generatingName ? "var(--bg-input)" : "transparent",
                cursor: generatingName ? "not-allowed" : "pointer",
                transition: "opacity 0.15s ease, background 0.15s ease, color 0.15s ease",
              }}
              onClick={handleGenerateClick}
            >
              <Sparkles
                size={13}
                strokeWidth={2.25}
                className={generatingName ? "spin" : ""}
              />
            </button>
          )}
```

- [ ] **Step 3: 保留 isActive 声明**

不要删除 `const isActive = ...`（约 108-109 行）。它仍被 header 下方的"标记完成 / 取消"按钮（约 363 行 `{isActive && (...)}`）使用。只清理 ✨ 按钮内对 `isActive` 的引用即可。改完后 `isActive` 仍有引用，不会触发 TS6133 未使用告警。

- [ ] **Step 4: 类型检查**

Run: `pnpm build`
Expected: tsc 通过，无 `isActive is declared but never used` 告警。

---

### Task 3: App.tsx 移除 status 并发校验

**Files:**
- Modify: `src/App.tsx` — `handleGenerateTaskName`（约 896-943 行）

行为契约：生成结果写入前的并发护栏不再比对任务状态。仅当任务仍存在、且 `name`/`prompt`/`sessionPath` 自点击瞬间起未被改动时才写入。即：运行态生成期间状态切换（如 running→done）不再导致结果被丢弃；但用户期间手动改名 / 重跑换 session 仍会被丢弃。

- [ ] **Step 1: 删除 expectedStatus 快照**

删掉这一行（约 909 行）：

```tsx
    const expectedStatus = task.status;
```

- [ ] **Step 2: 删除 setTasks updater 内的 status 校验**

删掉这一行（约 928 行）：

```tsx
        if (current.status !== expectedStatus) return prev;
```

删除后该 updater 的校验块应为（保留 name / prompt / sessionPath 三道护栏）：

```tsx
      setTasks((prev) => {
        const current = prev.find((x) => x.id === taskId);
        if (!current) return prev;
        if ((current.name ?? "") !== expectedPriorName) return prev;
        if (current.prompt !== expectedPrompt) return prev;
        const currentSessionPath =
          current.agent === "codex"
            ? (current.codexSessionPath ?? null)
            : (current.claudeSessionPath ?? null);
        if (currentSessionPath !== expectedSessionPath) return prev;

        const next = prev.map((x) => (x.id === taskId ? { ...x, name: trimmed || undefined } : x));
        persistProjectTasks(current.projectId, next, showToast, formatSaveTasksError);
        return next;
      });
```

- [ ] **Step 3: 类型检查**

Run: `pnpm build`
Expected: tsc 通过，无 `expectedStatus is declared but never used` 告警。

---

### Task 4: 验证测试通过 + 全量验收 + 提交

**Files:**
- 无新增；运行 Task 1 的测试与全量验收

- [ ] **Step 1: 复跑 Task 1 测试确认通过**

Run: `pnpm test -- running-view-generate`
Expected: PASS（运行态按钮 `disabled=false`，点击触发 `onGenerateName`）。

- [ ] **Step 2: 全量验收**

Run: `pnpm lint && pnpm test && pnpm build`
Expected: lint 0 error；全部测试 PASS；tsc 构建通过。

- [ ] **Step 3: 提交**

```bash
git add src/components/RunningView.tsx src/App.tsx src/test/running-view-generate.test.tsx
git commit -m "feat(title): 会话标题随时可总结/修改，去除完成态限制"
```

## 自审结论

- **Spec 覆盖**：① 生成按钮随时可点 → Task 2；② 状态变化不丢结果 → Task 3；③ 无 session 也能生成 → 后端原生支持，无需改（Task 1 的 task 默认带 sessionPath，无 session 场景由后端 Option + fallback 保证，spec 非目标已说明后端不动）。
- **占位符扫描**：无 TBD / TODO；测试与改动均给出完整代码。
- **类型一致性**：`handleGenerateClick`、`onGenerateName`、`isActive`、`expectedStatus`、`expectedPriorName/Prompt/SessionPath` 命名跨任务一致。
- **锁行为不锁实现**：Task 1 测试为行为契约（运行态可点 + 触发回调）；Task 2/3 的代码块为对现有具体代码的精确编辑（解除拦截、删校验），属必须写死的存量修改，非可替换的技术选型。

