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
  /** 下拉框的默认推荐值（静态字段直接用；branches 字段作为分支加载失败时的兜底） */
  defaultValue?: string;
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
  // 命令/技能在前，正文在后
  return `${skill.slashName}\n\n${body}`;
}

export const QUICK_SKILLS: QuickSkill[] = [
  {
    id: "brainstorm",
    label: "头脑风暴",
    icon: "Lightbulb",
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
    id: "writing-plans",
    label: "写计划",
    icon: "ListChecks",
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
    id: "debugging",
    label: "系统调试",
    icon: "Bug",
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
    id: "tdd",
    label: "TDD 开发",
    icon: "FlaskConical",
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
  {
    id: "draw",
    label: "绘图",
    icon: "Image",
    slashName: "/draw",
    fields: [
      { key: "desc", label: "画面描述", type: "textarea", required: true },
      { key: "style", label: "风格", type: "combobox",
        options: ["写实", "动漫", "水彩", "油画", "赛博朋克", "扁平插画"], defaultValue: "写实" },
      { key: "ratio", label: "尺寸比例", type: "combobox",
        options: ["1:1", "16:9", "9:16", "4:3"], defaultValue: "1:1" },
      { key: "model", label: "模型", type: "combobox",
        options: ["gpt-image-2", "gemini-3-pro-image-preview"], defaultValue: "gpt-image-2" },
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
    id: "diagram",
    label: "画技术图",
    icon: "Network",
    slashName: "/aib-diagram-design",
    fields: [
      { key: "content", label: "要表达的内容", type: "textarea", required: true },
      { key: "kind", label: "图类型", type: "combobox",
        options: ["架构图", "流程图", "时序图", "状态机", "ER图", "时间轴", "泳道", "象限"], defaultValue: "架构图" },
    ],
    buildPrompt: (v) => [
      v.content && `要画：${v.content}`,
      v.kind && `图类型：${v.kind}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "deep-search",
    label: "深度搜索",
    icon: "Search",
    slashName: "/aib-deep-search",
    fields: [
      { key: "topic", label: "搜索主题", type: "textarea", required: true },
      { key: "depth", label: "深度", type: "combobox",
        options: ["快速", "标准", "深度递归"], defaultValue: "标准" },
    ],
    buildPrompt: (v) => [
      v.topic && `搜索：${v.topic}`,
      v.depth && `深度：${v.depth}`,
    ].filter(Boolean).join("\n"),
  },
  {
    id: "review",
    label: "代码评审",
    icon: "ScanSearch",
    slashName: "/gstack-review",
    fields: [
      { key: "base", label: "基础分支", type: "combobox", optionsSource: "branches", required: true },
      { key: "focus", label: "关注点", type: "textarea" },
    ],
    buildPrompt: (v) => [
      v.base && `对比基础分支：${v.base}`,
      v.focus && `重点关注：${v.focus}`,
    ].filter(Boolean).join("\n"),
  },
];
