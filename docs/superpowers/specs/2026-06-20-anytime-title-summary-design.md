# 随时总结并修改会话标题 — 设计文档

- 日期：2026-06-20
- Tier：1（< 1 天小修，纯前端）
- 状态：已批准，待写实现计划

## 背景与问题

会话标题的"AI 总结生成"（✨ Sparkles 按钮）当前要求任务处于完成态才能点击：运行中（`pending` / `running` / `input_required`）时按钮被置灰。用户希望随时都能总结并修改标题，而非等任务结束。

定位结论：

- 置灰是**纯前端拦截**，后端无任何状态限制。
- 后端 `generate_task_name`（`src-tauri/src/agent_assist.rs`）不依赖任务状态，`session_path` 为 `Option`，无 session 时自动走 fallback prompt（仅凭原始 prompt 生成标题）。
- 前端拦截位于 `src/components/RunningView.tsx`：
  - `handleGenerateClick`：`if (generatingName || isActive) return;`
  - 按钮：`disabled={generatingName || isActive}`，并有一组依赖 `isActive` 的视觉降级样式
  - 其中 `isActive = task.status === "pending" || "running" || "input_required"`
- `src/App.tsx` 的 `handleGenerateTaskName` 内有一道并发校验，在生成结果写入前比对 `status` 快照：`if (current.status !== expectedStatus) return prev;` —— 运行态生成时，await 期间状态极易切换（如 `running → done`），会**静默丢弃**刚生成好的标题。

## 目标

1. ✨ 生成标题按钮随时可点（含运行态），不再因任务未完成置灰。
2. 生成期间任务状态变化不丢弃生成结果。
3. 无 session 早期也允许生成（仅凭 prompt 出标题）。

## 非目标

- ✏️ 改名按钮维持现状（仅 `sessionPath && !editingTitle` 显示），不在本次放开范围。
- 后端 `generate_task_name` 不改动。
- 不引入新的状态/配置项。

## 方案（纯前端，2 个文件）

### 1. `src/components/RunningView.tsx` — 解除前端拦截

- `handleGenerateClick`：`if (generatingName || isActive) return;` → `if (generatingName) return;`（去掉 `isActive`）。
- ✨ 按钮：`disabled={generatingName || isActive}` → `disabled={generatingName}`。
- ✨ 按钮 style 中依赖 `isActive` 的视觉降级分支（`color` / `opacity` / `cursor` / `background`）清理为不再区分运行态，运行态与完成态视觉一致。
- `generateTooltip`：现有逻辑只看 `generatingName` 和 `sessionPath`（"生成中 / 可生成 / 无会话摘要"三态），无需改动。

### 2. `src/App.tsx` `handleGenerateTaskName` — 移除 status 并发校验

- 删除 `expectedStatus` 快照及 `if (current.status !== expectedStatus) return prev;`。
- 保留其余并发护栏：`current` 仍存在、`name` 未被手改（`expectedPriorName`）、`prompt` 未变（`expectedPrompt`）、`sessionPath` 未变（`expectedSessionPath`）。这些防的是"用户期间改名 / 重跑换 session"，与状态无关，必须保留。

## 数据流

点击 ✨ → `handleGenerateClick`（仅挡重复点击）→ `onGenerateName` → `handleGenerateTaskName` → `invoke("generate_task_name")` → 返回后在 `setTasks` updater 内做并发校验（去掉 status 项）→ 写入 + `persistProjectTasks`。

## 边界与测试

- 运行中点生成：返回时状态可能已切到 `done` / `input_required` —— 现在能正常写入，不再丢弃。
- 生成期间用户手动改名 / 重跑换 session：仍被护栏拦截丢弃（符合预期）。
- 无 session 早期点生成：后端凭 prompt 出标题，tooltip 显示"无会话摘要"。
- 现有测试：检查 `src/test/` 是否有覆盖 RunningView 生成按钮或 `handleGenerateTaskName` 的用例；有则更新断言（运行态不再 disabled），无则补一个轻量断言验证运行态可点 + 状态切换后结果不丢。
- 验收命令：`pnpm lint` + `pnpm test` + `pnpm build`（tsc 类型检查）。

## 风险

低。改动集中在前端两处拦截逻辑，无 schema 变更、无后端改动、无数据迁移。最大风险是漏清理某个 `isActive` 视觉分支导致样式不一致，由 lint + 人工目视覆盖。
