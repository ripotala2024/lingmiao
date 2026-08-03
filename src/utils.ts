import type { AgentType, ClaudeSkillInfo, Task } from "./types";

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
 * happy 是独立 agent：resume 走 `happy resume <happySessionId>`（happy 自己的 cuid）。
 * happySessionId 由 task-happy-session 事件异步写入；未发现时 sessionId 为
 * undefined → UI 置灰、不可 resume。回放/导出仍用 claudeSessionPath（底层 claude jsonl）。
 */
export function resolveResumeTarget(task: Task): {
  agent: AgentType;
  sessionId: string | undefined;
} {
  if (task.agent === "codex") return { agent: "codex", sessionId: task.codexSessionId };
  if (task.agent === "happy") return { agent: "happy", sessionId: task.happySessionId };
  return { agent: "claude", sessionId: task.claudeSessionId };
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
 *
 * 例外：expected.sessionPath === null 时（启动瞬间自动命名，会话尚未发现）允许
 * current 已有 sessionPath。因为 haiku 往返 2-5s，期间 task-session 事件必然到达把
 * null 写成真实路径——若按「变更」丢弃，claude / codex 的启动自动命名会 100% 静默失效
 * （happy 因日志轮询发现更慢反而侥幸生效，即「只有 happy 会重命名」的假象）。
 * null → 首次发现是正常启动流程，不是用户 rerun / resume 换会话。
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
  if (expected.sessionPath === null) return true;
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
