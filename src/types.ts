export interface Project {
  id: string;
  name: string;
  path: string;
  branch?: string;
  lastOpenedAt: number;
  /** 为 true 时不在左侧常驻竖条显示，仅可从首页或「展开全部」抽屉访问。缺省=常驻。 */
  hiddenFromRail?: boolean;
  /** 用户自定义的头像外观；缺省 / 各字段缺省时走自动缩写 + 自动配色。
   * 与 storage.rs 的 ProjectAvatar 同步，新增字段两边都要改。 */
  avatar?: ProjectAvatarStyle;
  /** Legacy unscoped reference. It must be confirmed again before reuse. */
  cloudCliProjectId?: string;
  cloudCliAssociation?: CloudCliProjectAssociation;
}

/** Non-secret project reference scoped to an instance and account. */
export interface CloudCliProjectAssociation {
  /** "local" or a saved remote instance ID (never a URL). */
  target: string;
  baseUrl: string;
  accountUsername: string;
  projectId: string;
}

/** Native CloudCLI workspace tabs supported by the current compatibility adapter. */
export type CloudCliWorkspaceTool = "files" | "git" | "shell";
export type CloudCliToolHandler = (tool: CloudCliWorkspaceTool) => Promise<void>;

/** 项目头像的自定义项，三项全部可选、可组合。 */
export interface ProjectAvatarStyle {
  /** 预设色板 key；缺省自动分配 */
  color?: ProjectAvatarColor;
  /** 单个 emoji / 符号（一个 grapheme），有则替代缩写显示 */
  emoji?: string;
  /** 1–3 个字符的自定义缩写；缺省自动生成 */
  label?: string;
}

/** 项目头像预设色板 key。颜色值定义在 styles/project-rail.css（--avatar-<key>-from/to），
 * 顺序 / 自动分配逻辑在 projectAvatar.ts；存 key 而不存 hex，便于按主题微调。 */
export type ProjectAvatarColor =
  | "red"
  | "orange"
  | "amber"
  | "lime"
  | "green"
  | "teal"
  | "cyan"
  | "sky"
  | "blue"
  | "violet"
  | "purple"
  | "fuchsia"
  | "pink"
  | "wine"
  | "brown"
  | "slate";

/** 单个 git 工作目录。
 * - 单仓库项目：根目录自身即 git，roots = [{ path: project.path, name: ".", isRoot: true }]
 * - 多仓库工作区（如根目录非 git，但下面有多个子 git 目录）：roots = 每个子目录一项
 * - 完全不是 git：roots = []
 */
export interface GitRoot {
  path: string;
  name: string;
  isRoot: boolean;
}

export type AgentType = "claude" | "codex" | "happy";
export type ThemeMode = "system" | "dark" | "light" | "eyecare" | "midnight";
export type ThemeVariant = "dark" | "light" | "eyecare" | "midnight";
export type PermissionMode = "ask" | "auto_edit" | "full_access";
export type TaskDisplayWindow = 3 | 7 | 15 | 30 | "all";

export const TASK_DISPLAY_WINDOW_VALUES = [3, 7, 15, 30, "all"] as const;
export const DEFAULT_TASK_DISPLAY_WINDOW: TaskDisplayWindow = 3;

export function normalizeTaskDisplayWindow(value: unknown): TaskDisplayWindow {
  if (value === "all") return "all";
  const parsed = typeof value === "number" ? value : Number(value);
  return TASK_DISPLAY_WINDOW_VALUES.includes(parsed as TaskDisplayWindow)
    ? (parsed as TaskDisplayWindow)
    : DEFAULT_TASK_DISPLAY_WINDOW;
}

export type TerminalFontSize = number;

export const TERMINAL_FONT_SIZE_MIN = 10;
export const TERMINAL_FONT_SIZE_MAX = 20;
export const TERMINAL_FONT_SIZE_STEP = 1;
export const DEFAULT_TERMINAL_FONT_SIZE: TerminalFontSize = 12;

export function clampTerminalFontSize(value: number): TerminalFontSize {
  if (!Number.isFinite(value)) return DEFAULT_TERMINAL_FONT_SIZE;
  const snapped = Math.round(value / TERMINAL_FONT_SIZE_STEP) * TERMINAL_FONT_SIZE_STEP;
  return Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, snapped));
}

export type TerminalScrollback = number;

export const TERMINAL_SCROLLBACK_MIN = 500;
export const TERMINAL_SCROLLBACK_MAX = 5000;
export const TERMINAL_SCROLLBACK_STEP = 500;
export const DEFAULT_TERMINAL_SCROLLBACK: TerminalScrollback = 1000;

export function clampTerminalScrollback(value: unknown): TerminalScrollback {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_TERMINAL_SCROLLBACK;
  const snapped =
    Math.round(num / TERMINAL_SCROLLBACK_STEP) * TERMINAL_SCROLLBACK_STEP;
  return Math.min(TERMINAL_SCROLLBACK_MAX, Math.max(TERMINAL_SCROLLBACK_MIN, snapped));
}

export type FontFamily = string;
export const DEFAULT_UI_FONT: FontFamily =
  '"SF Pro Display", "IBM Plex Sans", "PingFang SC", "Noto Sans SC", sans-serif';

const MONO_FONT_WINDOWS: FontFamily = "Consolas";
const MONO_FONT_WINDOWS_STACK: FontFamily =
  'Consolas, "Cascadia Mono", "JetBrains Mono", "Fira Code", monospace';
const MONO_FONT_MAC: FontFamily =
  '"JetBrains Mono", "Fira Code", "SF Mono", Menlo, ui-monospace, monospace';
const MONO_FONT_LINUX: FontFamily =
  '"JetBrains Mono", "Fira Code", "DejaVu Sans Mono", "Liberation Mono", ui-monospace, monospace';
const MONO_FONT_FALLBACK: FontFamily =
  '"JetBrains Mono", "Fira Code", ui-monospace, monospace';
const MONO_FONT_PR326_INITIAL_FALLBACK: FontFamily =
  '"JetBrains Mono", "Fira Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, ui-monospace, monospace';

export function getDefaultMonoFont(): FontFamily {
  if (typeof navigator === "undefined") return MONO_FONT_FALLBACK;
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return MONO_FONT_WINDOWS;
  if (/Mac OS X|Macintosh/i.test(ua)) return MONO_FONT_MAC;
  if (/Linux/i.test(ua)) return MONO_FONT_LINUX;
  return MONO_FONT_FALLBACK;
}

// 老版本 App.tsx 的 useEffect 无差别把当时的默认 mono 字体也写进 localStorage,
// 导致后续改默认对老用户失效。所有"曾经作为自动默认值出现过"的字符串都视为
// "用户未自定义",在 getInitialFontFamily 里清掉后回退到当前平台默认。
const LEGACY_AUTO_MONO_FONTS: ReadonlySet<string> = new Set([
  MONO_FONT_FALLBACK,
  MONO_FONT_WINDOWS,
  MONO_FONT_WINDOWS_STACK,
  MONO_FONT_MAC,
  MONO_FONT_LINUX,
  MONO_FONT_PR326_INITIAL_FALLBACK,
]);

export function isAutoDefaultMonoFont(value: string): boolean {
  return LEGACY_AUTO_MONO_FONTS.has(value.trim());
}

export type TaskStatus =
  | "todo"
  | "pending"
  | "running"
  | "input_required"
  | "awaiting_review"
  | "detached"
  | "interrupted"
  | "handed_off"
  | "done"
  | "failed"
  | "cancelled";

export interface Task {
  id: string;
  projectId: string;
  name?: string;
  prompt: string;
  agent: AgentType;
  permissionMode: PermissionMode;
  /** 缺省时沿用 agent 自身默认模型。保存任务快照，避免设置目录变化影响 resume/fork。 */
  model?: string;
  /** 缺省时沿用 agent 自身默认思考深度。 */
  reasoningEffort?: string;
  status: TaskStatus;
  createdAt: number;
  /** 任务状态最近一次变更的时间戳；左侧任务列表按此字段排序与分组。缺省时回落到 createdAt。 */
  updatedAt?: number;
  attentionRequestedAt?: number;
  /** 驱动权转交给 CloudCLI 的时间戳（**epoch ms**，与本接口其余时间戳一致）。
   *  仅 status === "handed_off" 时有意义。注意与 CloudCLI 的同名字段区分：
   *  那边 `handedOffAt` 是 ISO 字符串（见 cloudcli.rs::HandoffEligibility）。 */
  handedOffAt?: number;
  starred?: boolean;
  failureReason?: string;
  codexSessionId?: string;
  codexSessionPath?: string;
  claudeSessionId?: string;
  claudeSessionPath?: string;
  /** CloudCLI 侧 `sessions` 行的 `session_id`。**与 `claudeSessionId` 不是同一个值**：
   *  CloudCLI 网页新建的会话两个 id 分叉，接管三端点只认这个（实测拿
   *  `claudeSessionId` 去问 `handoff-eligibility` 得 `SESSION_NOT_FOUND`），而磁盘
   *  jsonl 文件名与本地 resume 只认 `claudeSessionId`。
   *
   *  只有 `cloudcli_discover_sessions` 导入的任务有这个字段；灵妙自己起的任务
   *  两列同值，不填。 */
  cloudcliSessionId?: string;
  /** happy 自分配的 session id（cuid），用于 happy resume <id>。缺省=无法 resume。 */
  happySessionId?: string;
  /** happy 启动模式，默认 local。 */
  happyStartingMode?: "local" | "remote";
  worktreePath?: string;
  worktreeBranch?: string;
  baseBranch?: string;
  /** worktree 所属的 sub-repo 路径（多仓库工作区中追踪 worktree 归属于哪个 git 根）。
   *  缺省视为与项目根相同，向后兼容旧 worktree。 */
  worktreeRepo?: string;
  /** worktree 已被合并或丢弃后置 true：保留分支/路径用于审计，但禁用 resume / 合并 / 丢弃 */
  worktreeDiscarded?: boolean;
  /** 任务完成时计算的相对 baseBranch merge-base 的累计新增行数（仅 worktree 任务） */
  additions?: number;
  /** 任务完成时计算的相对 baseBranch merge-base 的累计删除行数（仅 worktree 任务） */
  deletions?: number;
}

export const PERM_LABELS: Record<PermissionMode, string> = {
  ask: "Ask Permission",
  auto_edit: "Auto-edit",
  full_access: "Full Access",
};

export function permissionModeLabel(
  mode: PermissionMode,
  agent?: AgentType,
  askLabel = PERM_LABELS.ask,
): string {
  if (agent === "codex" && mode === "auto_edit") {
    return "Auto Mode";
  }
  if (mode === "ask") return askLabel;
  return PERM_LABELS[mode];
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "Todo",
  pending: "Pending",
  running: "Running...",
  input_required: "Needs confirmation",
  awaiting_review: "Awaiting review",
  detached: "Terminal disconnected",
  interrupted: "Interrupted",
  handed_off: "Handed off to CloudCLI",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function isActiveTaskStatus(status: TaskStatus): boolean {
  return (
    status === "pending" ||
    status === "running" ||
    status === "input_required" ||
    status === "awaiting_review" ||
    status === "detached"
  );
}

// ── Notifications ────────────────────────────────────────────────────────────

export interface NotificationItem {
  id: string;
  level: "info" | "warning" | "error" | string;
  title: string;
  body: string;
  bodyZh: string | null;
  url: string | null;
  createdAt: string;
  isRead: boolean;
}

export interface NotificationResult {
  notifications: NotificationItem[];
  unreadCount: number;
}

export interface UsageWindow {
  usedPercent: number;
  remainingPercent: number;
  resetAt?: number | null;
  windowMinutes?: number | null;
}

export interface ClaudeUsageData {
  fiveHour?: UsageWindow | null;
  sevenDay?: UsageWindow | null;
}

export interface CodexUsageData {
  email?: string | null;
  planType?: string | null;
  primary?: UsageWindow | null;
  secondary?: UsageWindow | null;
}

export type UsageSource<T> =
  | { status: "available"; data: T }
  | { status: "unavailable"; reason: string };

export interface UsageSnapshot {
  claude: UsageSource<ClaudeUsageData>;
  codex: UsageSource<CodexUsageData>;
  fetchedAt: number;
}

// ── Skill Hub ────────────────────────────────────────────────────────────────

export interface SkillHubConfig {
  hubProjectId?: string;
  hubPath?: string;
  createdAt?: number;
}

export interface Skill {
  /** SKILL 目录名（权威标识） */
  name: string;
  /** frontmatter 的 name 字段，可与目录名不同 */
  displayName?: string;
  /** 解析后的 description，可能包含换行 */
  description?: string;
  /** skill 目录绝对路径 */
  path: string;
  /** frontmatter 解析失败时的错误说明 */
  hasError?: string;
}

/** ClaudeCode 可预加载技能（来自用户级/项目级/插件缓存的 SKILL.md） */
export interface ClaudeSkillInfo {
  name: string;
  slashName: string;
  description?: string;
  source: "user" | "project" | "plugin";
}

export type SkillInstallationHealth = "ok" | "broken" | "diverged";

export interface SkillInstallation {
  skillName: string;
  projectId: string;
  agent: AgentType;
  installedAt: number;
  linkPath: string;
  targetPath: string;
  health?: SkillInstallationHealth;
}

export type SkillInstallStrategy = "detect" | "skip" | "overwrite" | "cancel";

export interface SkillConflictInfo {
  existingKind: "directory" | "file" | "symlink";
  existingTarget?: string;
  linkPath: string;
}

export interface SkillInstallResult {
  ok: boolean;
  conflict?: SkillConflictInfo;
  alreadyInstalled?: boolean;
  skipped?: boolean;
  cancelled?: boolean;
  installation?: SkillInstallation;
}

export interface SkillDeleteResult {
  ok: boolean;
  removedLinks: number;
}

export interface SetSkillHubResult {
  config: SkillHubConfig;
}

// ── 灵妙体系 ──────────────────────────────────────────────────────────────────

export interface DetectedSkillsPath {
  path: string;
  pluginVersion: string;
  exists: boolean;
  source: string;
}

export interface PluginInfo {
  name: string;
  installed: boolean;
  enabled: boolean;
  version: string;
  lastUpdated: string;
  isDefault: boolean;
}

export interface MarketInfo {
  name: string;
  url: string;
}

export interface MarketplaceStatus {
  marketplaces: MarketInfo[];
  plugins: PluginInfo[];
}

export interface StepItem {
  name: string;
  command: string;
}

export interface StepDetail {
  key: string;
  label: string;
  description: string;
  items: StepItem[];
}

export interface LingmiaoCmdResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

// ─── 灵妙用量（lingmiao_usage.rs 配套类型）───
export interface LingmiaoQuota {
  keyCurrent5hUsd: number;
  keyCurrentDailyUsd: number;
  keyCurrentWeeklyUsd: number;
  keyCurrentMonthlyUsd: number;
  keyCurrentTotalUsd: number;
  keyCurrentConcurrentSessions: number;

  userCurrent5hUsd: number;
  userCurrentDailyUsd: number;
  userCurrentWeeklyUsd: number;
  userCurrentMonthlyUsd: number;
  userCurrentTotalUsd: number;
  userCurrentConcurrentSessions: number;

  keyLimit5hUsd: number | null;
  keyLimitDailyUsd: number | null;
  keyLimitWeeklyUsd: number | null;
  keyLimitMonthlyUsd: number | null;
  keyLimitTotalUsd: number | null;
  keyLimitConcurrentSessions: number | null;

  userLimit5hUsd: number | null;
  userLimitDailyUsd: number | null;
  userLimitWeeklyUsd: number | null;
  userLimitMonthlyUsd: number | null;
  userLimitTotalUsd: number | null;
  userLimitConcurrentSessions: number | null;
  userRpmLimit: number | null;
}

export interface LingmiaoUsageMetadata {
  keyName: string;
  keyProviderGroup: string;
  keyExpiresAt: string | null;
  keyIsEnabled: boolean;
  userName: string;
  userProviderGroup: string;
  userExpiresAt: string | null;
  userIsEnabled: boolean;
  dailyResetMode: string;
  dailyResetTime: string;
  currencyCode: string;
  billingModelSource: string;
}

export interface LingmiaoUsageSnapshot {
  quota: LingmiaoQuota;
  metadata: LingmiaoUsageMetadata;
  fetchedAt: number;
}
