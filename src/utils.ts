import type { AgentType, ClaudeSkillInfo, Task, TaskStatus } from "./types";

export const AVATAR_COLORS: [string, string][] = [
  ["#2563D6", "#1E4FA8"],
  ["#4F63D7", "#3F46A6"],
  ["#6D55D2", "#5540A8"],
  ["#7B4CC7", "#61369C"],
  ["#0891B2", "#0E6F86"],
  ["#0D9488", "#0F6B64"],
  ["#0B80C6", "#075E91"],
  ["#0A9A73", "#087354"],
  ["#5B6FD6", "#4250A8"],
  ["#12A4C7", "#0B7892"],
];

export function getAvatarGradient(name: string): [string, string] {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) & 0xffffffff;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function shortenPath(p: string) {
  return p.replace(/^\/Users\/[^/]+/, "~");
}

export function load<T>(key: string, fallback: T): T {
  try {
    const r = localStorage.getItem(key);
    return r ? JSON.parse(r) : fallback;
  } catch {
    return fallback;
  }
}
export function save<T>(key: string, val: T) {
  localStorage.setItem(key, JSON.stringify(val));
}

// ── Usage 颜色工具 ────────────────────────────────────────────────────────────

export function getUsageColor(remainingPercent: number): string {
  if (remainingPercent > 70) return "var(--usage-good)";
  if (remainingPercent >= 20) return "var(--usage-warn)";
  return "var(--usage-danger)";
}

// ── Git 状态工具 ──────────────────────────────────────────────────────────────

export function getGitStatusColor(status: string): string {
  switch (status) {
    case "A":
      return "#3fb950";
    case "D":
      return "#f85149";
    case "M":
      return "#e3b341";
    case "R":
      return "#79c0ff";
    case "?":
      return "#79c0ff";
    case "U":
      return "#f85149";
    default:
      return "var(--text-muted)";
  }
}

export function getGitStatusLabel(status: string): string {
  switch (status) {
    case "A":
      return "A";
    case "D":
      return "D";
    case "M":
      return "M";
    case "R":
      return "R";
    case "?":
      return "U";
    case "U":
      return "!";
    default:
      return status;
  }
}

// ── 文件颜色工具 ──────────────────────────────────────────────────────────────

export function getFileColor(name: string, ext?: string): string {
  const n = name.toLowerCase();
  const e = ext ?? (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

  if (n === "dockerfile" || n.startsWith("dockerfile.")) return "var(--icon-file-docker)";
  if (n === "makefile" || n === "gnumakefile" || n === "justfile")
    return "var(--icon-file-build)";
  if (n === "gemfile" || n === "rakefile") return "var(--icon-file-ruby)";
  if (n.startsWith(".git") || n.startsWith(".docker") || n === ".editorconfig" || n === ".npmrc")
    return "var(--icon-file-config)";
  if (n === ".env" || n.startsWith(".env.")) return "var(--icon-file-config)";

  switch (e) {
    case "ts":
    case "tsx":
      return "var(--icon-file-ts)";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "var(--icon-file-js)";
    case "json":
    case "jsonc":
      return "var(--icon-file-json)";
    case "rs":
      return "var(--icon-file-rust)";
    case "html":
    case "htm":
      return "var(--icon-file-html)";
    case "css":
    case "scss":
    case "sass":
      return "var(--icon-file-css)";
    case "md":
    case "mdx":
      return "var(--icon-file-md)";
    case "yaml":
    case "yml":
      return "var(--icon-file-yaml)";
    case "toml":
      return "var(--icon-file-toml)";
    case "py":
      return "var(--icon-file-python)";
    case "go":
      return "var(--icon-file-go)";
    case "sh":
    case "bash":
    case "zsh":
      return "var(--icon-file-shell)";
    case "lock":
      return "var(--icon-file-config)";
    case "svg":
      return "var(--icon-file-svg)";
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "ico":
      return "var(--icon-file-image)";
    case "wasm":
      return "var(--icon-file-wasm)";
    default:
      return "var(--icon-file-default)";
  }
}

// ── 文件类型扩展名集合 ────────────────────────────────────────────────────────

export const CODE_EXTS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "rs",
  "py",
  "go",
  "java",
  "c",
  "cpp",
  "h",
  "css",
  "html",
  "vue",
  "svelte",
  "swift",
  "kt",
]);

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

/**
 * happy 任务进入终态时降级为 claude 任务。
 *
 * happy 跑的就是 claude，transcript 已存入 claudeSessionId（updateTaskSession）。
 * 任务结束后 happy daemon 不再持有它，继续以 happy 身份显示会导致 UI 各处
 * claude/codex 二分判断把它误当 Codex（图标、标题、会话回放分支全错）。
 * 故终态时把 agent 改成 claude，后续显示/resume/回放统一走 claude 分支。
 *
 * 守门条件（缺一不转，保持 happy 不变）：
 * - 仅终态（done/failed/cancelled）转；interrupted 可恢复、活跃态运行中均不转。
 * - 必须已发现 claudeSessionId；否则转了会丢 happy 身份又无 claude session 可 resume。
 *
 * happySessionId 保留不动（仅作历史痕迹，resume 已不依赖它）。
 * 返回需要合并进 task 的增量字段；无需转换时返回 null。
 */
export function downgradeHappyOnTerminal(
  task: Pick<Task, "agent" | "claudeSessionId">,
  nextStatus: TaskStatus,
): { agent: AgentType } | null {
  if (task.agent !== "happy") return null;
  const isTerminal =
    nextStatus === "done" || nextStatus === "failed" || nextStatus === "cancelled";
  if (!isTerminal) return null;
  if (!task.claudeSessionId) return null;
  return { agent: "claude" };
}

/** handleGenerateTaskName await 完成后的并发校验快照。 */
export interface GeneratedNameGuard {
  priorName: string;
  prompt: string;
  sessionPath: string | null;
}

/**
 * 生成标题异步返回后，判断是否仍应将结果写入任务。
 * 护栏：name / prompt / sessionPath（按 agent 选 codex 或 claude）任一变化即丢弃；
 * 仅 status 变化（如 running→done）不影响写入。
 * 这是 App.tsx handleGenerateTaskName 写入前并发校验的权威实现。
 */
export function shouldApplyGeneratedName(
  current: Pick<
    Task,
    "name" | "prompt" | "agent" | "codexSessionPath" | "claudeSessionPath"
  >,
  expected: GeneratedNameGuard,
): boolean {
  if ((current.name ?? "") !== expected.priorName) return false;
  if (current.prompt !== expected.prompt) return false;
  const currentSessionPath =
    current.agent === "codex"
      ? (current.codexSessionPath ?? null)
      : (current.claudeSessionPath ?? null);
  if (currentSessionPath !== expected.sessionPath) return false;
  return true;
}

/**
 * 技能列表按来源交错排序（round-robin），避免单一来源（尤其数量庞大的 aib 插件）
 * 因字母序独占前排、把其他来源挤到列表末尾/被 slice 截断而在 UI 上“消失”。
 *
 * 分组顺序：user → project → plugin（plugin 内按命名空间 slash 前缀二次分组）。
 * 组内保持原有顺序（调用方已按 slashName 排序），随后各组轮流取一个交错输出。
 * 这样 slice(0, N) 也能覆盖到多种来源，用户第一眼即可看到全局/项目/多插件技能。
 */
export function interleaveSkillsBySource(skills: ClaudeSkillInfo[]): ClaudeSkillInfo[] {
  if (skills.length <= 1) return skills.slice();

  // 按 group key 分桶：user / project 各一桶，plugin 按命名空间前缀分多桶
  const buckets = new Map<string, ClaudeSkillInfo[]>();
  const order: string[] = [];
  const bucketKey = (s: ClaudeSkillInfo): string => {
    if (s.source !== "plugin") return s.source;
    // plugin slashName 形如 "/<plugin>:<name>"，取命名空间作为桶
    const ns = s.slashName.replace(/^\/+/, "").split(":")[0];
    return `plugin:${ns}`;
  };
  for (const s of skills) {
    const key = bucketKey(s);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
      order.push(key);
    }
    bucket.push(s);
  }

  // 桶排序：user 最前，project 次之，plugin 命名空间按字母序，保证结果稳定
  const rank = (key: string): number => {
    if (key === "user") return 0;
    if (key === "project") return 1;
    return 2;
  };
  order.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  // round-robin 交错
  const result: ClaudeSkillInfo[] = [];
  const lists = order.map((k) => buckets.get(k)!);
  let idx = 0;
  let remaining = skills.length;
  while (remaining > 0) {
    for (const list of lists) {
      if (idx < list.length) {
        result.push(list[idx]);
        remaining--;
      }
    }
    idx++;
  }
  return result;
}
