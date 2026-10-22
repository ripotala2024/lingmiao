import type { AgentType } from "../types";

export interface QuickSkillField {
  /** 模板里这一行的前缀，同时是气泡提示里的字段名 */
  label: string;
  required?: boolean;
  /** 模板里预填的推荐值（下拉类字段给个常用默认，用户就地改） */
  defaultValue?: string;
  /** 气泡提示里对该字段的补充说明 */
  hint?: string;
  /** 候选值，仅用于气泡提示展示——模板是纯文本，不做下拉控件 */
  options?: string[];
}

export interface QuickSkill {
  id: string;
  label: string;
  icon: string;
  slashName: string;
  fields: QuickSkillField[];
  agentFilter?: AgentType[];
}

/** aib 智能路由入口。开启时作为 prompt 唯一的 slash 头，由它语义判定目标技能与 Tier。 */
export const AUTO_ROUTE_SLASH = "/aib:go";

/**
 * 提交前按需给提示词加上智能路由头。
 *
 * 三种情况不加，避免头部打架或产出无意义的空路由：
 * - 未开启智能路由
 * - 正文为空（只带图片/附件时加个孤立 `/aib:go` 没有意义）
 * - 正文已经以 slash 命令开头（用户从技能下拉里明确挑了技能，显式选择优先于自动路由；
 *   已是 `/aib:go` 时同样跳过，防重复）
 */
export function withAutoRoutePrefix(text: string, enabled: boolean): string {
  if (!enabled) return text;
  const trimmed = text.trimStart();
  if (!trimmed) return text;
  if (trimmed.startsWith("/")) return text;
  return `${AUTO_ROUTE_SLASH}\n\n${text}`;
}

/**
 * 剥掉开头的智能路由头，取出真实正文。
 *
 * 用途：badge 让 `/aib:go` 直接进入输入区，`serialize()` 会把它还原成头部，
 * 于是「只勾了开关但没打字」序列化出来也非空。空输入判定、planSuffix 判定
 * 都必须看剥掉头部后的正文，否则空任务能被提交出去。
 */
export function stripAutoRoutePrefix(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(AUTO_ROUTE_SLASH)) return text.trim();
  // 必须是完整的一段：技能头同样以 `/aib:` 开头，裸 startsWith 会把未来的
  // `/aib:go-deep` 腰斩成 `-deep`。后面只能跟空白或字符串结束。
  const rest = trimmed.slice(AUTO_ROUTE_SLASH.length);
  if (rest && !/^\s/.test(rest)) return text.trim();
  return rest.trim();
}

/**
 * 拆出首行的 slash 头（技能或路由）与正文。
 *
 * 只认「独占一行、不含空格」的首行——`/draw 橘猫` 这种混排整体算正文，
 * 免得把用户自己写的一行提示词腰斩。用于「优化提示词」时保住技能头不被改写。
 */
export function splitSkillHead(text: string): { head: string; body: string } {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return { head: "", body: trimmed };
  const nl = trimmed.indexOf("\n");
  const first = (nl === -1 ? trimmed : trimmed.slice(0, nl)).trim();
  if (first.includes(" ")) return { head: "", body: trimmed };
  return { head: first, body: nl === -1 ? "" : trimmed.slice(nl).trim() };
}

/**
 * 点击 chip 后直接写进编辑区的模板正文：一行一个字段。
 *
 * 模板就是最终提示词的骨架——用户就地补内容、删掉用不上的行，
 * 不再经过二次表单（填完还要在预览里确认一遍，多一次心智负担）。
 */
export function buildSkillTemplate(skill: QuickSkill): string {
  return skill.fields.map((f) => `${f.label}：${f.defaultValue ?? ""}`).join("\n");
}

export const QUICK_SKILLS: QuickSkill[] = [
  {
    id: "brainstorm",
    label: "头脑风暴",
    icon: "Lightbulb",
    slashName: "/aib:superpowers-brainstorming",
    fields: [
      { label: "想解决的问题/想法", required: true, hint: "一句话说清想做什么" },
      { label: "约束条件", hint: "时间、技术栈、不能动的部分" },
      { label: "成功标准", hint: "怎样算做成了" },
    ],
  },
  {
    id: "writing-plans",
    label: "写计划",
    icon: "ListChecks",
    slashName: "/aib:superpowers-writing-plans",
    fields: [
      { label: "目标", required: true, hint: "这次要达成什么" },
      { label: "涉及模块/文件", hint: "可用 @ 引用具体文件" },
    ],
  },
  {
    id: "debugging",
    label: "系统调试",
    icon: "Bug",
    slashName: "/aib:superpowers-systematic-debugging",
    fields: [
      { label: "错误现象", required: true, hint: "报错信息原文最好" },
      { label: "复现步骤", hint: "从哪一步开始能稳定复现" },
      { label: "期望行为", hint: "正常应该是什么样" },
    ],
  },
  {
    id: "tdd",
    label: "TDD 开发",
    icon: "FlaskConical",
    slashName: "/aib:superpowers-test-driven-development",
    fields: [
      { label: "要实现的功能", required: true },
      { label: "验收标准", hint: "测试要覆盖的边界条件" },
    ],
  },
  {
    id: "draw",
    label: "绘图",
    icon: "Image",
    slashName: "/aib:draw",
    fields: [
      { label: "画面描述", required: true, hint: "主体 + 场景 + 氛围" },
      {
        label: "风格",
        defaultValue: "写实",
        options: ["写实", "动漫", "水彩", "油画", "赛博朋克", "扁平插画"],
      },
      { label: "尺寸比例", defaultValue: "1:1", options: ["1:1", "16:9", "9:16", "4:3"] },
      {
        label: "模型",
        defaultValue: "gpt-image-2",
        options: ["gpt-image-2", "gemini-3-pro-image-preview"],
      },
    ],
  },
  {
    id: "diagram",
    label: "画技术图",
    icon: "Network",
    slashName: "/aib:aib-diagram-design",
    fields: [
      { label: "要表达的内容", required: true },
      {
        label: "图类型",
        defaultValue: "架构图",
        options: ["架构图", "流程图", "时序图", "状态机", "ER图", "时间轴", "泳道", "象限"],
      },
    ],
  },
  {
    id: "deep-search",
    label: "深度搜索",
    icon: "Search",
    slashName: "/aib:aib-deep-search",
    fields: [
      { label: "搜索主题", required: true },
      { label: "深度", defaultValue: "标准", options: ["快速", "标准", "深度递归"] },
    ],
  },
  {
    id: "review",
    label: "代码评审",
    icon: "ScanSearch",
    slashName: "/aib:gstack-review",
    fields: [
      { label: "对比基础分支", required: true, defaultValue: "main", hint: "本地分支名" },
      { label: "关注点", hint: "想重点看的风险，如并发、权限" },
    ],
  },
];
