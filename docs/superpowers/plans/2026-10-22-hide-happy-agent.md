# 隐藏 Happy Agent 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用单个开关把 happy 从所有用户可见入口下线，代码全部保留，改一行常量即可完整恢复。

**Architecture:** 新增 `src/featureFlags.ts` 导出 `HAPPY_ENABLED = false`，作为唯一开关（seam）。三个用户入口（新任务 agent 选择器、应用设置 Happy 面板、右栏 Happy 会话面板）读该常量做渲染门控；门控逻辑提成纯函数并接受 `happyEnabled` 形参（默认取常量），使 flag 两态都可被测试覆盖而无需 mock 模块。后端 happy 命令注册、`pty.rs`/`session.rs` 的 happy 分支、happy 专属组件与现有测试全部不动——前端不再发起调用，这些路径自然不可达；唯一动的后端点是一键初始化不再安装 happy npm 包。

**Tech Stack:** React 19 + TypeScript + Vite · Vitest + @testing-library/react · Rust (Tauri 2)

**Spec:** 无独立 spec 文档，需求来自本次会话：「暂时去除（隐藏）happy 的相关逻辑，要求可一键恢复」。需求判定如下，执行时以此为准。

## 需求判定（代替 spec）

- **R1** 新任务不能再选 happy：agent 下拉不出现 Happy 项；项目 `config.toml` 里 `agent.default = "happy"` 的遗留值要回退到 `claude`。
- **R2** 应用设置对话框 agents 分区不出现 Happy 导航项。
- **R3** 右栏工具栏不出现 Happy 会话按钮，该面板不可达。
- **R4** 已存在的 happy 任务**不破坏**：任务列表徽章、resume、「在浏览器中打开会话」保持原样工作。`~/.nezha` 是用户数据，不做迁移、不改 schema。
- **R5** 一键初始化（`lingmiao_init`）不再安装 `happy` npm 包。
- **R6** 恢复路径：把 `HAPPY_ENABLED` 改为 `true` + 恢复 `NPM_PACKAGES` 里的 `"happy"` 两处，无需其他改动。

## Global Constraints

- 禁止 `style={{}}` 行内样式；本计划不新增样式。
- 不删除任何 happy 相关文件、组件、Rust 模块、i18n 文案、`types.ts` / `storage.rs` 字段、现有测试。
- 不改 `Task` / `AppSettings` 数据结构，不动 `~/.nezha` 持久化格式。
- 不触碰 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`（终端性能红线）。
- 后端 cargo 命令必须带 `+stable`（默认 nightly 会因 pathfinder_simd 报错）。
- 前端验证命令：`pnpm test`、`pnpm lint`、`pnpm build`。
- Commit 遵循 Conventional Commits，scope 用 `agent`。

## Review Focus

1. **项目 config 残留 `agent.default = "happy"`** —— 用户此前把项目默认 agent 设成 happy，关掉开关后新任务视图读到该值。期望：静默回退 `claude`，不出现空选择器或 label 显示 Happy 却实际起 claude。Task 1 覆盖。
2. **`rightPanel` 初始值为 `happy-sessions`** —— `useProjectPanels` 的面板类型仍含该 key，未来若从持久化/深链恢复该值，右栏会渲染一个工具栏按钮已消失的面板。期望：面板块本身也门控，渲染为空而非孤岛面板。Task 2 覆盖。
3. **已有 happy 任务的 resume 路径** —— R4 要求不破坏。期望：`resolveResumeTarget` 对 `agent === "happy"` 的返回值不变。`src/utils.test.ts` 已有两条用例，Task 1 只需确认它们仍通过，不得为了"清理"而删。
4. **unused import / 死变量导致 lint 失败** —— 门控若写成编译期剔除（如直接删数组元素），`happyLogo`、`Smartphone`、`HappySessionsPanel` 会变成未引用导入。期望：门控一律在运行时表达式里完成，导入保持被引用。每个 task 的 `pnpm lint` 步骤覆盖。
5. **`happy_available` 探测仍在新任务视图发起** —— 开关关掉后该 invoke 变成无意义的每次挂载调用，且 happy 未安装时 catch 分支掩盖了真实错误。期望：开关关闭时不发起该 invoke。Task 1 覆盖。

---

### Task 1: feature flag + 新任务入口下线

**Files:**
- Create: `src/featureFlags.ts`
- Modify: `src/components/new-task/AgentPermSelector.tsx:22`（`AGENTS` 常量旁新增导出函数）、`:201`（渲染处改用该函数）
- Modify: `src/components/NewTaskView.tsx:347`（config 默认值分支）、`:359-369`（`happy_available` 探测 effect）
- Test: `src/test/happy-hidden.test.tsx`（新建）

**Interfaces:**
- Consumes: 无
- Produces:
  - `src/featureFlags.ts`: `export const HAPPY_ENABLED: boolean`（本次落地值 `false`）
  - `src/components/new-task/AgentPermSelector.tsx`: `export function visibleAgents(happyAvailable: boolean, happyEnabled?: boolean): AgentType[]`

- [ ] **Step 1: 写失败测试**

新建 `src/test/happy-hidden.test.tsx`：

```tsx
import { describe, it, expect } from "vitest";
import { visibleAgents } from "../components/new-task/AgentPermSelector";
import { HAPPY_ENABLED } from "../featureFlags";

describe("happy 下线开关", () => {
  it("开关默认关闭", () => {
    expect(HAPPY_ENABLED).toBe(false);
  });

  it("开关关闭时 happy 不在可选 agent 里（即使已安装）", () => {
    expect(visibleAgents(true, false)).toEqual(["claude", "codex"]);
  });

  it("开关开启且 happy 可用时恢复三项", () => {
    expect(visibleAgents(true, true)).toEqual(["claude", "codex", "happy"]);
  });

  it("开关开启但 happy 未安装时仍然隐藏", () => {
    expect(visibleAgents(false, true)).toEqual(["claude", "codex"]);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test -- src/test/happy-hidden.test.tsx`
Expected: FAIL，报无法解析 `../featureFlags` / `visibleAgents` 不是导出。

- [ ] **Step 3: 新建 `src/featureFlags.ts`**

只含 `HAPPY_ENABLED` 一个导出。文件头注释写明：这是 happy 暂时下线的唯一开关，改 `true` 即恢复全部入口，配套需恢复 `src-tauri/src/lingmiao_init.rs` 的 `NPM_PACKAGES`。

- [ ] **Step 4: 在 `AgentPermSelector.tsx` 导出 `visibleAgents`**

签名 `visibleAgents(happyAvailable: boolean, happyEnabled = HAPPY_ENABLED): AgentType[]`，在 `AGENTS` 常量之后定义；行为：过滤掉 happy，除非 `happyEnabled && happyAvailable`。把 `:201` 的 `AGENTS.filter(...)` 换成 `visibleAgents(happyAvailable)`。`AGENTS` 常量与 `happyLogo` 导入保留不动。

- [ ] **Step 5: `NewTaskView.tsx` 两处接开关**

- config 默认值分支：`defaultAgent === "happy"` 仅在 `HAPPY_ENABLED` 为真时被接受，否则落回已有的 `claude` 初值。
- `happy_available` 探测 effect：开关关闭时不发起 invoke，直接 `setHappyAvailable(false)`；已选 happy 回退 claude 的既有逻辑保留（服务于 R1 的遗留值场景）。

- [ ] **Step 6: 跑测试确认通过**

Run: `pnpm test -- src/test/happy-hidden.test.tsx src/utils.test.ts`
Expected: PASS，且 `utils.test.ts` 里两条 happy resume 用例仍为 PASS（R4 不破坏）。

- [ ] **Step 7: lint**

Run: `pnpm lint`
Expected: 无 error，特别是 `AgentPermSelector.tsx` 的 `happyLogo` 不被报未使用。

- [ ] **Step 8: Commit**

```bash
git add src/featureFlags.ts src/components/new-task/AgentPermSelector.tsx src/components/NewTaskView.tsx src/test/happy-hidden.test.tsx
git commit -m "feat(agent): add happy feature flag and hide it from task creation"
```

---

### Task 2: 设置面板与右栏面板下线

**Files:**
- Modify: `src/components/AppSettingsDialog.tsx:67`（`NAV_ITEMS` 保留 happy 项）、导航渲染处（按开关过滤）
- Modify: `src/components/RightToolbar.tsx:39`（happy-sessions 按钮改条件 push）
- Modify: `src/components/ProjectPage.tsx:748`（面板渲染块加开关前置条件）
- Test: `src/test/happy-hidden.test.tsx`（续写）

**Interfaces:**
- Consumes: Task 1 的 `HAPPY_ENABLED`
- Produces: `src/components/AppSettingsDialog.tsx`: `export function visibleNavItems(happyEnabled?: boolean): AppSettingsNavItem[]`

- [ ] **Step 1: 追加失败测试**

在 `src/test/happy-hidden.test.tsx` 续写（文件已 mock 不了 Tauri，故只测纯函数 + RightToolbar 渲染；RightToolbar 需 mock `../i18n` 为 `t: (k) => k`）：

```tsx
import { render, screen } from "@testing-library/react";
import { visibleNavItems } from "../components/AppSettingsDialog";
import { RightToolbar } from "../components/RightToolbar";

it("开关关闭时设置导航无 happy 项", () => {
  expect(visibleNavItems(false).map((i) => i.key)).not.toContain("happy");
});

it("开关开启时设置导航恢复 happy 项", () => {
  expect(visibleNavItems(true).map((i) => i.key)).toContain("happy");
});

it("开关关闭时右栏工具栏无 Happy 会话按钮", () => {
  render(
    <RightToolbar
      activePanel={null}
      activeTool={null}
      onToggle={() => {}}
      onToggleTool={() => {}}
      terminalActive={false}
      onToggleTerminal={() => {}}
      onOpenSearch={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  expect(screen.queryByTitle("toolbar.happySessions")).toBeNull();
  expect(screen.getByTitle("toolbar.gitChanges")).toBeTruthy();
});
```

> 执行时先确认 `RightToolbar` 的按钮可通过 `title` 查到（`IconButton` 是否把 `title` 透到 DOM）；若不是，换成 `data-testid` 或按 `queryAllByRole("button")` 数量断言，但断言意图不变：Happy 按钮不存在、其他按钮仍在。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test -- src/test/happy-hidden.test.tsx`
Expected: 新增 3 条 FAIL（`visibleNavItems` 未导出；happy 按钮仍渲染）。

- [ ] **Step 3: 三处接开关**

- `AppSettingsDialog.tsx`：新增并导出 `visibleNavItems(happyEnabled = HAPPY_ENABLED)`，从 `NAV_ITEMS` 过滤掉 `key === "happy"`（开关开启则原样返回）；组件内部渲染导航改用它。`NAV_ITEMS` 定义、`happyLogo` 导入、`HappyPanel` 的 `activeNav === "happy"` 分支全部保留（不可达但一键恢复）。
- `RightToolbar.tsx`：`happy-sessions` 从数组字面量改为 `if (HAPPY_ENABLED) buttons.push(...)`，位置保持在 git-history 之后、run-scripts 之前。
- `ProjectPage.tsx`：面板块条件改为 `HAPPY_ENABLED && rightPanel === "happy-sessions"`（Review Focus #2）。`OPEN_HAPPY_LOGIN_EVENT` 监听与 `HappySessionsPanel` 导入保留不动。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm test`
Expected: 全量 PASS，`happy-panel.test.tsx` / `happy-sessions-panel.test.tsx` 仍 PASS（组件本体未动）。

- [ ] **Step 5: lint + 类型检查**

Run: `pnpm lint && pnpm build`
Expected: 均通过，无未使用导入告警。

- [ ] **Step 6: Commit**

```bash
git add src/components/AppSettingsDialog.tsx src/components/RightToolbar.tsx src/components/ProjectPage.tsx src/test/happy-hidden.test.tsx
git commit -m "feat(agent): gate happy settings panel and sessions panel behind flag"
```

---

### Task 3: 一键初始化不再安装 happy

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:39-43`（`NPM_PACKAGES`）
- Test: `src-tauri/src/lingmiao_init.rs`（同文件内 `#[cfg(test)]`）

**Interfaces:**
- Consumes: 无（后端与前端 flag 不联动，恢复时手工改回，已在 R6 与 `featureFlags.ts` 注释中写明）
- Produces: 无新公开接口

- [ ] **Step 1: 写失败测试**

在 `lingmiao_init.rs` 的测试模块（无则新建 `#[cfg(test)] mod tests`）加：

```rust
#[test]
fn npm_packages_excludes_happy_while_hidden() {
    assert!(!NPM_PACKAGES.contains(&"happy"));
    assert!(NPM_PACKAGES.contains(&"@openai/codex"));
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml lingmiao_init`
Expected: FAIL（`"happy"` 仍在列表中）。

- [ ] **Step 3: 注释掉 `NPM_PACKAGES` 里的 `"happy"`**

用 `// "happy",` 注释而非删除，紧跟一行说明：happy 入口已由 `src/featureFlags.ts` 的 `HAPPY_ENABLED` 下线，恢复开关时同步放回本行。`happy.rs` 模块与 `lib.rs::invoke_handler!` 里的 14 条 happy 命令**保持注册不动**——前端已无调用方，摘掉只会增加恢复成本和编译风险。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml`
Expected: 全量 PASS（含 `app_settings.rs` 既有的 happy URL 用例，它们测的是纯函数，不受影响）。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "chore(agent): drop happy from lingmiao init npm packages"
```

---

### Task 4: 文档与整体验证

**Files:**
- Modify: `AGENTS.md`（「Happy 类型（第三种 agent）」小节开头）
- Modify: `CHANGELOG.md`（若存在；无则跳过并在报告里说明）

- [ ] **Step 1: 在 AGENTS.md 的 Happy 小节开头加状态标注**

一段话说明：happy 入口自 2026-10-22 起暂时下线，开关为 `src/featureFlags.ts` 的 `HAPPY_ENABLED`；代码、后端命令、测试均保留；恢复清单 = 改 `HAPPY_ENABLED = true` + 放回 `lingmiao_init.rs::NPM_PACKAGES` 的 `"happy"`。小节原有技术说明不动。

- [ ] **Step 2: CHANGELOG**

存在则在未发布段落加一条「暂时隐藏 Happy agent 入口（代码保留，可开关恢复）」。

- [ ] **Step 3: 全量验证**

Run: `pnpm lint && pnpm test && pnpm build && cargo +stable test --manifest-path src-tauri/Cargo.toml`
Expected: 四项全绿。

- [ ] **Step 4: 人工确认三处 UI（需启动应用）**

Run: `pnpm tauri dev`
Expected：新任务 agent 下拉只有 Claude Code / Codex；设置对话框 agents 分区只有 Claude Code / Codex；右栏工具栏无 Happy 会话按钮。若环境跑不起 `tauri dev`，如实声明该步未验证，不要默认通过。

- [ ] **Step 5: Commit**

```bash
git add AGENTS.md CHANGELOG.md
git commit -m "docs(agent): note happy is temporarily hidden behind feature flag"
```
