import type { LucideIcon } from "lucide-react";
import {
  DEFAULT_SEND_SHORTCUT,
  DEFAULT_SHIFT_ENTER_NEWLINE,
  type SendShortcut,
} from "../../shortcuts";
import { DEFAULT_TERMINAL_SCROLLBACK } from "../../types";

export type NavKey =
  | "general"
  | "theme"
  | "fonts"
  | "shortcuts"
  | "hooks"
  | "skills"
  | "about"
  | "thanks"
  | "community"
  | "claude"
  | "codex"
  | "happy"
  | "cloudcli"
  | "lingmiao-settings"
  | "lingmiao-init"
  | "lingmiao-market";

export interface HookInstallStatus {
  node_path: string;
  script_path: string;
  claude_installed: boolean;
  codex_installed: boolean;
  error?: string;
}

export type HookReadinessReason = "ok" | "no_node" | "not_installed" | "version_too_low";

export interface HookAgentReadiness {
  agent: "claude" | "codex";
  usable: boolean;
  reason: HookReadinessReason;
  detectedVersion: string;
  minVersion: string;
}

export interface AgentModelOption {
  model: string;
  label?: string;
  reasoningEfforts: string[];
  defaultReasoningEffort?: string;
  /**
   * 该模型是否支持 1M 上下文。Claude 把 1M 编码成 `<model>[1m]` 后缀而非独立
   * flag，所以这里只决定任务级选择器是否渲染 1M 开关。
   */
  supports1m?: boolean;
}

export interface AgentModelCatalog {
  models: AgentModelOption[];
  initialized: boolean;
  initializedAt?: number;
  sourceVersion?: string;
}

export const EMPTY_AGENT_MODEL_CATALOG: AgentModelCatalog = {
  models: [],
  initialized: false,
};

export interface AppSettings {
  claude_path: string;
  codex_path: string;
  send_shortcut: SendShortcut;
  terminal_shift_enter_newline: boolean;
  claude_long_context_1m: boolean;
  /** Opus 档默认模型基名（如 "opus"/"gpt-6.1-sol"/"grok-4.7" 或自定义） */
  claude_default_model: string;
  /** Sonnet 档默认模型（写入 ANTHROPIC_DEFAULT_SONNET_MODEL env） */
  claude_sonnet_model: string;
  /** Sonnet 档 1M 开关 */
  claude_sonnet_1m: boolean;
  /** Haiku 档默认模型（写入 ANTHROPIC_DEFAULT_HAIKU_MODEL env） */
  claude_haiku_model: string;
  claude_fable5_enabled: boolean;
  claude_fable5_mode: string;
  happy_server_url: string;
  happy_webapp_url: string;
  claude_force_default_tui: boolean;
  terminal_scrollback: number;
  /** 终端框选松手后自动把选区复制到剪贴板（copy-on-select） */
  terminal_copy_on_select: boolean;
  /** Windows：优先使用随包侧载的新版 ConPTY（重启后生效），其余平台无效果 */
  use_sideloaded_conpty: boolean;
  /** 项目打开时是否默认展开右侧文件面板（FileExplorer） */
  open_file_panel_on_project_open: boolean;
  /**
   * 右栏 CloudCLI 入口的打开方式：true = 内建 webview 窗口（注入 token、免登录），
   * false = 系统浏览器（要手动登录）。Spec A §7.1 的退路开关。
   */
  cloudcli_open_in_webview: boolean;
  claude_model_catalog: AgentModelCatalog;
  codex_model_catalog: AgentModelCatalog;
}

/**
 * 后端加载完成前的占位默认值,与 app_settings.rs 各 default_* 保持一致。
 * 各面板统一引用此常量,新增字段只改这一处(组件内不要再写字面量)。
 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  claude_path: "",
  codex_path: "",
  send_shortcut: DEFAULT_SEND_SHORTCUT,
  terminal_shift_enter_newline: DEFAULT_SHIFT_ENTER_NEWLINE,
  claude_long_context_1m: false,
  claude_default_model: "opus",
  claude_sonnet_model: "claude-sonnet-5-5",
  claude_sonnet_1m: false,
  claude_haiku_model: "claude-haiku-4-5-20251001",
  claude_fable5_enabled: false,
  claude_fable5_mode: "append",
  happy_server_url: "",
  happy_webapp_url: "",
  claude_force_default_tui: true,
  terminal_scrollback: DEFAULT_TERMINAL_SCROLLBACK,
  terminal_copy_on_select: false,
  use_sideloaded_conpty: true,
  open_file_panel_on_project_open: true,
  cloudcli_open_in_webview: true,
  claude_model_catalog: EMPTY_AGENT_MODEL_CATALOG,
  codex_model_catalog: EMPTY_AGENT_MODEL_CATALOG,
};

export interface AgentVersions {
  claude_version: string;
  codex_version: string;
}

export type AgentKey = "claude" | "codex";

export type NavSection = "application" | "agents" | "lingmiao" | "community" | "about";

export interface AppSettingsNavItem {
  key: NavKey;
  labelKey: string;
  section: NavSection;
  icon?: LucideIcon;
  /** 覆盖图标描边颜色（默认 var(--text-secondary)） */
  iconColor?: string;
  /** 图标填充色（默认 "none"，传入颜色即为实心图标） */
  iconFill?: string;
  logo?: string;
  filePath?: string;
  lang?: string;
  /** 设置后点击该项不切换面板，而是用浏览器打开此外链 */
  url?: string;
}

export const APP_SETTINGS_CHANGED_EVENT = "lingmiao:app-settings-changed";
export const SKILL_HUB_CHANGED_EVENT = "lingmiao:skill-hub-changed";
export const OPEN_APP_SETTINGS_EVENT = "lingmiao:open-app-settings";

/**
 * `SKILL_HUB_CHANGED_EVENT` 可携带 `detail.projects`（来自后端 `set_skill_hub_path` 的完整列表），
 * App.tsx 收到后会把它作为权威列表替换前端 state，避免竞态覆盖 hub project。
 */
export interface SkillHubChangedDetail {
  projects?: unknown;
}

export interface HappyAuthStatus {
  logged_in: boolean;
  machine_id: string | null;
  host: string | null;
}

/** happy_effective_urls 返回：resolve 后实际生效的 URL，用于输入框 placeholder。 */
export interface HappyEffectiveUrls {
  server_url: string;
  webapp_url: string;
}

/** HappyPanel 请求开 shell 跑 happy 登录；detail.force 决定是否带 --force。 */
export const OPEN_HAPPY_LOGIN_EVENT = "lingmiao:open-happy-login";

/** 请求把 agent 升级命令送进内嵌 shell 执行。 */
export const OPEN_AGENT_UPGRADE_EVENT = "lingmiao:open-agent-upgrade";

export interface AgentUpgradeDetail {
  command: string;
}

/**
 * `OPEN_APP_SETTINGS_EVENT` 的作用域。App 设置对话框由每个 `SidebarFooterActions` 实例各自托管，
 * 而多个 ProjectPage 会同时保持挂载：不带作用域的事件会让所有隐藏页面各开一个对话框，
 * 用户切回那些项目时对话框会凭空出现。带上 `projectId` 后只有该项目的宿主响应；
 * 不带 `projectId`（欢迎页派发）时只有欢迎页宿主响应。
 */
export interface OpenAppSettingsDetail {
  projectId?: string;
}

export function dispatchOpenAppSettings(projectId?: string) {
  window.dispatchEvent(
    new CustomEvent<OpenAppSettingsDetail>(OPEN_APP_SETTINGS_EVENT, {
      detail: projectId ? { projectId } : {},
    }),
  );
}
