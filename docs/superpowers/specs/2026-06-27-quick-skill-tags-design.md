# 新建任务界面 — 快捷技能标签设计

- 日期：2026-06-27
- 状态：已批准设计，待写实施计划
- 范围：Nezha 新建任务界面（NewTaskView）

## 1. 背景与目标

用户在新建任务时需要手动记忆并键入 AIB 体系技能的英文 slashName（如 `/superpowers-brainstorming`、`/draw`），心智负担高。

目标：在新建任务界面提供一排「快捷技能标签」（chip）。点击标签弹出参数收集窗口，用户填写结构化字段后，系统拼装成提示词正文并在末尾追加对应技能引用，填入任务输入框。可选地调用 haiku 模型对提示词做润色优化。

降低用户对技能英文名的记忆负担，同时通过结构化字段引导用户提供高质量输入。

## 2. 已确认的设计决策

| 决策点 | 结论 |
|--------|------|
| 标签清单来源 | 内置固定清单（硬编码 TS 常量表） |
| 标签位置（布局） | 布局 A：标题「今天想构建什么?」与输入框之间，横排 chip |
| 点击行为 | 统一都弹窗收集参数（无"直接插入"型） |
| 弹窗形态（布局） | 布局 B：字段 + 实时「最终提示词预览」区 |
| haiku 优化时机 | 分离式：弹窗内可选「✨优化提示词」按钮，点了才走 haiku |
| 下拉字段 | 全部 combobox：预置项可下拉选择，且**永远允许自由输入** |
| 基础分支字段 | 动态探测真实分支（`git_list_branches`），不写死 |
| 优化能力实现 | 后端新增 `optimize_prompt` 命令，复用现有 haiku 链路；API key 只留后端 |

## 3. 复用的现有底座

| 能力 | 现有实现 | 复用方式 |
|------|----------|----------|
| haiku 调用 | `agent_assist_http::call_haiku_messages` + `read_claude_credentials`，codex 子进程兜底 | 新 `optimize_prompt` 薄封装 |
| 列分支 | `git_list_branches`（`GitBranchInfo[]`） | combobox 动态候选 |
| 插入引用到编辑器 | `PromptEditorHandle.insertSkill`（末尾追加策略） | 填入任务时复用追加逻辑 |
| 对话框容器 | `s.modalOverlay` + `s.modalBox`（SettingsDialog 同款，非 Radix Dialog） | 弹窗沿用，零新依赖 |
| combobox 交互参考 | `LaunchModeSelector` 的分支选择弹层（`@radix-ui/react-popover`） | 抽象为独立 ComboBox（本次不重构 LaunchModeSelector） |
| 通知 | `useToast().showToast` | 优化失败提示 |
| 图标 | `lucide-react`（已装） | chip / 字段图标 |

## 4. 数据模型

新增 `src/config/quickSkills.ts`：

```typescript
type FieldType = "text" | "textarea" | "combobox";

interface QuickSkillField {
  key: string;                 // 字段标识，buildPrompt 取值
  label: string;               // 中文字段名
  type: FieldType;
  required?: boolean;          // 默认 false
  placeholder?: string;
  options?: string[];          // combobox 静态预置项；永远叠加"自由输入"
  optionsSource?: "branches";  // combobox 动态项来源；运行时填充，仍可自由输入
}

interface QuickSkill {
  id: string;                  // 稳定标识，如 "brainstorm"
  label: string;               // chip 中文名
  icon: string;                // lucide 图标名
  slashName: string;           // 技能引用，如 "/superpowers-brainstorming"
  fields: QuickSkillField[];
  buildPrompt: (values: Record<string, string>) => string; // 拼正文，slashName 由组件统一追加
  agentFilter?: AgentType[];   // 可选；默认全显示（codex 整条隐藏，沿用现状）
}
```

设计要点：
- `options`（静态）与 `optionsSource`（动态，首期仅 `"branches"`）并存，combobox 两者皆接，且任何情况都允许自由输入。
- `buildPrompt` 是纯函数，每技能自定义模板，空字段自动跳过；slashName 由组件在正文末尾统一追加，配置不重复写。
- `agentFilter` 保留「codex 不显示技能」现状。

## 5. 首批八个技能配置

| id | 中文名 | slashName | 字段（* 必填；⌄ combobox 预置+自由输入） |
|----|--------|-----------|------------------------------------------|
| brainstorm | 头脑风暴 | /superpowers-brainstorming | 想解决的问题/想法*(多行)、约束条件(多行)、成功标准(单行) |
| writing-plans | 写计划 | /superpowers-writing-plans | 目标*(多行)、涉及模块/文件(单行) |
| debugging | 系统调试 | /superpowers-systematic-debugging | 错误现象*(多行)、复现步骤(多行)、期望行为(单行) |
| tdd | TDD 开发 | /superpowers-test-driven-development | 要实现的功能*(多行)、验收标准(多行) |
| draw | 绘图 | /draw | 画面描述*(多行)、风格⌄、尺寸比例⌄、模型⌄ |
| diagram | 画技术图 | /aib-diagram-design | 要表达的内容*(多行)、图类型⌄ |
| deep-search | 深度搜索 | /aib-deep-search | 搜索主题*(多行)、深度⌄ |
| review | 代码评审 | /gstack-review | 基础分支⌄(动态分支)、关注点(多行) |

combobox 预置项：
- draw 风格：写实 / 动漫 / 水彩 / 油画 / 赛博朋克 / 扁平插画
- draw 比例：1:1 / 16:9 / 9:16 / 4:3
- draw 模型：gpt-image-2 / gemini-3-pro-image-preview
- diagram 图类型：架构图 / 流程图 / 时序图 / 状态机 / ER图 / 时间轴 / 泳道 / 象限
- deep-search 深度：快速 / 标准 / 深度递归
- review 基础分支：`optionsSource: "branches"`（运行时 `git_list_branches` 填充）

buildPrompt 模板为中文自然语句拼接，空字段跳过（完整代码见实施计划）。

## 6. 组件结构与交互流程

新增/修改文件：

| 文件 | 类型 | 职责 |
|------|------|------|
| `src/config/quickSkills.ts` | 新增 | 类型 + 八技能常量表 |
| `src/components/new-task/QuickSkillBar.tsx` | 新增 | 横排 chip，按 agentFilter 过滤，点击开弹窗 |
| `src/components/new-task/QuickSkillDialog.tsx` | 新增 | 参数弹窗（布局 B）+ 实时预览 + 优化 + 填入 |
| `src/components/new-task/ComboBox.tsx` | 新增 | 可下拉可输入组件（Radix popover + 输入框） |
| `src/styles/task.ts` | 修改 | 新增样式（不建独立 css 文件） |
| `src/components/NewTaskView.tsx` | 修改 | 挂 QuickSkillBar，实现填入回调 |
| `src-tauri/src/agent_assist.rs` | 修改 | 新增 `optimize_prompt` |
| `src-tauri/src/lib.rs` | 修改 | 注册 `optimize_prompt` |

QuickSkillDialog 行为：
- 读 `skill.fields` 按 type 渲染（text/textarea/combobox）。
- `optionsSource: "branches"` 字段打开时调 `git_list_branches` 填充候选（失败则空候选，仍可输入）。
- 实时预览：字段变更即 `buildPrompt(values)` + `\n\n${slashName}`。
- 「✨优化」：调 `optimize_prompt`（仅传正文，不含 slashName），回填预览；loading 禁用；失败 toast，预览不变；正文为空时禁用。
- 「填入任务」：把最终提示词送回 NewTaskView 填入编辑器并关弹窗；必填未填时禁用。

ComboBox 行为：输入框始终可编辑；聚焦/点箭头展开候选；可点选填入；输入非候选值照常保留（自由输入不被清除）。

全流程：点 chip → 弹窗（含动态分支）→ 填字段、预览实时更新 →（可选）优化、haiku 回填 → 填入任务 → 提示词进编辑器。

## 7. 后端 optimize_prompt

新增到 `agent_assist.rs`：

```rust
#[tauri::command]
pub async fn optimize_prompt(
    project_path: String,
    raw_prompt: String,
) -> Result<String, String>
```

流程：
1. 校验 `project_path`（复用 `validate_project_path_for_naming`）。
2. 截断超长输入（复用 `truncate_prompt`）。
3. 拼装优化指令：把用户草稿整理润色成清晰、结构化的任务提示词；保留原意、补全隐含上下文；不执行任务本身；只输出优化后的提示词正文。
4. 优先 HTTP haiku（`call_haiku_messages`），codex 子进程兜底 —— 与 `generate_task_name` 同款优先级。
5. 清洗输出（去除模型可能的前后缀解释），返回纯正文。

要点：完全复用凭证/网络/兜底/超时逻辑，不重写；输入只传正文（不含 slashName），优化后前端再拼回 slashName，避免模型改动技能引用；失败返回 `Err`，前端 toast 且预览不变。在 `lib.rs` `invoke_handler!` 注册。

## 8. 错误处理与边界

- haiku 凭证缺失：`optimize_prompt` 返 `Err`，前端 toast「未配置优化能力」，预览原样，不阻断「填入任务」。优化是可选增强，绝不阻断主流程。
- 优化超时/网络失败：toast，预览不变。
- 必填未填：主按钮禁用；正文为空时优化按钮禁用。
- 分支探测失败 / 非 git 项目：候选空，仍可自由输入，不崩。
- 填入：复用末尾追加策略，保留用户已输入内容。
- codex agent：QuickSkillBar 整条隐藏（与现有 SkillSelector 一致）。

## 9. 测试

对齐项目 vitest 现状（参考 `skill-selector-filter.test.tsx`）：
- `quickSkills.test.ts`：每技能 buildPrompt 空字段跳过、全字段拼接、必填校验、slashName 末尾追加正确。
- `ComboBox.test.tsx`：预置项渲染、点选填入、自由输入保留（非候选值不被清除）。
- `QuickSkillDialog.test.tsx`：字段按 type 渲染、预览实时更新、必填禁用主按钮、优化失败预览不变（mock 命令）。
- 后端 `optimize_prompt`：可加 Rust 单测覆盖输出清洗（参考 `agent_assist_http` 现有测试风格）；凭证/网络依赖现有链路不重测。

## 10. 范围边界（YAGNI）

- 本次**不重构** `LaunchModeSelector`，ComboBox 独立实现，后续想收敛再单独做。
- 不做标签自定义/用户增删（内置固定清单）。
- 不引入新依赖（弹窗复用现有 modal 模式，combobox 用已装 popover）。
- 不动文件存储 schema、不改 Task 数据结构。
- 更新 CHANGELOG。
