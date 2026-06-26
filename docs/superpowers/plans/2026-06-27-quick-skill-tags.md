# 快捷技能标签 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在新建任务界面顶部提供一排快捷技能 chip，点击弹窗收集结构化参数后拼装提示词（含技能引用）填入输入框，并可选用 haiku 优化。

**Architecture:** 配置表驱动单组件。一份 `quickSkills.ts` 常量表定义八个技能及其字段；通用 `QuickSkillDialog` 按字段配置渲染表单 + 实时预览；combobox 用独立 `ComboBox` 组件（Radix popover + 输入框，永远可自由输入）；提示词在前端拼装，haiku 优化经新增后端 `optimize_prompt` 命令复用现有 haiku 链路。

**Tech Stack:** React 19 + TypeScript（前端）· Tauri 2 + Rust（后端）· Vitest（测试）· `@radix-ui/react-popover`（已装）· lucide-react（已装）

## Global Constraints

- 不引入新依赖：弹窗复用现有 `s.modalOverlay`/`s.modalBox` 模式，combobox 用已装 `@radix-ui/react-popover`。
- 样式统一进 `src/styles/task.ts`，不建独立 css 文件，不用行内 style（一次性除外）。
- TypeScript 严格模式，禁止 `any`，扩展类型而非用 any。
- Tauri 命令用 `invoke<ReturnType>()` 类型化；新后端命令须在 `lib.rs` `invoke_handler!` 注册。
- 所有下拉一律 combobox：预置项可选 + 永远允许自由输入。
- 基础分支字段动态探测（`git_list_branches`），不写死。
- haiku 优化为可选增强，失败绝不阻断「填入任务」主流程；API key 只留后端。
- 测试命令：`pnpm test`（vitest run）；Rust：`cargo +stable test`（默认 nightly 会因 pathfinder_simd 报错）。
- 提交信息用中文，遵循 git-commit 规范。

## File Structure

| 文件 | 责任 |
|------|------|
| `src/config/quickSkills.ts` | 新增：`FieldType`/`QuickSkillField`/`QuickSkill` 类型 + `QUICK_SKILLS` 八技能表 + `buildFullPrompt` 辅助 |
| `src/components/new-task/ComboBox.tsx` | 新增：可下拉可输入组件 |
| `src/components/new-task/QuickSkillDialog.tsx` | 新增：参数弹窗 + 实时预览 + 优化 + 填入 |
| `src/components/new-task/QuickSkillBar.tsx` | 新增：横排 chip，点击开弹窗 |
| `src/components/new-task/PromptEditor.tsx` | 修改：`PromptEditorHandle` 增 `insertText(text)` |
| `src/components/NewTaskView.tsx` | 修改：挂 QuickSkillBar + 填入回调 |
| `src/styles/task.ts` | 修改：新增 chip / dialog / combobox 样式 |
| `src-tauri/src/agent_assist.rs` | 修改：新增 `optimize_prompt` 命令 |
| `src-tauri/src/lib.rs` | 修改：注册 `optimize_prompt` |
| `src/test/quick-skills.test.ts` | 新增：buildPrompt / buildFullPrompt 单测 |
| `src/test/combobox.test.tsx` | 新增：ComboBox 交互测试 |
| `src/test/quick-skill-dialog.test.tsx` | 新增：弹窗渲染 / 预览 / 优化测试 |

任务顺序：先底层数据（Task 1）→ 原子组件（Task 2 ComboBox、Task 3 editor）→ 弹窗（Task 4）→ chip 栏与挂载（Task 5）→ 后端优化（Task 6）→ 前端接优化（Task 7）→ 文档（Task 8）。

---

### Task 1: 配置表与提示词拼装

**Files:**
- Create: `src/config/quickSkills.ts`
- Test: `src/test/quick-skills.test.ts`

**Interfaces:**
- Consumes: `AgentType`（来自 `src/types.ts`）
- Produces:
  - `type FieldType = "text" | "textarea" | "combobox"`
  - `interface QuickSkillField { key; label; type: FieldType; required?; placeholder?; options?: string[]; optionsSource?: "branches" }`
  - `interface QuickSkill { id; label; icon; slashName; fields: QuickSkillField[]; buildPrompt: (v: Record<string,string>) => string; agentFilter?: AgentType[] }`
  - `const QUICK_SKILLS: QuickSkill[]`
  - `function buildFullPrompt(skill: QuickSkill, values: Record<string,string>): string` — 返回 `skill.buildPrompt(values)` 非空时加 `\n\n${skill.slashName}`，正文为空时返回 `""`

- [ ] **Step 1: 写失败测试**

```typescript
// src/test/quick-skills.test.ts
import { describe, it, expect } from "vitest";
import { QUICK_SKILLS, buildFullPrompt } from "../config/quickSkills";

describe("QUICK_SKILLS 配置", () => {
  it("八个技能且 id/slashName 唯一", () => {
    expect(QUICK_SKILLS).toHaveLength(8);
    const ids = QUICK_SKILLS.map((s) => s.id);
    const slashes = QUICK_SKILLS.map((s) => s.slashName);
    expect(new Set(ids).size).toBe(8);
    expect(new Set(slashes).size).toBe(8);
  });

  it("每个技能至少一个必填字段", () => {
    for (const s of QUICK_SKILLS) {
      expect(s.fields.some((f) => f.required)).toBe(true);
    }
  });
});

describe("buildFullPrompt", () => {
  const draw = QUICK_SKILLS.find((s) => s.id === "draw")!;

  it("空字段跳过，仅拼非空", () => {
    const body = draw.buildPrompt({ desc: "橘猫", style: "", ratio: "16:9" });
    expect(body).toContain("橘猫");
    expect(body).toContain("16:9");
    expect(body).not.toContain("风格");
  });

  it("正文非空时末尾追加 slashName", () => {
    const full = buildFullPrompt(draw, { desc: "橘猫" });
    expect(full.endsWith("/draw")).toBe(true);
    expect(full).toContain("橘猫");
  });

  it("正文为空时返回空串（不残留孤立 slashName）", () => {
    expect(buildFullPrompt(draw, {})).toBe("");
  });
});
```

- [ ] **Step 2: 运行验证失败**

Run: `pnpm test quick-skills`
Expected: FAIL（`quickSkills` 模块不存在）

- [ ] **Step 3: 写实现（类型 + buildFullPrompt + 前四个技能）**

```typescript
// src/config/quickSkills.ts
import type { AgentType } from "../types";

export type FieldType = "text" | "textarea" | "combobox";

export interface QuickSkillField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  optionsSource?: "branches";
}

export interface QuickSkill {
  id: string;
  label: string;
  icon: string;
  slashName: string;
  fields: QuickSkillField[];
  buildPrompt: (values: Record<string, string>) => string;
  agentFilter?: AgentType[];
}

export function buildFullPrompt(
  skill: QuickSkill,
  values: Record<string, string>,
): string {
  const body = skill.buildPrompt(values).trim();
  if (!body) return "";
  return `${body}\n\n${skill.slashName}`;
}

export const QUICK_SKILLS: QuickSkill[] = [
  {
    id: "brainstorm", label: "头脑风暴", icon: "Lightbulb",
    slashName: "/superpowers-brainstorming",
    fields: [
      { key: "idea", label: "想解决的问题/想法", type: "textarea", required: true },
      { key: "constraints", label: "约束条件", type: "textarea" },
      { key: "success", label: "成功标准", type: "text" },
    ],
    buildPrompt: (v) => [
      v.idea && `我想做：${v.idea}`,
      v.constraints && `约束条件：${v.constraints}`,
      v.success && `成功标准：${v.success}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "writing-plans", label: "写计划", icon: "ListChecks",
    slashName: "/superpowers-writing-plans",
    fields: [
      { key: "goal", label: "目标", type: "textarea", required: true },
      { key: "scope", label: "涉及模块/文件", type: "text", placeholder: "可输入路径或 @ 引用" },
    ],
    buildPrompt: (v) => [
      v.goal && `目标：${v.goal}`,
      v.scope && `涉及范围：${v.scope}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "debugging", label: "系统调试", icon: "Bug",
    slashName: "/superpowers-systematic-debugging",
    fields: [
      { key: "symptom", label: "错误现象", type: "textarea", required: true },
      { key: "repro", label: "复现步骤", type: "textarea" },
      { key: "expected", label: "期望行为", type: "text" },
    ],
    buildPrompt: (v) => [
      v.symptom && `错误现象：${v.symptom}`,
      v.repro && `复现步骤：${v.repro}`,
      v.expected && `期望行为：${v.expected}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "tdd", label: "TDD 开发", icon: "FlaskConical",
    slashName: "/superpowers-test-driven-development",
    fields: [
      { key: "feature", label: "要实现的功能", type: "textarea", required: true },
      { key: "criteria", label: "验收标准", type: "textarea" },
    ],
    buildPrompt: (v) => [
      v.feature && `要实现：${v.feature}`,
      v.criteria && `验收标准：${v.criteria}`,
    ].filter(Boolean).join("\n"),
  },
  // ...后四个技能见 Step 3 续
];
```

Step 3 续（追加到 `QUICK_SKILLS` 数组，替换 `// ...后四个技能见 Step 3 续` 注释）：

```typescript
  {
    id: "draw", label: "绘图", icon: "Image",
    slashName: "/draw",
    fields: [
      { key: "desc", label: "画面描述", type: "textarea", required: true },
      { key: "style", label: "风格", type: "combobox",
        options: ["写实", "动漫", "水彩", "油画", "赛博朋克", "扁平插画"] },
      { key: "ratio", label: "尺寸比例", type: "combobox",
        options: ["1:1", "16:9", "9:16", "4:3"] },
      { key: "model", label: "模型", type: "combobox",
        options: ["gpt-image-2", "gemini-3-pro-image-preview"] },
    ],
    buildPrompt: (v) => {
      const parts = [v.desc];
      if (v.style) parts.push(`风格：${v.style}`);
      if (v.ratio) parts.push(`比例：${v.ratio}`);
      if (v.model) parts.push(`模型：${v.model}`);
      return parts.filter(Boolean).join("，");
    },
  },
  {
    id: "diagram", label: "画技术图", icon: "Network",
    slashName: "/aib-diagram-design",
    fields: [
      { key: "content", label: "要表达的内容", type: "textarea", required: true },
      { key: "kind", label: "图类型", type: "combobox",
        options: ["架构图", "流程图", "时序图", "状态机", "ER图", "时间轴", "泳道", "象限"] },
    ],
    buildPrompt: (v) => [
      v.content && `要画：${v.content}`,
      v.kind && `图类型：${v.kind}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "deep-search", label: "深度搜索", icon: "Search",
    slashName: "/aib-deep-search",
    fields: [
      { key: "topic", label: "搜索主题", type: "textarea", required: true },
      { key: "depth", label: "深度", type: "combobox",
        options: ["快速", "标准", "深度递归"] },
    ],
    buildPrompt: (v) => [
      v.topic && `搜索：${v.topic}`,
      v.depth && `深度：${v.depth}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "review", label: "代码评审", icon: "ScanSearch",
    slashName: "/gstack-review",
    fields: [
      { key: "base", label: "基础分支", type: "combobox", optionsSource: "branches" },
      { key: "focus", label: "关注点", type: "textarea" },
    ],
    buildPrompt: (v) => [
      v.base && `对比基础分支：${v.base}`,
      v.focus && `重点关注：${v.focus}`,
    ].filter(Boolean).join("\n"),
  },
```

- [ ] **Step 4: 运行验证通过**

Run: `pnpm test quick-skills`
Expected: PASS（全部用例通过）

- [ ] **Step 5: 提交**

```bash
git add src/config/quickSkills.ts src/test/quick-skills.test.ts
git commit -m "feat(new-task): 新增快捷技能配置表与提示词拼装"
```

---

### Task 2: ComboBox（可下拉可输入）

**Files:**
- Create: `src/components/new-task/ComboBox.tsx`
- Modify: `src/styles/task.ts`（追加 combobox 样式）
- Test: `src/test/combobox.test.tsx`

**Interfaces:**
- Consumes: `@radix-ui/react-popover`
- Produces:
  - `interface ComboBoxProps { value: string; options: string[]; placeholder?: string; onChange: (v: string) => void }`
  - `function ComboBox(props: ComboBoxProps): JSX.Element` — 输入框始终可编辑；聚焦/点箭头展开候选；选项点选调 `onChange`；输入框 onChange 也调 `onChange`（自由输入）；候选按当前输入做子串过滤但不限制提交值。

- [ ] **Step 1: 写失败测试**

```tsx
// src/test/combobox.test.tsx
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ComboBox } from "../components/new-task/ComboBox";

describe("ComboBox", () => {
  it("聚焦后展示预置选项", () => {
    render(<ComboBox value="" options={["写实", "动漫"]} onChange={vi.fn()} />);
    fireEvent.focus(screen.getByRole("textbox"));
    expect(screen.getByText("写实")).toBeTruthy();
    expect(screen.getByText("动漫")).toBeTruthy();
  });

  it("点选选项回填值", () => {
    const onChange = vi.fn();
    render(<ComboBox value="" options={["写实", "动漫"]} onChange={onChange} />);
    fireEvent.focus(screen.getByRole("textbox"));
    fireEvent.mouseDown(screen.getByText("动漫"));
    expect(onChange).toHaveBeenCalledWith("动漫");
  });

  it("自由输入非候选值照常上报，不被清除", () => {
    const onChange = vi.fn();
    render(<ComboBox value="" options={["写实"]} onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "蒸汽朋克" } });
    expect(onChange).toHaveBeenCalledWith("蒸汽朋克");
  });
});
```

- [ ] **Step 2: 运行验证失败**

Run: `pnpm test combobox`
Expected: FAIL（`ComboBox` 不存在）

- [ ] **Step 3: 写实现**

```tsx
// src/components/new-task/ComboBox.tsx
import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import s from "../../styles";

export interface ComboBoxProps {
  value: string;
  options: string[];
  placeholder?: string;
  onChange: (v: string) => void;
}

export function ComboBox({ value, options, placeholder, onChange }: ComboBoxProps) {
  const [open, setOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.toLowerCase().includes(q));
  }, [options, value]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div style={s.comboBoxWrap}>
        <input
          style={s.comboBoxInput}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setOpen(true)}
        />
        <Popover.Anchor />
        <Popover.Trigger asChild>
          <button type="button" style={s.comboBoxArrow} tabIndex={-1} aria-label="展开选项">
            <ChevronDown size={14} />
          </button>
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Content
          style={s.comboBoxList}
          sideOffset={4}
          align="start"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {filtered.length === 0 ? (
            <div style={s.comboBoxEmpty}>无匹配，可直接输入</div>
          ) : (
            filtered.map((o) => (
              <div
                key={o}
                style={s.comboBoxOption}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(o);
                  setOpen(false);
                }}
              >
                {o}
              </div>
            ))
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
```

样式追加到 `src/styles/task.ts`（行为约束：输入框占满宽、箭头按钮叠加在右侧、下拉列表与现有 popover 风格一致，用 `var(--*)` 主题变量；具体数值参照 `SkillSelector` 的 `content/item` 样式）。

- [ ] **Step 4: 运行验证通过**

Run: `pnpm test combobox`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/components/new-task/ComboBox.tsx src/styles/task.ts src/test/combobox.test.tsx
git commit -m "feat(new-task): 新增可下拉可输入 ComboBox 组件"
```

---

### Task 3: PromptEditor 增加 insertText

**Files:**
- Modify: `src/components/new-task/PromptEditor.tsx`（`PromptEditorHandle` 接口 + `usePromptEditor` 实现）

**Interfaces:**
- Consumes: 现有 `editorRef`、`insertSkill` 的末尾追加策略
- Produces: `PromptEditorHandle.insertText: (text: string) => void` — 把任意多行文本插入编辑器（光标在编辑器内则就地，否则末尾追加），并派发 `input` 事件驱动 isEmpty 更新。

- [ ] **Step 1: 接口加方法**

在 `export interface PromptEditorHandle` 中，`insertSkill` 之后追加一行：

```typescript
  insertText: (text: string) => void;
```

- [ ] **Step 2: 实现 insertText**

在 `usePromptEditor` 的 `handle` 对象里，`insertSkill` 之后追加（复用其插入光标逻辑，但插入纯文本节点，文本含换行需逐段处理）：

```typescript
    insertText: (text: string) => {
      const editor = editorRef.current;
      if (!editor || !text) return;
      editor.focus();
      const sel = window.getSelection();
      let range: Range;
      if (sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer)) {
        range = sel.getRangeAt(0);
        range.deleteContents();
      } else {
        range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      // 多行文本：用 <br> 分隔保留换行（contenteditable 中 \n 不换行）
      const frag = document.createDocumentFragment();
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (i > 0) frag.appendChild(document.createElement("br"));
        frag.appendChild(document.createTextNode(line));
      });
      const lastNode = frag.lastChild;
      range.insertNode(frag);
      if (lastNode) {
        const after = document.createRange();
        after.setStartAfter(lastNode);
        after.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(after);
      }
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
```

- [ ] **Step 3: 构建验证**

Run: `pnpm build`
Expected: tsc 无类型错误（`PromptEditorHandle` 新方法被实现）

- [ ] **Step 4: 提交**

```bash
git add src/components/new-task/PromptEditor.tsx
git commit -m "feat(new-task): PromptEditor 支持插入多行文本"
```

---

### Task 4: QuickSkillDialog（参数弹窗 + 实时预览）

**Files:**
- Create: `src/components/new-task/QuickSkillDialog.tsx`
- Modify: `src/styles/task.ts`（追加 dialog 样式）
- Test: `src/test/quick-skill-dialog.test.tsx`

**Interfaces:**
- Consumes: `QuickSkill`/`buildFullPrompt`（Task 1）、`ComboBox`（Task 2）、`git_list_branches`（现有命令，返回 `{ name; current; remote: string|null }[]`）
- Produces:
  - `interface QuickSkillDialogProps { skill: QuickSkill; projectPath: string; onSubmit: (fullPrompt: string) => void; onClose: () => void; optimize?: (raw: string) => Promise<string> }`
  - `function QuickSkillDialog(props): JSX.Element` — 本任务不接 optimize（Task 7 接入），先渲染字段 + 实时预览 + 「填入任务」。

**说明：** 本任务先实现字段渲染、动态分支加载、实时预览、必填校验、填入。`optimize` 为可选 prop，本任务留按钮占位但禁用，Task 7 接通。

- [ ] **Step 1: 写失败测试**

```tsx
// src/test/quick-skill-dialog.test.tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QuickSkillDialog } from "../components/new-task/QuickSkillDialog";
import { QUICK_SKILLS } from "../config/quickSkills";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

const brainstorm = QUICK_SKILLS.find((s) => s.id === "brainstorm")!;

describe("QuickSkillDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("渲染所有字段标签", () => {
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("想解决的问题/想法")).toBeTruthy();
    expect(screen.getByText("约束条件")).toBeTruthy();
  });

  it("必填未填时填入按钮禁用，填后启用", () => {
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    const btn = screen.getByText("填入任务") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("想解决的问题/想法"), { target: { value: "做个工具" } });
    expect(btn.disabled).toBe(false);
  });

  it("填入回调收到含 slashName 的完整提示词", () => {
    const onSubmit = vi.fn();
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={onSubmit} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("想解决的问题/想法"), { target: { value: "做个工具" } });
    fireEvent.click(screen.getByText("填入任务"));
    const arg = onSubmit.mock.calls[0][0] as string;
    expect(arg).toContain("做个工具");
    expect(arg.trim().endsWith("/superpowers-brainstorming")).toBe(true);
  });
});
```

- [ ] **Step 2: 运行验证失败**

Run: `pnpm test quick-skill-dialog`
Expected: FAIL（组件不存在）

- [ ] **Step 3: 写实现**

```tsx
// src/components/new-task/QuickSkillDialog.tsx
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Sparkles } from "lucide-react";
import type { QuickSkill } from "../../config/quickSkills";
import { buildFullPrompt } from "../../config/quickSkills";
import { ComboBox } from "./ComboBox";
import s from "../../styles";

interface GitBranchInfo { name: string; current: boolean; remote: string | null }

export interface QuickSkillDialogProps {
  skill: QuickSkill;
  projectPath: string;
  onSubmit: (fullPrompt: string) => void;
  onClose: () => void;
  optimize?: (raw: string) => Promise<string>;
}

export function QuickSkillDialog({ skill, projectPath, onSubmit, onClose, optimize }: QuickSkillDialogProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<string[]>([]);
  const [optimizing, setOptimizing] = useState(false);
  const [override, setOverride] = useState<string | null>(null); // 优化后覆盖预览正文

  // 动态分支字段加载（失败留空，仍可自由输入）
  useEffect(() => {
    if (!skill.fields.some((f) => f.optionsSource === "branches") || !projectPath) return;
    invoke<GitBranchInfo[]>("git_list_branches", { projectPath })
      .then((list) => setBranches(list.filter((b) => b.remote === null).map((b) => b.name)))
      .catch(() => setBranches([]));
  }, [skill, projectPath]);

  const body = useMemo(() => skill.buildPrompt(values).trim(), [skill, values]);
  const previewBody = override ?? body;
  const fullPrompt = previewBody ? `${previewBody}\n\n${skill.slashName}` : "";
  const canSubmit = skill.fields.every((f) => !f.required || (values[f.key] ?? "").trim());

  function setField(key: string, v: string) {
    setOverride(null); // 用户改字段则丢弃旧的优化结果
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  async function handleOptimize() {
    if (!optimize || !body || optimizing) return;
    setOptimizing(true);
    try {
      const optimized = await optimize(body);
      if (optimized.trim()) setOverride(optimized.trim());
    } finally {
      setOptimizing(false);
    }
  }

  function handleSubmit() {
    const out = override ? `${override}\n\n${skill.slashName}` : buildFullPrompt(skill, values);
    if (out) onSubmit(out);
  }

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === e.currentTarget) onClose();
  }

  return (
    <div style={s.modalOverlay} onClick={handleOverlayClick}>
      <div style={s.quickSkillDialogBox}>
        <div style={s.quickSkillDialogTitle}>{skill.label}</div>
        {skill.fields.map((f) => {
          const opts = f.optionsSource === "branches" ? branches : (f.options ?? []);
          return (
            <div key={f.key} style={s.quickSkillField}>
              <label htmlFor={`qs-${f.key}`} style={s.quickSkillLabel}>
                {f.label}{f.required && " *"}
              </label>
              {f.type === "textarea" ? (
                <textarea id={`qs-${f.key}`} style={s.quickSkillTextarea}
                  value={values[f.key] ?? ""} placeholder={f.placeholder}
                  onChange={(e) => setField(f.key, e.target.value)} />
              ) : f.type === "combobox" ? (
                <ComboBox value={values[f.key] ?? ""} options={opts}
                  placeholder={f.placeholder} onChange={(v) => setField(f.key, v)} />
              ) : (
                <input id={`qs-${f.key}`} style={s.quickSkillInput}
                  value={values[f.key] ?? ""} placeholder={f.placeholder}
                  onChange={(e) => setField(f.key, e.target.value)} />
              )}
            </div>
          );
        })}

        <div style={s.quickSkillPreviewHeader}>
          <span>最终提示词预览</span>
          <button type="button" style={s.quickSkillOptimizeBtn}
            disabled={!optimize || !body || optimizing}
            onClick={handleOptimize}>
            <Sparkles size={12} /> {optimizing ? "优化中…" : "优化提示词"}
          </button>
        </div>
        <pre style={s.quickSkillPreview}>{fullPrompt || "（填写上方字段后生成）"}</pre>

        <div style={s.quickSkillActions}>
          <button type="button" style={s.quickSkillSubmitBtn}
            disabled={!canSubmit} onClick={handleSubmit}>填入任务</button>
        </div>
      </div>
    </div>
  );
}
```

样式追加到 `src/styles/task.ts`（沿用 `modalOverlay` + 卡片风格，预览区用等宽、深底；具体数值参照现有 dialog 样式与主题变量）。

- [ ] **Step 4: 运行验证通过**

Run: `pnpm test quick-skill-dialog`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/components/new-task/QuickSkillDialog.tsx src/styles/task.ts src/test/quick-skill-dialog.test.tsx
git commit -m "feat(new-task): 新增快捷技能参数弹窗与实时预览"
```

---

### Task 5: QuickSkillBar + 挂载到 NewTaskView

**Files:**
- Create: `src/components/new-task/QuickSkillBar.tsx`
- Modify: `src/components/NewTaskView.tsx`、`src/styles/task.ts`

**Interfaces:**
- Consumes: `QUICK_SKILLS`（Task 1）、`QuickSkillDialog`（Task 4）、`editorHandle.insertText`（Task 3）、现有 `AgentType`
- Produces:
  - `interface QuickSkillBarProps { agent: AgentType; projectPath: string; onPickPrompt: (fullPrompt: string) => void; optimize?: (raw: string) => Promise<string> }`
  - `function QuickSkillBar(props): JSX.Element | null` — 渲染横排 chip；点击设 `activeSkill` 打开弹窗；弹窗 onSubmit 调 `onPickPrompt`。codex 时返回 `null`。

- [ ] **Step 1: 写 QuickSkillBar 实现**

```tsx
// src/components/new-task/QuickSkillBar.tsx
import { useState } from "react";
import * as Icons from "lucide-react";
import type { AgentType } from "../../types";
import { QUICK_SKILLS, type QuickSkill } from "../../config/quickSkills";
import { QuickSkillDialog } from "./QuickSkillDialog";
import s from "../../styles";

export interface QuickSkillBarProps {
  agent: AgentType;
  projectPath: string;
  onPickPrompt: (fullPrompt: string) => void;
  optimize?: (raw: string) => Promise<string>;
}

export function QuickSkillBar({ agent, projectPath, onPickPrompt, optimize }: QuickSkillBarProps) {
  const [active, setActive] = useState<QuickSkill | null>(null);

  if (agent === "codex") return null;
  const visible = QUICK_SKILLS.filter((sk) => !sk.agentFilter || sk.agentFilter.includes(agent));

  return (
    <div style={s.quickSkillBar}>
      {visible.map((sk) => {
        const Icon = (Icons as Record<string, Icons.LucideIcon>)[sk.icon] ?? Icons.Sparkles;
        return (
          <button key={sk.id} type="button" style={s.quickSkillChip} onClick={() => setActive(sk)}>
            <Icon size={13} /> {sk.label}
          </button>
        );
      })}
      {active && (
        <QuickSkillDialog
          skill={active}
          projectPath={projectPath}
          optimize={optimize}
          onSubmit={(p) => { onPickPrompt(p); setActive(null); }}
          onClose={() => setActive(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 2: 挂载到 NewTaskView**

在标题区与 compose card 之间插入（`projectPath` 用 `project.path`，`agent` 用现有 state）。`optimize` 留空，Task 7 接入：

```tsx
<QuickSkillBar
  agent={agent}
  projectPath={project.path}
  onPickPrompt={(prompt) => { editorHandle.insertText(prompt); setIsEmpty(false); }}
/>
```

并在文件顶部 import：`import { QuickSkillBar } from "./new-task/QuickSkillBar";`

- [ ] **Step 3: 构建验证**

Run: `pnpm build`
Expected: tsc 无错误；手动启动 `pnpm tauri dev` 可见 chip 排（验证步骤，非自动）

- [ ] **Step 4: 提交**

```bash
git add src/components/new-task/QuickSkillBar.tsx src/components/NewTaskView.tsx src/styles/task.ts
git commit -m "feat(new-task): 新增快捷技能 chip 栏并挂载到新建任务界面"
```

---

### Task 6: 后端 optimize_prompt 命令

**Files:**
- Modify: `src-tauri/src/agent_assist.rs`（新命令 + 一个清洗辅助 + 单测）
- Modify: `src-tauri/src/lib.rs`（注册命令）

**Interfaces:**
- Consumes: `validate_project_path_for_naming`、`truncate_prompt`、`agent_assist_http::{read_claude_credentials, call_haiku_messages}`、`NAMING_TIMEOUT`（均现有）
- Produces:
  - `#[tauri::command] pub async fn optimize_prompt(project_path: String, raw_prompt: String) -> Result<String, String>`
  - `fn clean_optimized(raw: &str) -> String` — 去首尾空白、剥离可能的 ```` ``` ```` 代码围栏

**说明：** 优化是可选增强，凭证缺失直接返回 `Err`（前端 toast，不兜底 codex —— 与命名不同，避免为优化拉起子进程）。

- [ ] **Step 1: 写失败测试（清洗函数）**

在 `agent_assist.rs` 的 `#[cfg(test)] mod tests` 中追加：

```rust
#[test]
fn clean_optimized_strips_code_fence() {
    assert_eq!(clean_optimized("```\n你好\n```"), "你好");
    assert_eq!(clean_optimized("  正文  "), "正文");
    assert_eq!(clean_optimized("```text\nA\nB\n```"), "A\nB");
}
```

- [ ] **Step 2: 运行验证失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml clean_optimized`
Expected: FAIL（`clean_optimized` 未定义）

- [ ] **Step 3: 写实现**

在 `agent_assist.rs` 顶部常量区追加优化指令模板与 token 上限：

```rust
const OPTIMIZE_INSTRUCTION: &str = "你是提示词优化助手。请把下面用户提供的任务草稿整理润色成一段清晰、结构化、可直接交给编码助手执行的中文任务提示词。要求：保留原意与全部关键信息，补全隐含上下文使其更明确，不要执行任务本身，不要添加解释或额外说明，只输出优化后的提示词正文。\n\n用户草稿：\n";
const OPTIMIZE_MAX_TOKENS: u32 = 1024;
```

新增清洗函数与命令：

```rust
fn clean_optimized(raw: &str) -> String {
    let t = raw.trim();
    let lines: Vec<&str> = t.lines().collect();
    if lines.len() >= 2 && lines[0].trim_start().starts_with("```") && lines[lines.len() - 1].trim() == "```" {
        return lines[1..lines.len() - 1].join("\n").trim().to_string();
    }
    t.to_string()
}

#[tauri::command]
pub async fn optimize_prompt(
    project_path: String,
    raw_prompt: String,
) -> Result<String, String> {
    let p = project_path.clone();
    tokio::task::spawn_blocking(move || validate_project_path_for_naming(&p))
        .await
        .map_err(|e| format!("project_path 校验线程错误: {}", e))??;

    let truncated = truncate_prompt(raw_prompt);
    if truncated.trim().is_empty() {
        return Err("提示词为空，无需优化".into());
    }
    let full = format!("{}{}", OPTIMIZE_INSTRUCTION, truncated);

    let creds = crate::agent_assist_http::read_claude_credentials()
        .ok_or_else(|| "未配置 ANTHROPIC_API_KEY，无法优化提示词".to_string())?;
    let raw = crate::agent_assist_http::call_haiku_messages(
        &creds, &full, OPTIMIZE_MAX_TOKENS, NAMING_TIMEOUT,
    ).await?;
    let cleaned = clean_optimized(&raw);
    if cleaned.is_empty() {
        return Err("优化返回空内容".into());
    }
    Ok(cleaned)
}
```

- [ ] **Step 4: 注册命令**

在 `src-tauri/src/lib.rs` 的 `invoke_handler!`（含 `generate_task_name` 那一处）追加：

```rust
            agent_assist::optimize_prompt,
```

- [ ] **Step 5: 运行验证通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml clean_optimized`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/agent_assist.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 新增 optimize_prompt 命令复用 haiku 优化提示词"
```

---

### Task 7: 前端接通 optimize（含失败 toast）

**Files:**
- Modify: `src/components/NewTaskView.tsx`

**Interfaces:**
- Consumes: 后端 `optimize_prompt`（Task 6）、`useToast().showToast`（现有，签名 `(message, type?) => void`）、`QuickSkillBar` 的 `optimize` prop（Task 5）
- Produces: 给 `QuickSkillBar` 传入 `optimize` 回调

- [ ] **Step 1: 在 NewTaskView 定义 optimize 回调**

确认顶部已有 `import { invoke } from "@tauri-apps/api/core";`（NewTaskView 已用 invoke）。NewTaskView 内取 toast：若已有 `showToast` 则复用，否则从 `useToast()` 解构。定义回调：

```tsx
const handleOptimize = useCallback(
  async (raw: string): Promise<string> => {
    try {
      return await invoke<string>("optimize_prompt", { projectPath: project.path, rawPrompt: raw });
    } catch (e) {
      showToast(`优化失败：${String(e)}`, "error");
      return raw; // 失败回落原文，弹窗据此判断不覆盖预览（返回值 === 入参时 override 不变）
    }
  },
  [project.path, showToast],
);
```

> 注：QuickSkillDialog 的 `handleOptimize` 只在 `optimized.trim()` 非空且与原 body 不同的语义下覆盖；失败回落原文时，`setOverride(optimized.trim())` 会用原文覆盖（无害，等同未优化）。如需严格"失败不改预览"，可在 dialog 内比较 `optimized !== body` 后再 setOverride —— 实现时按此加一行判断。

- [ ] **Step 2: 把回调传给 QuickSkillBar**

更新 Task 5 挂载处：

```tsx
<QuickSkillBar
  agent={agent}
  projectPath={project.path}
  optimize={handleOptimize}
  onPickPrompt={(prompt) => { editorHandle.insertText(prompt); setIsEmpty(false); }}
/>
```

- [ ] **Step 3: dialog 内严格化失败处理**

修改 `QuickSkillDialog.handleOptimize`，仅当结果与原文不同才覆盖：

```tsx
    const optimized = await optimize(body);
    const trimmed = optimized.trim();
    if (trimmed && trimmed !== body) setOverride(trimmed);
```

- [ ] **Step 4: 构建 + 全量测试**

Run: `pnpm build && pnpm test`
Expected: tsc 无错误；全部测试 PASS

- [ ] **Step 5: 提交**

```bash
git add src/components/NewTaskView.tsx src/components/new-task/QuickSkillDialog.tsx
git commit -m "feat(new-task): 接通 haiku 优化提示词与失败提示"
```

---

### Task 8: CHANGELOG

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1: 追加条目**

在 CHANGELOG `# Changelog` 标题下方第一行插入（沿用现有扁平 `- ` 列表格式，置于列表顶部）：

```markdown
- feat(new-task): 新建任务界面顶部新增快捷技能标签（头脑风暴/写计划/系统调试/TDD/绘图/画技术图/深度搜索/代码评审）——点击弹窗收集结构化参数，自动拼装含技能引用的提示词填入输入框；下拉项均支持自由输入，基础分支动态探测；可选用 haiku 一键优化提示词。
```

- [ ] **Step 2: 提交**

```bash
git add CHANGELOG.md
git commit -m "docs: CHANGELOG 记录快捷技能标签功能"
```

---

## 依赖关系

```
Task 1 (配置) ─┬─→ Task 4 (弹窗) ─→ Task 5 (chip栏+挂载) ─→ Task 7 (接优化)
Task 2 (ComboBox) ─┘                          ↑                    ↑
Task 3 (insertText) ──────────────────────────┘                    │
Task 6 (后端optimize) ─────────────────────────────────────────────┘
Task 8 (CHANGELOG) 最后
```

Task 1/2/3/6 彼此独立可并行；Task 4 依赖 1+2；Task 5 依赖 3+4；Task 7 依赖 5+6。

## Self-Review

**1. Spec 覆盖：** 八技能配置（Task 1，spec §5）✓；布局 A chip 栏（Task 5，spec §6）✓；布局 B 弹窗+实时预览（Task 4，spec §6）✓；combobox 预置+自由输入（Task 2，spec §2）✓；基础分支动态探测（Task 4 useEffect，spec §2/§3）✓；后端 optimize_prompt 复用 haiku（Task 6，spec §7）✓；可选优化按钮+失败不阻断（Task 4/7，spec §2/§8）✓；codex 隐藏（Task 5，spec §8）✓；填入复用编辑器（Task 3/5，spec §6）✓；测试（Task 1/2/4，spec §9）✓；CHANGELOG（Task 8，spec §10）✓；不重构 LaunchModeSelector / 不引入新依赖（全程，spec §10）✓。无遗漏。

**2. 占位符扫描：** 各 code step 均含完整代码；无 TBD/TODO/"类似 Task N"。Task 4 样式与 Task 2 样式以"参照现有 X 样式 + 主题变量"描述（属样式数值，非行为，锁行为不锁像素值，符合实现层检查）。

**3. 类型一致性：** `QuickSkill`/`QuickSkillField`/`buildFullPrompt`（Task 1）→ Task 4/5 引用一致；`ComboBoxProps {value, options, placeholder?, onChange}`（Task 2）→ Task 4 调用一致；`insertText(text)`（Task 3）→ Task 5 调用一致；`optimize_prompt(projectPath, rawPrompt)` 后端 snake_case 参数经 Tauri 自动映射前端 camelCase `{ projectPath, rawPrompt }`（Task 6/7 一致）；`GitBranchInfo {name, current, remote}` 与现有定义一致；`showToast(msg, type)` 签名一致；`s` 默认导出与现有 `import s from "../styles"` 一致。

**4. 实现层检查（锁行为不锁实现）：** 测试代码块 = 行为契约（写死 ✓）；组件实现代码块给出具体实现，但关键行为（自由输入不被清除、失败不覆盖预览、必填禁用、codex 隐藏、分支失败留空）均有测试或显式判断锁定；样式数值留给实现者按主题填充。优化指令文案为产品行为的一部分，写死合理。

## 范围边界（YAGNI）

- 不重构 `LaunchModeSelector`（ComboBox 独立实现）。
- 不做标签自定义/增删（内置固定清单）。
- 不引入新依赖。
- 不改 Task 数据结构与文件存储 schema。
