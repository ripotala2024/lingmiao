# 一键初始化按钮调用 aib:init 技能

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 NewTaskView 中"一键初始化"按钮的行为从当前的简单提示词提交改为调用 `/aib:init` 技能

**Architecture:** 按钮点击后构造 `/aib:init` 命令并通过 `onSubmit` 提交，保持与手动输入 `/aib:init` 一致的行为。维持现有 UI 反馈流程（加载状态、成功/失败提示）。

**Tech Stack:** React 19 · TypeScript · Tauri 2

## Global Constraints

- 不改变按钮的视觉样式和位置
- 保持向后兼容：所有现有的任务提交流程不受影响
- 必须适配 claude / codex / happy 三种 agent 类型
- 启动模式必须强制 `local`（初始化 md 文件不涉及代码改动，无需 worktree）

### Task 1: 修改初始化按钮行为

**Files:**
- Modify: `src/components/NewTaskView.tsx:646-661`

**Interfaces:**
- Consumes: `onSubmit` prop (已有)
- Produces: 无（行为变更）

- [ ] **Step 1: 定位 handleInitializeMd 函数**

当前实现在 `NewTaskView.tsx:646-661`：

```typescript
function handleInitializeMd() {
  const filename = agent !== "codex" ? "CLAUDE.md" : "AGENTS.md";
  const prompt = t("newTask.initializePrompt", { file: filename });
  // 初始化 md 文件不涉及代码改动，强制走本地，避免无谓的 worktree 开销
  onSubmit({
    prompt,
    agent,
    permissionMode: permMode,
    images: [],
    texts: [],
    immediate: true,
    launchMode: "local",
    baseBranch: "",
  });
}
```

- [ ] **Step 2: 编写新的实现**

替换为调用 `/aib:init` 技能：

```typescript
function handleInitializeMd() {
  // 直接调用 /aib:init 技能，它会处理 CLAUDE.md / AGENTS.md 的智能初始化
  const prompt = "/aib:init";
  onSubmit({
    prompt,
    agent,
    permissionMode: permMode,
    images: [],
    texts: [],
    immediate: true,
    launchMode: "local",  // 初始化不涉及代码改动，无需 worktree
    baseBranch: "",
  });
}
```

- [ ] **Step 3: 验证行为一致性**

手动测试步骤：
1. 启动应用：`pnpm tauri dev`
2. 打开一个没有 CLAUDE.md 的项目
3. 切换到新任务视图，确认显示"此项目中未找到 CLAUDE.md"警告
4. 点击"✨ 一键初始化"按钮
5. 确认任务启动，终端显示 `/aib:init` 被执行
6. 等待任务完成，确认 CLAUDE.md 被正确创建
7. 切换 agent 到 codex，确认对 AGENTS.md 也正常工作

- [ ] **Step 4: 移除不再需要的 i18n 键（可选清理）**

`newTask.initializePrompt` 翻译键不再使用，但为了向后兼容和避免破坏其他可能的引用，**本次不删除**。

注释说明：
```typescript
// 历史遗留：newTask.initializePrompt 已不再使用（现已改用 /aib:init 技能），
// 保留是为了避免破坏可能存在的其他引用
```

在 `src/i18n.tsx:1060` 附近添加注释（不修改翻译内容）。

- [ ] **Step 5: Commit**

```bash
git add src/components/NewTaskView.tsx
git commit -m "feat(new-task): change init button to call /aib:init skill

Replace the hardcoded prompt with /aib:init skill invocation.
The skill handles intelligent initialization of CLAUDE.md/AGENTS.md.

- Remove manual prompt template construction
- Keep launchMode=local (no worktree needed for md init)
- Maintain UI feedback flow and all existing behaviors"
```

### Task 2: 端到端测试

**Files:**
- Test: 手动测试（无自动化测试文件）

**Interfaces:**
- Consumes: Task 1 的实现
- Produces: 测试报告（口头确认）

- [ ] **Step 1: 测试 Claude agent**

```bash
cd /Volumes/DevSpace/codespace/lingmiao-cc/extends/lingmiao
pnpm tauri dev
```

测试步骤：
1. 在应用中创建或打开一个**没有** CLAUDE.md 的测试项目
2. 确认 agent 选择器为 "claude"
3. 确认警告框显示："此项目中未找到 CLAUDE.md"
4. 点击"✨ 一键初始化"按钮
5. 确认终端启动并显示 `/aib:init` 命令
6. 等待任务完成
7. 检查项目根目录，确认 CLAUDE.md 已创建且内容符合预期

- [ ] **Step 2: 测试 Codex agent**

在同一个应用实例中：
1. 删除刚才创建的 CLAUDE.md（或切换到另一个测试项目）
2. 将 agent 切换为 "codex"
3. 确认警告框显示："此项目中未找到 AGENTS.md"
4. 点击"✨ 一键初始化"按钮
5. 确认终端启动并显示 `/aib:init` 命令
6. 等待任务完成
7. 检查项目根目录，确认 AGENTS.md 已创建

- [ ] **Step 3: 测试 Happy agent（如果已安装）**

如果 happy 可用：
1. 将 agent 切换为 "happy"
2. 重复与 Claude 相同的测试步骤
3. 确认行为一致

- [ ] **Step 4: 验证错误处理**

测试异常场景：
1. 在任务运行过程中取消任务 → 确认 UI 正常恢复
2. 在没有网络的情况下（如果 aib:init 需要网络）→ 确认错误提示清晰
3. 在已有 CLAUDE.md 的项目中**不应该**看到初始化按钮 → 确认警告框不显示

- [ ] **Step 5: 确认无副作用**

验证其他功能未受影响：
1. 手动在输入框输入 `/aib:init` 并发送 → 确认行为与按钮一致
2. 手动输入其他提示词并发送 → 确认正常工作
3. 切换项目 → 确认状态正确重置
4. 使用 worktree 模式创建其他任务 → 确认不受影响

- [ ] **Step 6: 记录测试结果**

在终端输出测试总结：
```
✓ Claude agent - CLAUDE.md 初始化成功
✓ Codex agent - AGENTS.md 初始化成功  
✓ Happy agent - 初始化成功（或标记为 N/A）
✓ 错误处理 - 取消/网络错误正常处理
✓ 无副作用 - 其他功能正常
```

<!-- CHUNK_1_END -->
