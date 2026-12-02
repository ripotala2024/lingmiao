import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import { open as openDialog, confirm } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  Project,
  CloudCliProjectAssociation,
  Task,
  TaskStatus,
  AgentType,
  PermissionMode,
  ThemeMode,
  ThemeVariant,
  TerminalFontSize,
  TerminalScrollback,
  TaskDisplayWindow,
} from "./types";
import {
  isActiveTaskStatus,
  DEFAULT_TERMINAL_FONT_SIZE,
  clampTerminalFontSize,
  DEFAULT_TERMINAL_SCROLLBACK,
  clampTerminalScrollback,
  DEFAULT_TASK_DISPLAY_WINDOW,
  normalizeTaskDisplayWindow,
} from "./types";
import { DEFAULT_UI_FONT, getDefaultMonoFont, isAutoDefaultMonoFont } from "./types";
import type { FontFamily, ProjectAvatarStyle } from "./types";
import { quoteFontName } from "./utils/fonts";
import { readWithLegacyKey } from "./utils/legacyStorage";
import {
  normalizeInterruptedTasksOnStartup,
  shouldIgnoreTaskStatusTransition,
} from "./taskNormalize";
import {
  canStartHandOff,
  cloudCliSessionIdFor,
  describeHandoffError,
  resolveHandBackOutcome,
  type HandoffEligibility,
} from "./components/running-view/handoffActions";
import { WelcomePage } from "./components/WelcomePage";
import { ProjectPage } from "./components/ProjectPage";
import { GitImportDialog } from "./components/GitImportDialog";
import { KanbanView, OPEN_KANBAN_VIEW_EVENT } from "./components/KanbanView";
import { useToast } from "./components/Toast";
import { isHideWindowShortcut, isToggleKanbanShortcut } from "./shortcuts";
import { APP_PLATFORM } from "./platform";
import { ProjectAppearanceProvider } from "./hooks/useProjectAppearance";
import { useHandoffReconciliation } from "./hooks/useHandoffReconciliation";
import { CLOUDCLI_ENABLED } from "./featureFlags";
import { isCloudCliManagedProject } from "./cloudcliOwnership";
import { CLOUDCLI_RESCAN_EVENT, CLOUDCLI_CONNECTION_SAVED_EVENT, planStartupAssociations, startupScope, type StartupSnapshot, type StartupContext, type StartupRecovery } from "./cloudcliStartup";
import { StartupRecoveryPanel } from "./components/welcome/StartupRecoveryPanel";
import { useCloudCliRailActivity } from "./hooks/useCloudCliRailActivity";
import { CloudCliOverview } from "./components/welcome/CloudCliOverview";
import { normalizeProjectAvatar } from "./projectAvatar";
import { useTerminalManager } from "./hooks/useTerminalManager";
import { useWorktreeDiffStats } from "./hooks/useWorktreeDiffStats";
import { useI18n } from "./i18n";
import { resolveResumeTarget, shouldApplyGeneratedName } from "./utils";
import {
  normalizeProjectNameInput,
  validateProjectName,
  type ProjectRenameResult,
} from "./projectName";
import {
  DARK_THEME_STORAGE_KEY,
  getNextThemeMode,
  getPreferredDarkTheme,
  getPreferredLightTheme,
  isDarkThemeMode,
  isLightThemeMode,
  isThemeMode,
  LIGHT_THEME_STORAGE_KEY,
  resolveThemeVariant,
  THEME_STORAGE_KEY,
  type DarkThemeMode,
  type LightThemeMode,
} from "./theme";
import s from "./styles";
import "./App.css";

function deriveProjectName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return path;

  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// Serialize navigation writes so startup recovery cannot race a preceding edit.
let projectWriteQueue: Promise<unknown> = Promise.resolve();
async function persistProjects(
  projects: Project[],
  onError: (msg: string) => void,
  formatError: (error: string) => string,
): Promise<boolean> {
  try {
    const write = projectWriteQueue.then(() => invoke("save_projects", { projects }));
    projectWriteQueue = write.catch(() => undefined);
    await write;
    return true;
  } catch (e: unknown) {
    console.error(e);
    onError(formatError(String(e)));
    return false;
  }
}

// 启动时任务加载失败(文件损坏/IO 错误)的项目。本次会话内禁止对这些项目
// 覆盖写盘——此时内存 state 是空的,一旦写出去会把磁盘上尚可人工恢复的
// 数据覆盖或清空。重启后重新加载成功即自动解除。
const taskPersistBlockedProjectIds = new Set<string>();

function persistProjectTasks(
  projectId: string,
  allTasks: Task[],
  onError: (msg: string) => void,
  formatError: (error: string, projectId: string) => string,
) {
  if (taskPersistBlockedProjectIds.has(projectId)) {
    onError(
      formatError(
        "tasks failed to load at startup; saving is disabled to protect on-disk data (restart to retry)",
        projectId,
      ),
    );
    return;
  }
  invoke("save_project_tasks", {
    projectId,
    tasks: allTasks.filter((t) => t.projectId === projectId),
  }).catch((e: unknown) => {
    console.error(e);
    onError(formatError(String(e), projectId));
  });
}

function persistProjectTasksQuietly(projectId: string, allTasks: Task[]) {
  if (taskPersistBlockedProjectIds.has(projectId)) return;
  invoke("save_project_tasks", {
    projectId,
    tasks: allTasks.filter((t) => t.projectId === projectId),
  }).catch(console.error);
}

// 老用户首次升级到拖拽排序版本时,把 projects 数组按 id 升序排一次并落盘,
// 让上来看到的 rail 顺序和旧版本(railProjects useMemo 里的 sort)一致。
// 之后用户拖拽产生的顺序由 projects 数组本身承载,不再排序。
const RAIL_PROJECTS_ORDERED_KEY = "lingmiao:rail-projects-ordered";
const LEGACY_RAIL_PROJECTS_ORDERED_KEY = "nezha:rail-projects-ordered";
const ATTENTION_BADGE_KEY = "lingmiao:attentionBadge";
const LEGACY_ATTENTION_BADGE_KEY = "nezha:attentionBadge";

function isProjectsIdAscending(projects: Project[]): boolean {
  for (let i = 1; i < projects.length; i++) {
    if (Number(projects[i].id) < Number(projects[i - 1].id)) return false;
  }
  return true;
}

// 拖拽重排:beforeId === null 表示拖到 visible 末尾;draggedId === beforeId 视为无操作。
// visibleIds 是 rail 当前可见子集(过滤了 hiddenFromRail 与 hub),src/dst 在这个子序列
// 里算 — 直接在完整 projects 上 splice 会因为 hidden 项夹在中间而无声改写它们的相对位置
// (用户取消隐藏时会看到位置错乱)。重排后只回填到 visible 槽位,hidden 项原位保留。
// 返回新数组(若顺序无变化则返回原数组,方便 setState 早退)。
function reorderProjects(
  projects: Project[],
  visibleIds: string[],
  draggedId: string,
  beforeId: string | null,
): Project[] {
  if (draggedId === beforeId) return projects;

  const srcIdxV = visibleIds.indexOf(draggedId);
  if (srcIdxV === -1) return projects;

  const dstIdxV = beforeId === null ? visibleIds.length : visibleIds.indexOf(beforeId);
  if (dstIdxV === -1) return projects;

  const newVisibleOrder = [...visibleIds];
  const [dragged] = newVisibleOrder.splice(srcIdxV, 1);
  const adjustedDstIdxV = dstIdxV > srcIdxV ? dstIdxV - 1 : dstIdxV;
  newVisibleOrder.splice(adjustedDstIdxV, 0, dragged);

  const visibleSet = new Set(visibleIds);
  const projectById = new Map(projects.map((p) => [p.id, p] as const));
  let visibleCursor = 0;
  const next = projects.map((p) => {
    if (!visibleSet.has(p.id)) return p;
    const id = newVisibleOrder[visibleCursor++];
    return projectById.get(id) ?? p;
  });

  if (next.every((p, i) => p === projects[i])) return projects;
  return next;
}

interface ProjectViewState {
  selectedTaskId: string | null;
  isNewTask: boolean;
}

function createDefaultProjectViewState(): ProjectViewState {
  return { selectedTaskId: null, isNewTask: true };
}

function isLiveTerminalTaskStatus(status: TaskStatus): boolean {
  return (
    status === "pending" ||
    status === "running" ||
    status === "input_required" ||
    status === "awaiting_review"
  );
}

function getSystemPrefersDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function getInitialThemeMode(): ThemeMode {
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  return isThemeMode(stored) ? stored : "system";
}

function getInitialLightThemeMode(): LightThemeMode {
  return getPreferredLightTheme(
    getInitialThemeMode(),
    localStorage.getItem(LIGHT_THEME_STORAGE_KEY),
  );
}

function getInitialDarkThemeMode(): DarkThemeMode {
  return getPreferredDarkTheme(getInitialThemeMode(), localStorage.getItem(DARK_THEME_STORAGE_KEY));
}

function getInitialTerminalFontSize(): TerminalFontSize {
  const stored = localStorage.getItem("lingmiao:terminalFontSize");
  if (stored == null) return DEFAULT_TERMINAL_FONT_SIZE;
  const parsed = Number(stored);
  return Number.isFinite(parsed) ? clampTerminalFontSize(parsed) : DEFAULT_TERMINAL_FONT_SIZE;
}

function getInitialTaskDisplayWindow(): TaskDisplayWindow {
  const stored = localStorage.getItem("lingmiao:taskDisplayWindow");
  return stored == null ? DEFAULT_TASK_DISPLAY_WINDOW : normalizeTaskDisplayWindow(stored);
}

function getInitialAttentionBadge(): boolean {
  // 默认开启:项目栏显示待确认任务数量角标;关闭后回退为黄色小圆点
  return readWithLegacyKey(ATTENTION_BADGE_KEY, LEGACY_ATTENTION_BADGE_KEY) !== "0";
}

function getInitialFontFamily(key: string, fallback: FontFamily): FontFamily {
  const stored = localStorage.getItem(key);
  if (!stored) return fallback;
  // 老版本 useEffect 无差别把当时的 DEFAULT_MONO_FONT 写进 localStorage,
  // 导致默认更新对老用户无效。识别到历史自动默认值就清掉,改用当前平台默认。
  if (key === "lingmiao:monoFontFamily" && isAutoDefaultMonoFont(stored)) {
    localStorage.removeItem(key);
    return fallback;
  }
  // 旧版本写入的裸字体名（如 "Maple Mono NF CN"）在 Canvas 2D 下会被
  // tokenize 成多个 family 全部 miss；读出时统一 normalize 一次。
  return quoteFontName(stored);
}

function App() {
  const { showToast } = useToast();
  const { t } = useI18n();

  const [themeMode, setThemeMode] = useState<ThemeMode>(getInitialThemeMode);
  const [lightThemeMode, setLightThemeMode] = useState<LightThemeMode>(getInitialLightThemeMode);
  const [darkThemeMode, setDarkThemeMode] = useState<DarkThemeMode>(getInitialDarkThemeMode);
  const [systemPrefersDark, setSystemPrefersDark] = useState(getSystemPrefersDark);
  const themeVariant: ThemeVariant = resolveThemeVariant(themeMode, systemPrefersDark);
  const [terminalFontSize, setTerminalFontSize] = useState<TerminalFontSize>(
    getInitialTerminalFontSize,
  );
  const [taskDisplayWindow, setTaskDisplayWindow] = useState<TaskDisplayWindow>(
    getInitialTaskDisplayWindow,
  );
  const [attentionBadge, setAttentionBadge] = useState<boolean>(getInitialAttentionBadge);
  const [terminalScrollback, setTerminalScrollbackState] = useState<TerminalScrollback>(
    DEFAULT_TERMINAL_SCROLLBACK,
  );
  const handleTerminalScrollbackChange = useCallback((value: TerminalScrollback) => {
    const clamped = clampTerminalScrollback(value);
    setTerminalScrollbackState(clamped);
    invoke("save_terminal_scrollback", { scrollback: clamped }).catch(console.error);
  }, []);
  const [openFilePanelOnOpen, setOpenFilePanelOnOpen] = useState<boolean>(true);
  const handleOpenFilePanelToggle = useCallback((enabled: boolean) => {
    setOpenFilePanelOnOpen(enabled);
    invoke("save_open_file_panel_on_project_open", { enabled }).catch(console.error);
  }, []);
  const [uiFontFamily, setUiFontFamily] = useState<FontFamily>(() =>
    getInitialFontFamily("lingmiao:uiFontFamily", DEFAULT_UI_FONT),
  );
  const [monoFontFamily, setMonoFontFamily] = useState<FontFamily>(() =>
    getInitialFontFamily("lingmiao:monoFontFamily", getDefaultMonoFont()),
  );
  const [projects, setProjects] = useState<Project[]>([]);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const [tasks, setTasks] = useState<Task[]>([]);
  const [initializing, setInitializing] = useState(true);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [startupRun, setStartupRun] = useState(0);
  const startupStarted = useRef(-1);
  const [recovery, setRecovery] = useState<StartupRecovery>({ stage: "read" });
  const [rescanPending, setRescanPending] = useState(false);
  const forceScan = useRef(false);
  const retryCount = useRef(0);
  const cloudActivity = useCloudCliRailActivity(projects, CLOUDCLI_ENABLED);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [projectViews, setProjectViews] = useState<Record<string, ProjectViewState>>({});
  const [mountedProjectIds, setMountedProjectIds] = useState<string[]>([]);
  const [taskRunCounts, setTaskRunCounts] = useState<Record<string, number>>({});
  /** CloudCLI 服务地址，供「在浏览器中打开会话」拼链接。未配置时为 undefined。 */
  const [cloudCliBaseUrl, setCloudCliBaseUrl] = useState<string | undefined>(undefined);
  /** taskId → 「接管回来」此刻受阻的 i18n key（对账时顺带填）。缺项 = 不受阻。 */
  const [handBackBlocked, setHandBackBlocked] = useState<Record<string, string>>({});
  const [showKanban, setShowKanban] = useState(false);
  const [gitImportOpen, setGitImportOpen] = useState(false);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const requestRescan = useCallback((force: boolean) => {
    forceScan.current ||= force;
    if (force) retryCount.current = 0;
    setRescanPending(true);
  }, []);

  const tm = useTerminalManager();
  const pendingResumeStartsRef = useRef<Record<string, () => void>>({});
  /**
   * 启动时自动生成的标题（仅基于 prompt，无会话上下文）。会话首次就绪后允许带
   * session 摘要重跑一次 haiku 精修，覆盖这个初版；用户手改过的标题不在此集合内。
   * 值为初版标题，用于精修前确认标题未被用户改动。
   */
  const autoNamedDraftRef = useRef<Record<string, string>>({});

  const formatSaveProjectsError = useCallback(
    (error: string) => t("toast.saveProjectsFailed", { error }),
    [t],
  );
  const formatSaveTasksError = useCallback(
    (error: string, projectId: string) => t("toast.saveTasksFailed", { error, projectId }),
    [t],
  );

  const persistTasksForHook = useCallback(
    (projectId: string, allTasks: Task[]) => {
      persistProjectTasks(projectId, allTasks, showToast, formatSaveTasksError);
    },
    [showToast, formatSaveTasksError],
  );
  const { scheduleForDoneTask } = useWorktreeDiffStats({
    projects,
    tasks,
    setTasks,
    persistTasks: persistTasksForHook,
  });

  const mountProject = useCallback((projectId: string) => {
    setMountedProjectIds((prev) => (prev.includes(projectId) ? prev : [...prev, projectId]));
  }, []);

  const updateProjectView = useCallback((projectId: string, patch: Partial<ProjectViewState>) => {
    setProjectViews((prev) => ({
      ...prev,
      [projectId]: {
        ...createDefaultProjectViewState(),
        ...prev[projectId],
        ...patch,
      },
    }));
  }, []);

  const clearProjectView = useCallback((projectId: string) => {
    setProjectViews((prev) => {
      if (!(projectId in prev)) return prev;
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
  }, []);

  function getProjectView(projectId: string): ProjectViewState {
    return projectViews[projectId] ?? createDefaultProjectViewState();
  }

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches);

    setSystemPrefersDark(mediaQuery.matches);
    mediaQuery.addEventListener("change", handleChange);

    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    // The midnight variant layers on top of the dark token set: it keeps the
    // `dark` class (so it inherits every dark token) and adds `midnight` for the
    // few near-black overrides (menu border / surface backgrounds) declared later
    // in themes.css, which win by source order at equal specificity.
    root.classList.toggle("dark", themeVariant === "dark" || themeVariant === "midnight");
    root.classList.toggle("midnight", themeVariant === "midnight");
    root.classList.toggle("eyecare", themeVariant === "eyecare");
    localStorage.setItem(THEME_STORAGE_KEY, themeMode);
  }, [themeVariant, themeMode]);

  useEffect(() => {
    localStorage.setItem(LIGHT_THEME_STORAGE_KEY, lightThemeMode);
  }, [lightThemeMode]);

  useEffect(() => {
    localStorage.setItem(DARK_THEME_STORAGE_KEY, darkThemeMode);
  }, [darkThemeMode]);

  useEffect(() => {
    // Tauri window theme only understands light/dark/null; map eyecare to light
    // so the native chrome (titlebar, scrollbars) stays in the light family.
    const nativeTheme =
      themeMode === "system"
        ? null
        : themeMode === "dark" || themeMode === "midnight"
          ? "dark"
          : "light";
    getCurrentWindow().setTheme(nativeTheme).catch(console.error);
  }, [themeMode]);

  useEffect(() => {
    // Cmd+W 收起窗口（隐藏到 Dock），仅 macOS 启用：隐藏后点 Dock 图标可唤回
    // （见 lib.rs Reopen）。其他平台没有 Dock/托盘唤回入口，隐藏后窗口会丢失，故不启用。
    // 在捕获阶段拦截，先于 xterm 等组件的 keydown 处理，避免被吞掉。
    if (APP_PLATFORM !== "macos") return;
    function handleHideWindow(event: KeyboardEvent) {
      if (!isHideWindowShortcut(event, APP_PLATFORM)) return;
      event.preventDefault();
      // 走后端命令收起窗口：全屏时需先退出全屏再隐藏，否则会留下黑屏的空 Space。
      invoke("hide_main_window").catch(console.error);
    }
    window.addEventListener("keydown", handleHideWindow, true);
    return () => window.removeEventListener("keydown", handleHideWindow, true);
  }, []);

  useEffect(() => {
    // Cmd+K (macOS) / Alt+K (其他平台) 切换看板浮层。全平台启用——平台差异由
    // isToggleKanbanShortcut 内部处理（非 mac 用 Alt 以避开终端 Ctrl+K / Ctrl+Shift+C）。
    // 捕获阶段拦截，先于 xterm 处理；浮层内的 Esc 关闭仍由 KanbanView 自己负责。
    function handleToggleKanban(event: KeyboardEvent) {
      if (!isToggleKanbanShortcut(event, APP_PLATFORM)) return;
      event.preventDefault();
      setShowKanban((prev) => !prev);
    }
    window.addEventListener("keydown", handleToggleKanban, true);
    return () => window.removeEventListener("keydown", handleToggleKanban, true);
  }, []);

  useEffect(() => {
    localStorage.setItem("lingmiao:terminalFontSize", String(terminalFontSize));
  }, [terminalFontSize]);

  useEffect(() => {
    let cancelled = false;
    invoke<{ terminal_scrollback?: unknown; open_file_panel_on_project_open?: unknown }>(
      "load_app_settings",
    )
      .then((settings) => {
        if (cancelled) return;
        setTerminalScrollbackState(clampTerminalScrollback(settings.terminal_scrollback));
        if (typeof settings.open_file_panel_on_project_open === "boolean") {
          setOpenFilePanelOnOpen(settings.open_file_panel_on_project_open);
        }
      })
      .catch(() => {
        /* 默认 1000 已经在 state 初值,无需 fallback */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // CloudCLI 地址：三级回退在 Rust 侧（配置 > 服务 marker > 默认），这里只取结果。
  // 失败就留 undefined，「在浏览器中打开」按钮自己会禁用。
  useEffect(() => {
    let cancelled = false;
    invoke<{ configured: boolean; baseUrl: string }>("cloudcli_config_status")
      .then((status) => {
        if (!cancelled) setCloudCliBaseUrl(status.baseUrl || undefined);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("lingmiao:taskDisplayWindow", String(taskDisplayWindow));
  }, [taskDisplayWindow]);

  useEffect(() => {
    localStorage.setItem(ATTENTION_BADGE_KEY, attentionBadge ? "1" : "0");
  }, [attentionBadge]);

  useEffect(() => {
    const value = uiFontFamily.trim() || DEFAULT_UI_FONT;
    localStorage.setItem("lingmiao:uiFontFamily", value);
    document.documentElement.style.setProperty("--font-ui", value);
  }, [uiFontFamily]);

  useEffect(() => {
    const trimmed = monoFontFamily.trim();
    const effective = trimmed || getDefaultMonoFont();
    // 用户没显式自定义时不写入 localStorage,避免把默认值固化、
    // 导致后续改默认对老用户失效（这正是历史 bug 的根因）。
    if (!trimmed || isAutoDefaultMonoFont(trimmed)) {
      localStorage.removeItem("lingmiao:monoFontFamily");
    } else {
      localStorage.setItem("lingmiao:monoFontFamily", trimmed);
    }
    document.documentElement.style.setProperty("--font-mono", effective);
  }, [monoFontFamily]);

  const handleThemeModeChange = useCallback((mode: ThemeMode) => {
    if (isLightThemeMode(mode)) setLightThemeMode(mode);
    if (isDarkThemeMode(mode)) setDarkThemeMode(mode);
    setThemeMode(mode);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setThemeMode((currentMode) => {
      return getNextThemeMode(currentMode, systemPrefersDark, lightThemeMode, darkThemeMode);
    });
  }, [darkThemeMode, lightThemeMode, systemPrefersDark]);

  useEffect(() => {
    if (!CLOUDCLI_ENABLED) return;
    const manual = () => {
      requestRescan(true);
      if (activeProject) showToast(t("cloudcli.startup.queued"), "warning");
    };
    const connected = () => requestRescan(false);
    window.addEventListener(CLOUDCLI_RESCAN_EVENT, manual);
    window.addEventListener(CLOUDCLI_CONNECTION_SAVED_EVENT, connected);
    return () => {
      window.removeEventListener(CLOUDCLI_RESCAN_EVENT, manual);
      window.removeEventListener(CLOUDCLI_CONNECTION_SAVED_EVENT, connected);
    };
  }, [requestRescan, activeProject, showToast, t]);

  // Re-scan only at the welcome screen. Do not destroy a user's active chat
  // WebView or local maintenance terminal just because settings changed.
  useEffect(() => {
    if (!rescanPending || initializing || startupError || activeProject || gitImportOpen || projectDialogOpen) return;
    setRescanPending(false);
    setInitializing(true);
    setStartupRun((previous) => previous + 1);
  }, [rescanPending, initializing, startupError, activeProject, gitImportOpen, projectDialogOpen]);

  useEffect(() => {
    if (!CLOUDCLI_ENABLED || initializing || activeProject || !recovery.error || retryCount.current >= 2 ||
        !["cloudcli.workspace.unreachable", "cloudcli.login.unreachable", "cloudcli.startup.scanTimeout",
          "cloudcli.startup.serviceUnavailable"].includes(recovery.error)) return;
    const timer = window.setTimeout(() => { retryCount.current++; requestRescan(false); }, retryCount.current === 0 ? 20_000 : 60_000);
    return () => window.clearTimeout(timer);
  }, [initializing, activeProject, recovery.error, requestRescan]);

  useEffect(() => {
    if (startupStarted.current === startupRun) return;
    startupStarted.current = startupRun;
    const forced = forceScan.current;
    forceScan.current = false;
    setRecovery({ stage: "read" });
    async function init() {
      // Load projects from ~/.lingmiao/projects.json
      await projectWriteQueue;
      const loadedProjects = await invoke<Project[]>("load_projects");

      // 仅在首次升级到拖拽版本时做一次性顺序迁移:若 projects.json 不是
      // id 升序(老版本 handleOpen 把新项目插到首位,所以多半是降序),
      // 重排成 id 升序并落盘,与旧版 railProjects 的视觉顺序保持一致。
      // 之后顺序由用户拖拽决定,不再触发此分支。
      const alreadyOrdered =
        readWithLegacyKey(RAIL_PROJECTS_ORDERED_KEY, LEGACY_RAIL_PROJECTS_ORDERED_KEY) === "1";
      let projectsForState =
        alreadyOrdered || isProjectsIdAscending(loadedProjects)
          ? loadedProjects
          : [...loadedProjects].sort((a, b) => Number(a.id) - Number(b.id));
      // Load tasks for all known projects。allSettled 隔离单项目失败:
      // 一个 tasks.json 损坏不能让所有项目的任务在 UI 里消失(Promise.all
      // 整体 reject 曾造成这个假象),失败项目单独提示并禁止写盘。
      const results = await Promise.allSettled(
        loadedProjects.map((p) => invoke<Task[]>("load_project_tasks", { projectId: p.id })),
      );
      const chunks: Task[][] = [];
      results.forEach((result, i) => {
        if (result.status === "fulfilled") {
          chunks.push(result.value);
          return;
        }
        const project = loadedProjects[i];
        taskPersistBlockedProjectIds.add(project.id);
        console.error(result.reason);
        showToast(t("toast.loadTasksFailed", { name: project.name, error: String(result.reason) }));
      });
      const activeTaskIds = new Set(await invoke<string[]>("get_active_task_ids"));
      const { tasks: loadedTasks, changedProjectIds } = normalizeInterruptedTasksOnStartup(
        chunks.flat(),
        activeTaskIds,
      );
      setTasks(loadedTasks);
      let report: StartupRecovery = { stage: "read" };
      let scanKey: string | undefined;
      let scanCompleted = false;
      if (CLOUDCLI_ENABLED) {
        const stage = (next: Partial<StartupRecovery>) => {
          report = { ...report, ...next };
          setRecovery(report);
        };
        try {
          stage({ stage: "service" });
          let context = await invoke<StartupContext>("cloudcli_startup_context");
          stage({ context });
          let service = await invoke<NonNullable<StartupRecovery["service"]>>("cloudcli_service_status");
          stage({ service });
          if (!context.nativeHome) throw new Error("cloudcli.startup.isolatedHome");
          if (!service.running) {
            try { await invoke("cloudcli_ensure_service"); }
            catch (cause) { stage({ serviceError: cause instanceof Error ? cause.message : String(cause) }); }
            service = await invoke<NonNullable<StartupRecovery["service"]>>("cloudcli_service_status");
            context = await invoke<StartupContext>("cloudcli_startup_context");
            stage({ service, context });
          }
          stage({ stage: "auth" });
          if (!context.credentialsSaved) throw new Error("cloudcli.credentials.missing");
          // The saved address can be different from the marker. The backend
          // verifies its exact local scope; never copy a remote project here.
          scanKey = startupScope(context);
          let fullScan = true;
          try {
            if (forced) localStorage.removeItem(scanKey);
            fullScan = forced || localStorage.getItem(scanKey) !== "1";
          } catch { /* retry on next launch */ }
          stage({ stage: "scan", fullScan });
          const snapshot = await invoke<StartupSnapshot>("cloudcli_startup_scan", { synchronize: fullScan });
          if (!snapshot || !Array.isArray(snapshot.projects) || !snapshot.discoveredPaths || !snapshot.canonicalProjectPaths ||
              snapshot.target !== "local" || snapshot.accountUsername !== context.accountUsername ||
              snapshot.baseUrl.replace(/\\/+$/, "") !== context.baseUrl.trim().replace(/\\/+$/, "")) {
            throw new Error("cloudcli.workspace.reassociationRequired");
          }
          stage({ stage: "associate", discovered: snapshot.projects.length });
          projectsForState = planStartupAssociations(projectsForState, snapshot, loadedTasks, activeTaskIds,
            taskPersistBlockedProjectIds, { importMissing: fullScan });
          scanCompleted = true;
        } catch (cause) {
          stage({ error: cause instanceof Error ? cause.message : String(cause) });
        }
      } else {
        changedProjectIds.forEach((projectId) => persistProjectTasksQuietly(projectId, loadedTasks));
      }
      if (projectsForState !== loadedProjects) {
        const saved = await persistProjects(projectsForState, showToast, formatSaveProjectsError);
        if (!saved) {
          projectsForState = loadedProjects;
          scanCompleted = false;
          report = { ...report, error: "cloudcli.startup.saveFailed" };
        }
        else if (!alreadyOrdered) localStorage.setItem(RAIL_PROJECTS_ORDERED_KEY, "1");
      } else if (!alreadyOrdered) localStorage.setItem(RAIL_PROJECTS_ORDERED_KEY, "1");
      if (scanCompleted && scanKey) {
        try { localStorage.setItem(scanKey, "1"); } catch { /* no durable completion marker */ }
      }
      projectsRef.current = projectsForState;
      setProjects(projectsForState);
      setRecovery({ ...report, stage: "done",
        linked: projectsForState.filter((p) => !!p.cloudCliAssociation).length,
        unlinked: projectsForState.filter((p) => !p.cloudCliAssociation).length,
        added: Math.max(0, projectsForState.length - loadedProjects.length),
      });
    }

    void init().catch((cause: unknown) => {
      console.error(cause);
      setStartupError(String(cause));
    }).finally(() => setInitializing(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startupRun]);

  // Tauri event listeners (agent-output is handled inside useTerminalManager)
  useEffect(() => {
    const p1 = listen<{ task_id: string; status: TaskStatus; failure_reason?: string }>(
      "task-status",
      (e) => {
        const { task_id, status, failure_reason } = e.payload;
        updateTaskStatus(task_id, status, undefined, failure_reason);
        if (!isActiveTaskStatus(status)) {
          tm.removeTaskBuffers([task_id]);
        }
        if (status === "done") scheduleForDoneTask(task_id);
      },
    );
    const p2 = listen<{ task_id: string; session_id: string; session_path: string }>(
      "task-session",
      (e) => {
        const { task_id, session_id, session_path } = e.payload;
        updateTaskSession(task_id, session_id, session_path);
      },
    );
    const p3 = listen<{ task_id: string; happy_session_id: string }>(
      "task-happy-session",
      (e) => {
        const { task_id, happy_session_id } = e.payload;
        updateTaskHappySession(task_id, happy_session_id);
      },
    );
    return () => {
      p1.then((fn) => fn());
      p2.then((fn) => fn());
      p3.then((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function importProjectByPath(path: string) {
    const existing = projects.find((p) => p.path === path);
    const project: Project = existing
      ? { ...existing, lastOpenedAt: Date.now() }
      : { id: `${Date.now()}`, name: deriveProjectName(path), path, lastOpenedAt: Date.now() };
    setProjects((prev) => {
      const next = existing ? prev.map((p) => (p.path === path ? project : p)) : [project, ...prev];
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
    setActiveProject(project);
    mountProject(project.id);
    updateProjectView(project.id, createDefaultProjectViewState());
    invoke("init_project_config", { projectPath: path }).catch((e: unknown) => {
      showToast(t("toast.initProjectConfigFailed", { error: String(e) }), "warning");
    });
    // 打开项目时维护项目级 .gitignore（best-effort，静默）
    invoke("sync_project_gitignore", { projectPath: path }).catch(() => {});
  }

  function handleImportGit() {
    setGitImportOpen(true);
  }

  async function handleGitCloneImport(gitUrl: string, parentDir: string) {
    const path = await invoke<string>("clone_repository", { gitUrl, parentDir });
    importProjectByPath(path);
    setGitImportOpen(false);
  }

  async function handleOpen() {
    setProjectDialogOpen(true);
    try {
      const selected = await openDialog({ directory: true, multiple: false });
      if (!selected) return;
      importProjectByPath(selected as string);
    } finally { setProjectDialogOpen(false); }
  }

  function handleProjectClick(project: Project) {
    const updated = { ...project, lastOpenedAt: Date.now() };
    setProjects((prev) => {
      const next = prev.map((p) => (p.id === project.id ? updated : p));
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
    setActiveProject(updated);
    mountProject(updated.id);
    invoke("init_project_config", { projectPath: project.path }).catch((e: unknown) => {
      showToast(t("toast.initProjectConfigFailed", { error: String(e) }), "warning");
    });
    // 切换项目时维护项目级 .gitignore（best-effort，静默）
    invoke("sync_project_gitignore", { projectPath: project.path }).catch(() => {});
  }

  function handleBack() {
    setActiveProject(null);
  }

  function rejectManagedLocalExecution(projectId: string): boolean {
    if (!CLOUDCLI_ENABLED && !isCloudCliManagedProject(projectsRef.current.find((p) => p.id === projectId))) return false;
    showToast(t("cloudcli.workspace.localExecutionRetired"), "warning");
    return true;
  }

  function invokeRunTask(task: Task, projectPath: string, images: string[], texts: string[] = []) {
    if (rejectManagedLocalExecution(task.projectId)) {
      updateTaskStatus(task.id, "interrupted");
      return;
    }
    invoke("run_task", {
      taskId: task.id,
      projectPath,
      prompt: task.prompt,
      agent: task.agent,
      permissionMode: task.permissionMode,
      model: task.model,
      reasoningEffort: task.reasoningEffort,
      images,
      texts,
      cols: tm.terminalSizeRef.current.cols,
      rows: tm.terminalSizeRef.current.rows,
      onOutput: tm.createOutputChannel(task.id),
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      tm.writeErrorToTerminal(task.id, `\r\nError: ${msg}\r\n`);
      updateTaskStatus(task.id, "failed", undefined, msg);
    });
  }

  async function handleSubmitTask(
    project: Project,
    {
      prompt,
      agent,
      permissionMode,
      model,
      reasoningEffort,
      images,
      texts,
      immediate,
      launchMode,
      baseBranch,
      repoPath,
    }: {
      prompt: string;
      agent: AgentType;
      permissionMode: PermissionMode;
      model?: string;
      reasoningEffort?: string;
      images: string[];
      texts: string[];
      immediate: boolean;
      launchMode: "local" | "worktree";
      baseBranch: string;
      /** 任务关联的 git 根（worktree 创建于此目录的 .lingmiao/worktrees）。
       *  缺省时回落 project.path，向后兼容老调用方。 */
      repoPath?: string;
    },
  ) {
    if (rejectManagedLocalExecution(project.id)) return;
    const effectiveRepoPath = repoPath ?? project.path;
    const taskId = `${Date.now()}`;

    if (launchMode === "worktree" && !baseBranch) {
      showToast(t("toast.worktreeBaseRequired"), "warning");
      return;
    }

    // 1) 立即把任务推到 state 让 view 切到 RunningView。worktree 字段先留空，
    //    避免 await create_task_worktree 期间用户停留在 NewTaskView，让人误以为没反应。
    const now = Date.now();
    const baseTask: Task = {
      id: taskId,
      projectId: project.id,
      prompt,
      name: prompt ? undefined : `task-${taskId}`,
      agent,
      permissionMode,
      model,
      reasoningEffort,
      status: immediate ? "pending" : "todo",
      createdAt: now,
      updatedAt: now,
    };
    setTasks((prev) => {
      const next = [baseTask, ...prev];
      persistProjectTasks(baseTask.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
    setActiveProject(project);
    mountProject(project.id);
    updateProjectView(project.id, { selectedTaskId: taskId, isNewTask: false });

    if (!immediate) return;

    // 2) 终端 buffer 在 PTY 启动前就要建好，否则首批输出会进不来 buffer。
    tm.resetTaskTerminal(taskId);

    // 3) 如果是 worktree 模式，先创建 worktree，成功后把字段补回 task 再启动 PTY。
    let worktreePath: string | undefined;
    let worktreeBranch: string | undefined;
    let resolvedBaseBranch: string | undefined;

    if (launchMode === "worktree") {
      try {
        const created = await invoke<{
          worktreePath: string;
          worktreeBranch: string;
          baseBranch: string;
        }>("create_task_worktree", {
          projectPath: project.path,
          repoPath: effectiveRepoPath,
          taskId,
          baseBranch,
        });
        worktreePath = created.worktreePath;
        worktreeBranch = created.worktreeBranch;
        resolvedBaseBranch = created.baseBranch;

        setTasks((prev) => {
          const next = prev.map((tk) =>
            tk.id === taskId
              ? {
                  ...tk,
                  worktreePath,
                  worktreeBranch,
                  baseBranch: resolvedBaseBranch,
                  worktreeRepo: effectiveRepoPath,
                }
              : tk,
          );
          persistProjectTasks(baseTask.projectId, next, showToast, formatSaveTasksError);
          return next;
        });
      } catch (e) {
        showToast(t("toast.worktreeCreateFailed", { error: String(e) }), "error");
        // 回滚刚加的占位 task
        setTasks((prev) => {
          const next = prev.filter((tk) => tk.id !== taskId);
          persistProjectTasks(baseTask.projectId, next, showToast, formatSaveTasksError);
          return next;
        });
        tm.removeTaskBuffers([taskId]);
        return;
      }
    }

    // Agent cwd 恒为 project.path（workspace 根）——多 repo 项目下 agent 才能同时看到所有 sub-repo。
    // sub-repo picker（effectiveRepoPath）只用于 git 面板 / branch bar / worktree 落地位置，
    // 不参与 agent 启动路径；worktree 模式仍以 worktree 路径为 cwd（隔离语义生效）。
    invokeRunTask(
      {
        ...baseTask,
        worktreePath,
        worktreeBranch,
        baseBranch: resolvedBaseBranch,
        worktreeRepo: worktreePath ? effectiveRepoPath : undefined,
      },
      worktreePath ?? project.path,
      images,
      texts,
    );
    // 启动后若无标题，基于 prompt 静默自动生成
    maybeAutoGenerateTaskName(baseTask, project);
  }

  function handleRunTodoTask(task: Task) {
    if (rejectManagedLocalExecution(task.projectId)) return;
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;

    setTasks((prev) => {
      const next = prev.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: "pending" as TaskStatus,
              updatedAt: Date.now(),
              attentionRequestedAt: undefined,
            }
          : t,
      );
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
    tm.resetTaskTerminal(task.id);
    updateProjectView(task.projectId, { selectedTaskId: task.id, isNewTask: false });
    invokeRunTask(task, task.worktreePath ?? project.path, []);
    // 启动后若无标题，基于 prompt 静默自动生成
    maybeAutoGenerateTaskName(task, project);
  }

  function markTaskWorktreeDiscarded(taskId: string) {
    setTasks((prev) => {
      const task = prev.find((x) => x.id === taskId);
      if (!task) return prev;
      const next = prev.map((x) => (x.id === taskId ? { ...x, worktreeDiscarded: true } : x));
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
  }

  async function handleMergeWorktree(taskId: string) {
    const task = tasks.find((x) => x.id === taskId);
    if (!task || !task.worktreePath || !task.worktreeBranch || !task.baseBranch) return;
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;
    try {
      await invoke("merge_task_worktree", {
        projectPath: project.path,
        repoPath: task.worktreeRepo ?? project.path,
        worktreePath: task.worktreePath,
        branch: task.worktreeBranch,
        baseBranch: task.baseBranch,
      });
      // 合并成功后顺手把 worktree 与分支清掉，避免遗留残留
      await invoke("remove_task_worktree", {
        projectPath: project.path,
        repoPath: task.worktreeRepo ?? project.path,
        worktreePath: task.worktreePath,
        branch: task.worktreeBranch,
      }).catch(() => {});
      markTaskWorktreeDiscarded(taskId);
    } catch (e) {
      showToast(t("toast.worktreeMergeFailed", { error: String(e) }), "error");
    }
  }

  async function handleDiscardWorktree(taskId: string) {
    const task = tasks.find((x) => x.id === taskId);
    if (!task || !task.worktreePath || !task.worktreeBranch) return;
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;
    const ok = await confirm(t("task.discardWorktreePrompt", { branch: task.worktreeBranch }), {
      title: t("task.discardWorktreeTitle"),
      kind: "warning",
    });
    if (!ok) return;
    try {
      await invoke("remove_task_worktree", {
        projectPath: project.path,
        repoPath: task.worktreeRepo ?? project.path,
        worktreePath: task.worktreePath,
        branch: task.worktreeBranch,
      });
      markTaskWorktreeDiscarded(taskId);
    } catch (e) {
      showToast(t("toast.worktreeDiscardFailed", { error: String(e) }), "error");
    }
  }

  function handleCancelTask(taskId: string) {
    delete pendingResumeStartsRef.current[taskId];
    const task = tasks.find((t) => t.id === taskId);
    const project = projects.find((p) => p.id === task?.projectId);
    const projectPath = task?.worktreePath ?? project?.path ?? "";
    invoke("cancel_task", { taskId, projectPath }).catch((e: unknown) => {
      showToast(t("toast.cancelTaskFailed", { error: String(e) }));
    });
  }

  /**
   * 本地放手：终止自己的子进程并置 `handed_off`。**不**调 CloudCLI 的 handoff 端点。
   *
   * 两个调用方共用：用户主动切走（之后还要 POST /handoff 标记归属），以及对账
   * 发现被抢（归属已经是对方的了，再 POST 会撞 409 ALREADY_HANDED_OFF）。
   */
  async function releaseTaskLocally(taskId: string): Promise<boolean> {
    delete pendingResumeStartsRef.current[taskId];
    const task = tasks.find((t) => t.id === taskId);
    const project = projects.find((p) => p.id === task?.projectId);
    const projectPath = task?.worktreePath ?? project?.path ?? "";
    // 先让本地进程死掉，再改状态——顺序反了会在 UI 上出现「已转交但进程还在跑」。
    // 返回值是「真的杀到了活进程吗」：对账可能对早已无进程的任务走这条路。
    const terminated = await invoke<boolean>("hand_off_task", { taskId, projectPath });
    updateTaskStatus(taskId, "handed_off", { handedOffAt: Date.now() });
    tm.removeTaskBuffers([taskId]);
    return terminated;
  }

  /** 用户在灵妙里主动把驱动权交给 CloudCLI。 */
  async function handleHandOffTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (task && rejectManagedLocalExecution(task.projectId)) return;
    if (!task?.claudeSessionId) {
      showToast(t("handoff.switchUnavailable"), "warning");
      return;
    }
    // 先确认凭据在位，再动进程。缺凭据时转交注定失败，而杀进程不可逆——
    // 「失败不回滚」是针对「试过而失败」的取舍，不是明知不可能还去杀。
    const configStatus = await invoke<{ configured: boolean }>("cloudcli_config_status").catch(
      () => null,
    );
    const gate = canStartHandOff(configStatus);
    if (!gate.ok) {
      showToast(t(gate.messageKey), "warning");
      return;
    }
    if (rejectManagedLocalExecution(task.projectId)) return;
    try {
      await releaseTaskLocally(taskId);
    } catch (e: unknown) {
      showToast(t("handoff.failed", { error: String(e) }), "error");
      return;
    }
    // 顺手把任务名写到对方的会话上，这样用户切过去时看到的是同一个名字，而不是
    // CloudCLI 从第一条提示词提的标题。**在标记归属之前**：这一步失败只是名字不同步
    // （无害），而归属标记是整个转交的目的，不该让一个装饰性的动作挡在它前面。
    //
    // `void` 吞掉结果是刻意的：名字没写上不值得在转交成功时弹一个警告，而用户真要
    // 对齐名字时设置面板里有那个按钮。
    if (task.name?.trim()) {
      void invoke("cloudcli_sync_session_names", {
        items: [{ sessionId: cloudCliSessionIdFor(task), name: task.name.trim() }],
      }).catch(() => {});
    }
    // 标记归属失败**不回滚**：进程已经没了，退不回去。状态仍是 handed_off，
    // 提示用户去 CloudCLI 上手动接管即可。
    try {
      await invoke("cloudcli_hand_off_session", { sessionId: cloudCliSessionIdFor(task) });
    } catch (e: unknown) {
      // 走 describeHandoffError 而不是 String(e)：这条路径经 cached_or_fresh_token
      // 到 fetch_token，后者的错误串是纯 i18n key，裸着插进句子用户会看到
      // 「…没记上归属：cloudcli.login.unreachable」。
      showToast(t("handoff.markFailed", { error: describeHandoffError(e, t) }), "warning");
    }
  }

  // 窗口重获焦点时与 CloudCLI 对一次账：对方若已标记持有而我这边还当成自己的，
  // 立即放手（不询问），消除双写窗口；对方若交回了则落到 interrupted 等用户 resume。
  useHandoffReconciliation({
    // The old bridge is local-only and cannot interpret a scoped remote project.
    tasks: CLOUDCLI_ENABLED ? [] : tasks.filter((task) => !isCloudCliManagedProject(projects.find((p) => p.id === task.projectId))),
    onHandOff: async (taskId) => {
      try {
        // 文案按「是否真有活进程」分流——对一个早已没有进程的任务说
        // 「本地进程已停止」是假话。
        const terminated = await releaseTaskLocally(taskId);
        // success 而非 warning：自动放手是正常协作流程（用户自己在手机上点的接管），
        // 警告色会让人以为出错了。
        showToast(
          t(terminated ? "handoff.autoReleased" : "handoff.autoReleasedNoProcess"),
          "success",
        );
      } catch (e: unknown) {
        showToast(t("handoff.failed", { error: String(e) }), "error");
      }
    },
    onInterrupt: (taskId) => updateTaskStatus(taskId, "interrupted"),
    onHandBackBlockedReason: (taskId, reasonKey) =>
      setHandBackBlocked((prev) => {
        if ((prev[taskId] ?? null) === reasonKey) return prev;
        const next = { ...prev };
        if (reasonKey) next[taskId] = reasonKey;
        else delete next[taskId];
        return next;
      }),
  });

  /** 把驱动权接回本地：先问对方能不能交回，再 resume。 */
  async function handleHandBackTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (task && rejectManagedLocalExecution(task.projectId)) return;
    if (!task?.claudeSessionId) {
      handleResumeTask(taskId);
      return;
    }
    let eligibility: HandoffEligibility | null;
    try {
      eligibility = await invoke<HandoffEligibility | null>("cloudcli_handoff_eligibility", {
        sessionId: cloudCliSessionIdFor(task),
      });
    } catch {
      // 查不到就按「无结论」处理：本地 resume 不依赖对方的标记，
      // 服务没开时不该把用户锁死在 handed_off 里。
      eligibility = null;
    }
    if (rejectManagedLocalExecution(task.projectId)) return;
    const outcome = resolveHandBackOutcome(eligibility);
    if (outcome.kind === "blocked") {
      showToast(t(outcome.messageKey), "warning");
      return;
    }
    if (outcome.kind === "proceed") {
      try {
        await invoke("cloudcli_hand_back_session", { sessionId: cloudCliSessionIdFor(task) });
      } catch (e: unknown) {
        // 交回标记失败不阻断本地 resume——resume 起的是我们自己的进程。
        showToast(t("handoff.markFailed", { error: describeHandoffError(e, t) }), "warning");
      }
    }
    handleResumeTask(taskId);
  }

  function invokeResumeTask(task: Task, project: Project, agent: AgentType, sessionId: string) {
    if (rejectManagedLocalExecution(task.projectId)) {
      updateTaskStatus(task.id, "interrupted");
      return;
    }
    invoke("resume_task", {
      taskId: task.id,
      projectPath: task.worktreePath ?? project.path,
      agent,
      sessionId,
      prompt: task.prompt,
      permissionMode: task.permissionMode,
      model: task.model,
      reasoningEffort: task.reasoningEffort,
      cols: tm.terminalSizeRef.current.cols,
      rows: tm.terminalSizeRef.current.rows,
      onOutput: tm.createOutputChannel(task.id),
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      tm.writeErrorToTerminal(task.id, `\r\nError: ${msg}\r\n`);
      updateTaskStatus(task.id, "failed", undefined, msg);
    });
  }

  function handleResumeTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task || rejectManagedLocalExecution(task.projectId)) return;
    // agent 与 sessionId 由 resolveResumeTarget 统一决定（happy 走 happy resume）。
    const { agent, sessionId } = resolveResumeTarget(task);
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;

    // Reset task status, clear buffer, and bump run counter to remount the terminal
    setTasks((prev) => {
      const next = prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              status: "pending" as TaskStatus,
              updatedAt: Date.now(),
              attentionRequestedAt: undefined,
            }
          : t,
      );
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
    tm.resetTaskTerminal(taskId);
    setTaskRunCounts((prev) => ({ ...prev, [taskId]: (prev[taskId] ?? 0) + 1 }));

    pendingResumeStartsRef.current[taskId] = () => {
      invokeResumeTask(task, project, agent, sessionId);
    };
  }

  function invokeForkTask(task: Task, project: Project, sourceSessionId: string) {
    if (rejectManagedLocalExecution(task.projectId)) {
      updateTaskStatus(task.id, "interrupted");
      return;
    }
    invoke("fork_task", {
      taskId: task.id,
      projectPath: project.path,
      agent: task.agent,
      sourceSessionId,
      permissionMode: task.permissionMode,
      model: task.model,
      reasoningEffort: task.reasoningEffort,
      cols: tm.terminalSizeRef.current.cols,
      rows: tm.terminalSizeRef.current.rows,
      onOutput: tm.createOutputChannel(task.id),
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      tm.writeErrorToTerminal(task.id, `\r\nError: ${msg}\r\n`);
      updateTaskStatus(task.id, "failed", undefined, msg);
    });
  }

  function handleForkTask(sourceTaskId: string, requestedName: string) {
    const sourceTask = tasks.find((task) => task.id === sourceTaskId);
    if (!sourceTask || rejectManagedLocalExecution(sourceTask.projectId)) return;
    if (sourceTask.worktreePath) {
      showToast(t("running.forkWorktreeUnsupported"), "warning");
      return;
    }

    const sourceSessionId =
      sourceTask.agent === "codex" ? sourceTask.codexSessionId : sourceTask.claudeSessionId;
    if (!sourceSessionId) {
      showToast(t("running.forkUnavailable"), "warning");
      return;
    }
    const name = requestedName.trim();
    if (!name) return;
    const project = projects.find((candidate) => candidate.id === sourceTask.projectId);
    if (!project) return;

    const now = Date.now();
    const forkedTask: Task = {
      id: `${now}`,
      projectId: sourceTask.projectId,
      name,
      prompt: "",
      agent: sourceTask.agent,
      permissionMode: sourceTask.permissionMode,
      model: sourceTask.model,
      reasoningEffort: sourceTask.reasoningEffort,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };

    setTasks((prev) => {
      const next = [forkedTask, ...prev];
      persistProjectTasks(forkedTask.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
    setActiveProject(project);
    mountProject(project.id);
    updateProjectView(project.id, { selectedTaskId: forkedTask.id, isNewTask: false });
    tm.resetTaskTerminal(forkedTask.id);
    invokeForkTask(forkedTask, project, sourceSessionId);
  }

  async function handleReconnectTask(taskId: string) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task || rejectManagedLocalExecution(task.projectId)) return;
    const { sessionId } = resolveResumeTarget(task);
    if (!sessionId) {
      showToast(t("running.resumeUnavailable"), "warning");
      return;
    }

    try {
      await invoke("reset_task_process", { taskId });
    } catch (e: unknown) {
      showToast(t("toast.resetTaskFailed", { error: String(e) }));
      return;
    }
    handleResumeTask(taskId);
  }

  function handleMarkTaskDone(taskId: string) {
    delete pendingResumeStartsRef.current[taskId];
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    if (isLiveTerminalTaskStatus(task.status)) {
      const project = projects.find((p) => p.id === task.projectId);
      const projectPath = task.worktreePath ?? project?.path ?? "";
      // happy 任务「标记完成」映射到 happy 归档（等价 web/mobile 的 Archive）：
      // 先打服务端 archive 端点把会话移入「已归档」，再 complete_task 以 SIGTERM
      // 优雅终止子进程清 running 僵尸态。归档不影响后续 resume——`happy resume
      // <cuid>` 会自动解归档并重连（reconnect 分支置 lifecycleState=running）。
      // archive 失败仅提示，不阻断完成流程。
      const archiveFirst =
        task.agent === "happy" && task.happySessionId
          ? invoke("happy_archive_session", { sessionId: task.happySessionId }).catch(
              (e: unknown) => {
                showToast(t("toast.happyArchiveFailed", { error: String(e) }), "warning");
              }
            )
          : Promise.resolve();
      archiveFirst
        .then(() => invoke("complete_task", { taskId, projectPath }))
        .then(() => {
          tm.removeTaskBuffers([taskId]);
          scheduleForDoneTask(taskId);
        })
        .catch((e: unknown) => {
          showToast(t("toast.completeTaskFailed", { error: String(e) }));
        });
      return;
    }

    updateTaskStatus(taskId, "done");
    tm.removeTaskBuffers([taskId]);
    scheduleForDoneTask(taskId);
  }

  function cleanupTaskWorktree(task: Task, projectPath: string) {
    if (!task.worktreePath || !task.worktreeBranch || task.worktreeDiscarded) return;
    invoke("remove_task_worktree", {
      projectPath,
      repoPath: task.worktreeRepo ?? projectPath,
      worktreePath: task.worktreePath,
      branch: task.worktreeBranch,
    }).catch((e: unknown) => {
      showToast(t("toast.worktreeDiscardFailed", { error: String(e) }), "warning");
    });
  }

  function deleteTasks(taskIds: string[]) {
    if (taskIds.length === 0) return;

    setTasks((prev) => {
      const toDelete = new Set(taskIds);
      const deletingTasks = prev.filter((task) => toDelete.has(task.id));

      if (deletingTasks.length === 0) return prev;

      taskIds.forEach((taskId) => {
        delete pendingResumeStartsRef.current[taskId];
      });

      deletingTasks
        .filter((task) => isActiveTaskStatus(task.status))
        .forEach((task) => {
          const proj = projects.find((p) => p.id === task.projectId);
          const projectPath = task.worktreePath ?? proj?.path ?? "";
          invoke("cancel_task", { taskId: task.id, projectPath })
            .catch((e: unknown) => {
              showToast(t("toast.cancelTaskFailed", { error: String(e) }));
            })
            .finally(() => {
              if (proj) cleanupTaskWorktree(task, proj.path);
            });
        });

      deletingTasks
        .filter((task) => !isActiveTaskStatus(task.status))
        .forEach((task) => {
          const proj = projects.find((p) => p.id === task.projectId);
          if (proj) cleanupTaskWorktree(task, proj.path);
        });

      // happy 任务：删除任务时同步**永久删除**服务端 happy 会话（DELETE /v1/sessions/{cuid}），
      // web/app 同步消失。不可逆。删除失败仅告警、不阻断本地任务删除（会话可能已在别处删除，
      // 后端对 404 亦视为幂等成功）。
      deletingTasks
        .filter((task) => task.agent === "happy" && task.happySessionId)
        .forEach((task) => {
          invoke("happy_delete_session", { sessionId: task.happySessionId }).catch(
            (e: unknown) => {
              showToast(t("toast.happyDeleteFailed", { error: String(e) }), "warning");
            },
          );
        });

      const next = prev.filter((task) => !toDelete.has(task.id));
      const affectedProjectIds = new Set(deletingTasks.map((t) => t.projectId));
      affectedProjectIds.forEach((pid) =>
        persistProjectTasks(pid, next, showToast, formatSaveTasksError),
      );
      return next;
    });

    tm.removeTaskBuffers(taskIds);
    setProjectViews((prev) => {
      const toDelete = new Set(taskIds);
      let changed = false;
      const next = { ...prev };

      for (const [projectId, view] of Object.entries(prev)) {
        if (view.selectedTaskId && toDelete.has(view.selectedTaskId)) {
          next[projectId] = { ...view, selectedTaskId: null, isNewTask: true };
          changed = true;
        }
      }

      return changed ? next : prev;
    });
  }

  async function handleDeleteTask(taskId: string) {
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;
    const promptPreview = `${task.prompt.slice(0, 100)}${task.prompt.length > 100 ? "..." : ""}`;
    const ok = await confirm(t("task.deletePrompt", { prompt: promptPreview }), {
      title: t("task.deleteTitle"),
      kind: "warning",
    });
    if (!ok) return;
    deleteTasks([taskId]);
  }

  async function handleDeleteAllTasks(project: Project) {
    const projectTaskIds = tasks
      .filter((task) => task.projectId === project.id)
      .map((task) => task.id);
    if (projectTaskIds.length === 0) return;
    const ok = await confirm(
      t("task.clearPrompt", { count: projectTaskIds.length, project: project.name }),
      {
        title: t("task.clearTitle"),
        kind: "warning",
      },
    );
    if (!ok) return;
    deleteTasks(projectTaskIds);
  }

  function handleToggleTaskStar(taskId: string) {
    setTasks((prev) => {
      const task = prev.find((t) => t.id === taskId);
      if (!task) return prev;
      const next = prev.map((t) => (t.id === taskId ? { ...t, starred: !t.starred } : t));
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
  }

  function handleRenameTask(taskId: string, name: string) {
    setTasks((prev) => {
      const task = prev.find((t) => t.id === taskId);
      if (!task) return prev;
      const next = prev.map((t) => (t.id === taskId ? { ...t, name: name || undefined } : t));
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
  }

  async function handleGenerateTaskName(taskId: string) {
    const task = tasks.find((x) => x.id === taskId);
    if (!task) return;
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;
    // 按 agent 选择对应字段，避免历史数据两个字段都有时取错
    const sessionPath =
      task.agent === "codex" ? (task.codexSessionPath ?? null) : (task.claudeSessionPath ?? null);
    await runGenerateTaskName(task, project, sessionPath, { silent: false });
  }

  /**
   * 标题生成的统一实现。手动点击（silent=false，失败弹 toast 并 throw）与
   * 启动时自动补全（silent=true，失败静默）共用同一并发护栏 shouldApplyGeneratedName。
   *
   * stage 决定 autoNamedDraftRef 的维护：
   * - "draft"：启动瞬间无会话上下文，写入后登记初版标题，等会话就绪再精修
   * - "refine" / "manual"：已是终版，注销登记不再精修
   */
  async function runGenerateTaskName(
    task: Task,
    project: Project,
    sessionPath: string | null,
    { silent, stage = "manual" }: { silent: boolean; stage?: "draft" | "refine" | "manual" },
  ) {
    const taskId = task.id;
    // 点击瞬间的快照，用于 await 完成后的并发校验（防止用户期间 rerun/resume/手改名）
    const expectedPriorName = task.name ?? "";
    const expectedPrompt = task.prompt;
    const expectedSessionPath = sessionPath;
    try {
      const name = await invoke<string>("generate_task_name", {
        projectPath: project.path,
        agent: task.agent,
        sessionPath,
        originalPrompt: task.prompt,
      });
      const trimmed = name.trim();
      if (!trimmed) return;

      // await 期间用户可能删除任务、改名、重跑、resume 进新 session → 在同一个
      // setTasks updater 内完成校验和写入，避免依赖 React 对 updater 的同步调度。
      setTasks((prev) => {
        const current = prev.find((x) => x.id === taskId);
        if (!current) return prev;
        if (
          !shouldApplyGeneratedName(current, {
            priorName: expectedPriorName,
            prompt: expectedPrompt,
            sessionPath: expectedSessionPath,
          })
        )
          return prev;

        // 初版标题登记待精修；终版（精修/手动）注销，避免会话再变动时又被覆盖
        if (stage === "draft") autoNamedDraftRef.current[taskId] = trimmed;
        else delete autoNamedDraftRef.current[taskId];

        const next = prev.map((x) => (x.id === taskId ? { ...x, name: trimmed || undefined } : x));
        persistProjectTasks(current.projectId, next, showToast, formatSaveTasksError);
        return next;
      });
    } catch (e) {
      if (silent) {
        // 自动生成失败不打扰用户（如未配置 ANTHROPIC_API_KEY），用户仍可手动重试
        console.warn("[autoGenerateTaskName] failed:", e);
        return;
      }
      showToast(t("task.generateNameFailed", { error: String(e) }), "error");
      throw e;
    }
  }

  /**
   * 任务启动时若尚无标题，基于 prompt 自动生成一个（session 此刻尚未就绪，传 null）。
   * 静默执行，不阻塞启动流程。产出的是初版标题，会话就绪后由 refine 阶段精修。
   */
  function maybeAutoGenerateTaskName(task: Task, project: Project) {
    if (task.name) return;
    void runGenerateTaskName(task, project, null, { silent: true, stage: "draft" });
  }

  /**
   * 会话首次就绪后，用 session 摘要重跑一次 haiku 精修标题。
   * 仅对「启动时自动生成的初版」生效——用户手改过、或原本就有名字的任务不动。
   */
  function maybeRefineAutoTaskName(task: Task, sessionPath: string) {
    const draftName = autoNamedDraftRef.current[task.id];
    if (!draftName || task.name !== draftName) return;
    const project = projects.find((p) => p.id === task.projectId);
    if (!project) return;
    // 认领后立即注销，防止 session 事件重复触发多次精修
    delete autoNamedDraftRef.current[task.id];
    void runGenerateTaskName(task, project, sessionPath, { silent: true, stage: "refine" });
  }

  function handleUpdateTodo(
    taskId: string,
    updates: { prompt: string; agent: AgentType; permissionMode: PermissionMode },
  ) {
    setTasks((prev) => {
      const task = prev.find((t) => t.id === taskId);
      if (!task || task.status !== "todo") return prev;
      const next = prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              ...updates,
              model: updates.agent === t.agent ? t.model : undefined,
              reasoningEffort: updates.agent === t.agent ? t.reasoningEffort : undefined,
            }
          : t,
      );
      persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      return next;
    });
  }

  async function handleDeleteProject(projectId: string) {
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    const ok = await confirm(t(CLOUDCLI_ENABLED ? "cloudcli.workspace.removeNavigationPrompt" : "task.deleteProjectPrompt", { project: project.name }), {
      title: t("task.deleteProjectTitle"),
      kind: "warning",
    });
    if (!ok) return;
    const projectTaskIds = tasks.filter((t) => t.projectId === projectId).map((t) => t.id);
    if (!CLOUDCLI_ENABLED) {
      deleteTasks(projectTaskIds);
      invoke<number>("cleanup_installations_for_project", { projectId }).catch((e) =>
        console.error("cleanup_installations_for_project failed", e),
      );
    }
    setProjects((prev) => {
      const next = prev.filter((p) => p.id !== projectId);
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
    setMountedProjectIds((prev) => prev.filter((id) => id !== projectId));
    clearProjectView(projectId);
    setActiveProject((prev) => {
      if (prev?.id === projectId) {
        return null;
      }
      return prev;
    });
  }

  // 头像外观(颜色 / emoji / 缩写)整体替换;归一化后为空则删掉字段,保持 projects.json 简洁。
  function handleUpdateProjectAvatar(projectId: string, avatar: ProjectAvatarStyle | undefined) {
    const normalized = normalizeProjectAvatar(avatar);
    setProjects((prev) => {
      const next = prev.map((p) => {
        if (p.id !== projectId) return p;
        const { avatar: _previous, ...rest } = p;
        return normalized ? { ...rest, avatar: normalized } : rest;
      });
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
  }

  function handleToggleProjectHidden(projectId: string) {
    setProjects((prev) => {
      const next = prev.map((p) =>
        p.id === projectId ? { ...p, hiddenFromRail: !p.hiddenFromRail } : p,
      );
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
  }

  async function handleAssociateCloudCliProject(projectId: string, cloudCliAssociation: CloudCliProjectAssociation) {
    // Don't cut over a project while a legacy task still has an active or
    // uncertain local process. The user may finish/stop it in history first.
    if (tasks.some((task) => task.projectId === projectId &&
      (isLiveTerminalTaskStatus(task.status) || task.status === "detached"))) {
      showToast(t("cloudcli.workspace.finishLocalTasksFirst"), "warning");
      return;
    }
    const previous = projectsRef.current;
    const next = previous.map((project) =>
      project.id === projectId ? { ...project, cloudCliAssociation, cloudCliProjectId: undefined } : project,
    );
    if (!await persistProjects(next, showToast, formatSaveProjectsError)) return;
    setProjects((current) => current.map((project) =>
      project.id === projectId ? { ...project, cloudCliAssociation, cloudCliProjectId: undefined } : project,
    ));
    setActiveProject((prev) => prev?.id === projectId
      ? { ...prev, cloudCliAssociation, cloudCliProjectId: undefined } : prev);
  }

  async function handleRenameProject(
    projectId: string,
    rawName: string,
  ): Promise<ProjectRenameResult> {
    const normalizedName = normalizeProjectNameInput(rawName);
    const current = projects.find((project) => project.id === projectId);
    if (current?.name === normalizedName) return { ok: true, name: current.name };

    const renameableProjects = projects;
    const result = validateProjectName(rawName, renameableProjects, projectId);
    if (!result.ok) return result;

    const next = projects.map((project) =>
      project.id === projectId ? { ...project, name: result.name } : project,
    );
    const saved = await persistProjects(next, showToast, formatSaveProjectsError);
    if (!saved) return { ok: false, error: "save_failed" };

    setProjects((prev) =>
      prev.map((project) =>
        project.id === projectId ? { ...project, name: result.name } : project,
      ),
    );

    return result;
  }

  // 拖拽结束时一次性提交新顺序;beforeId === null 表示拖到 visible 末尾。
  // visibleIds 来自 ProjectRail 内部过滤后的 railProjects(去 hiddenFromRail/hub),
  // src/dst 必须在这个子集里算,否则会无声打乱隐藏项的相对位置。
  // 拖拽期间 ProjectRail 内部只用 transform 让位,不会调到这里,避免高频重渲染和写盘。
  const handleCommitProjectOrder = useCallback(
    (draggedId: string, beforeId: string | null, visibleIds: string[]) => {
      setProjects((prev) => {
        const next = reorderProjects(prev, visibleIds, draggedId, beforeId);
        if (next === prev) return prev;
        persistProjects(next, showToast, formatSaveProjectsError);
        return next;
      });
    },
    [showToast, formatSaveProjectsError],
  );

  function updateTaskStatus(
    taskId: string,
    status: TaskStatus,
    extra?: Pick<Task, "attentionRequestedAt" | "handedOffAt">,
    failureReason?: string,
  ) {
    setTasks((prev) => {
      let changed = false;
      const next = prev.map((task) => {
        if (task.id !== taskId) return task;
        if (shouldIgnoreTaskStatusTransition(task.status, status)) return task;

        const attentionRequestedAt =
          status === "input_required" || status === "awaiting_review"
            ? (extra?.attentionRequestedAt ?? Date.now())
            : undefined;

        // handed_off 的归属时间要能在「状态已是 handed_off」时补写（对账路径可能先
        // 置状态、后拿到时间），所以这一步不能被下面的等值早退挡掉。
        const handedOffAt =
          status === "handed_off" ? (extra?.handedOffAt ?? task.handedOffAt ?? Date.now()) : undefined;

        if (
          task.status === status &&
          task.attentionRequestedAt === attentionRequestedAt &&
          task.handedOffAt === handedOffAt
        ) {
          return task;
        }

        changed = true;
        const updated: Task = {
          ...task,
          status,
          attentionRequestedAt,
          handedOffAt,
          updatedAt: Date.now(),
        };
        if (status === "failed" && failureReason) updated.failureReason = failureReason;
        return updated;
      });

      if (changed) {
        const task = next.find((t) => t.id === taskId);
        if (task) persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      }
      return changed ? next : prev;
    });
  }

  function updateTaskSession(taskId: string, sessionId: string, sessionPath: string) {
    setTasks((prev) => {
      let changed = false;
      const next = prev.map((task) => {
        if (task.id !== taskId) return task;
        // happy 跑的就是 claude，task-session 携带的是 claude transcript，
        // 与 claude 一样存进 claudeSession* 供回放。happy resume 用的 cuid 走
        // 独立的 task-happy-session 事件存入 happySessionId。
        if (task.agent === "claude" || task.agent === "happy") {
          if (task.claudeSessionId === sessionId && task.claudeSessionPath === sessionPath)
            return task;
          changed = true;
          return { ...task, claudeSessionId: sessionId, claudeSessionPath: sessionPath };
        } else {
          if (task.codexSessionId === sessionId && task.codexSessionPath === sessionPath)
            return task;
          changed = true;
          return { ...task, codexSessionId: sessionId, codexSessionPath: sessionPath };
        }
      });

      if (changed) {
        const task = next.find((t) => t.id === taskId);
        if (task) {
          persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
          // 会话就绪 → 带摘要精修启动时生成的初版标题（setState updater 内不能起副作用，延后）
          const refineTarget = task;
          queueMicrotask(() => maybeRefineAutoTaskName(refineTarget, sessionPath));
        }
      }
      return changed ? next : prev;
    });
  }

  // 修复存量任务里指向不存在主仓目录的会话路径：只回填 *SessionPath（sessionId 不变），
  // 让读取链路命中真实 worktree 兄弟目录文件。
  function handleRepairSessionPath(taskId: string, realPath: string) {
    setTasks((prev) => {
      let changed = false;
      const next = prev.map((task) => {
        if (task.id !== taskId) return task;
        const isClaude = task.agent === "claude" || task.agent === "happy";
        const current = isClaude ? task.claudeSessionPath : task.codexSessionPath;
        if (current === realPath) return task;
        changed = true;
        return isClaude
          ? { ...task, claudeSessionPath: realPath }
          : { ...task, codexSessionPath: realPath };
      });
      if (changed) {
        const task = next.find((t) => t.id === taskId);
        if (task) persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      }
      return changed ? next : prev;
    });
  }

  // happy 自分配的 cuid，供 `happy resume <id>`。与 claude transcript（claudeSession*）分开存。
  function updateTaskHappySession(taskId: string, happySessionId: string) {
    setTasks((prev) => {
      let changed = false;
      const next = prev.map((task) => {
        if (task.id !== taskId) return task;
        if (task.happySessionId === happySessionId) return task;
        changed = true;
        return { ...task, happySessionId };
      });
      if (changed) {
        const task = next.find((t) => t.id === taskId);
        if (task) persistProjectTasks(task.projectId, next, showToast, formatSaveTasksError);
      }
      return changed ? next : prev;
    });
  }

  function handleTerminalReady(taskId: string, generation: number) {
    tm.handleTerminalReady(taskId, generation);
    const startResume = pendingResumeStartsRef.current[taskId];
    if (!startResume) return;
    delete pendingResumeStartsRef.current[taskId];
    startResume();
  }

  const sortedProjects = useMemo(
    () => [...projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
    [projects],
  );
  // rail 顺序直接由 projects 数组承载;拖拽通过 handleCommitProjectOrder 改变这个数组。
  // 老版本在这里 sort 是为了给 backend 写入的"任意"顺序提供一个稳定视觉,
  // 现在改由 init 时一次性迁移 + 用户拖拽决定。
  const railProjects = projects;
  const mountedProjects = useMemo(
    () =>
      mountedProjectIds
        .map((id) => projects.find((project) => project.id === id))
        .filter((project): project is Project => !!project),
    [mountedProjectIds, projects],
  );
  const visibleProjectsForWelcome = sortedProjects;

  // 看板入口在 ProjectRail 底部触发,打开全屏浮层覆盖当前页面。
  // 不切换 activeProject,关闭浮层后用户回到原先所在的任务上下文。
  useEffect(() => {
    const handle = () => setShowKanban(true);
    window.addEventListener(OPEN_KANBAN_VIEW_EVENT, handle);
    return () => window.removeEventListener(OPEN_KANBAN_VIEW_EVENT, handle);
  }, []);

  // 从看板跳转到某个项目（可选定位到具体 task）。
  function enterProjectFromKanban(project: Project, taskId?: string) {
    setShowKanban(false);
    handleProjectClick(project);
    if (taskId) {
      updateProjectView(project.id, { selectedTaskId: taskId, isNewTask: false });
    }
  }

  if (initializing || startupError) return <div style={{ padding: 32 }} role={startupError ? "alert" : "status"}>
    <h2>{startupError ? t("cloudcli.workspace.startupFailed") : t("cloudcli.workspace.startupPreparing")}</h2>
    {CLOUDCLI_ENABLED && <StartupRecoveryPanel recovery={recovery} />}
    {startupError && <><p>{startupError}</p><button type="button" style={s.modalCancelBtn} onClick={() => window.location.reload()}>{t("cloudcli.workspace.refresh")}</button></>}
  </div>;

  // 头像外观(缩写 / 颜色去重)按全量 projects 解析一次,供各处 ProjectAvatar 读取。
  const appTree = (
    <div style={s.rootRelative}>
      <div style={s.appProjectLayer}>
        {mountedProjects.map((project) => {
          const view = getProjectView(project.id);
          const railProjectsFiltered = railProjects;
          const otherProjectsFiltered = sortedProjects.filter((p) => p.id !== project.id);
          return (
            <ProjectPage
              key={project.id}
              project={project}
              onAssociateCloudCliProject={handleAssociateCloudCliProject}
              visible={activeProject?.id === project.id}
              allProjects={railProjectsFiltered}
              cloudActivity={CLOUDCLI_ENABLED ? cloudActivity : undefined}
              otherProjects={otherProjectsFiltered}
              tasks={tasks}
              getTaskRestoreState={tm.getTaskRestoreState}
              taskRunCounts={taskRunCounts}
              selectedTaskId={view.selectedTaskId}
              isNewTask={view.isNewTask}
              onNewTask={() =>
                updateProjectView(project.id, { selectedTaskId: null, isNewTask: true })
              }
              onSelectTask={(id) =>
                updateProjectView(project.id, { selectedTaskId: id, isNewTask: false })
              }
              onDeleteTask={handleDeleteTask}
              onDeleteAllTasks={() => handleDeleteAllTasks(project)}
              onToggleTaskStar={handleToggleTaskStar}
              onRenameTask={handleRenameTask}
              onGenerateTaskName={handleGenerateTaskName}
              onRepairSessionPath={handleRepairSessionPath}
              onSubmitTask={(taskInput) => handleSubmitTask(project, taskInput)}
              onRunTodoTask={handleRunTodoTask}
              onUpdateTodo={handleUpdateTodo}
              onCancelTask={handleCancelTask}
              onResumeTask={handleResumeTask}
              onForkTask={handleForkTask}
              onMergeWorktree={handleMergeWorktree}
              onDiscardWorktree={handleDiscardWorktree}
              onReconnectTask={handleReconnectTask}
              onMarkTaskDone={handleMarkTaskDone}
              onHandOffTask={(id) => void handleHandOffTask(id)}
              onHandBackTask={(id) => void handleHandBackTask(id)}
              cloudCliBaseUrl={cloudCliBaseUrl}
              handBackBlocked={handBackBlocked}
              onInput={tm.handleInput}
              onResize={tm.handleResize}
              onRegisterTerminal={tm.handleRegisterTerminal}
              onTerminalReady={handleTerminalReady}
              onSnapshot={tm.handleSnapshot}
              onBack={handleBack}
              onSwitchProject={handleProjectClick}
              onCommitProjectOrder={handleCommitProjectOrder}
              onOpen={handleOpen}
              onImportGit={handleImportGit}
              onToggleProjectHidden={handleToggleProjectHidden}
              onUpdateProjectAvatar={handleUpdateProjectAvatar}
              themeVariant={themeVariant}
              themeMode={themeMode}
              systemPrefersDark={systemPrefersDark}
              onThemeModeChange={handleThemeModeChange}
              onToggleTheme={handleToggleTheme}
              terminalFontSize={terminalFontSize}
              onTerminalFontSizeChange={setTerminalFontSize}
              taskDisplayWindow={taskDisplayWindow}
              onTaskDisplayWindowChange={setTaskDisplayWindow}
              attentionBadge={attentionBadge}
              onAttentionBadgeChange={setAttentionBadge}
              terminalScrollback={terminalScrollback}
              onTerminalScrollbackChange={handleTerminalScrollbackChange}
              openFilePanelOnProjectOpen={openFilePanelOnOpen}
              onOpenFilePanelChange={handleOpenFilePanelToggle}
              uiFontFamily={uiFontFamily}
              onUiFontFamilyChange={setUiFontFamily}
              monoFontFamily={monoFontFamily}
              onMonoFontFamilyChange={setMonoFontFamily}
            />
          );
        })}
      </div>
      {showKanban && (
        <div style={s.kanbanOverlay}>
          {CLOUDCLI_ENABLED ? <div style={{ height: "100%", overflow: "auto", background: "var(--bg-primary)" }}>
            <button type="button" style={s.modalCancelBtn} onClick={() => setShowKanban(false)}>{t("cloudcli.workspace.closeOverview")}</button>
            <CloudCliOverview projects={sortedProjects} onProjectClick={(project) => enterProjectFromKanban(project)} />
          </div> : <KanbanView
            projects={sortedProjects}
            tasks={tasks}
            onClose={() => setShowKanban(false)}
            onTaskClick={(task) => {
              const project = projects.find((p) => p.id === task.projectId);
              if (project) enterProjectFromKanban(project, task.id);
            }}
            onProjectClick={(project) => enterProjectFromKanban(project)}
          />}
        </div>
      )}
      {gitImportOpen && (
        <GitImportDialog
          onClose={() => setGitImportOpen(false)}
          onSubmit={handleGitCloneImport}
        />
      )}
      {!activeProject && (
        <div style={s.appWelcomeLayer}>
          <WelcomePage
            projects={visibleProjectsForWelcome}
            recovery={CLOUDCLI_ENABLED ? recovery : undefined}
            onRescan={() => requestRescan(true)}
            allProjects={sortedProjects}
            tasks={tasks}
            onOpen={handleOpen}
            onImportGit={handleImportGit}
            onProjectClick={handleProjectClick}
            onDeleteProject={handleDeleteProject}
            onToggleProjectHidden={handleToggleProjectHidden}
            onRenameProject={handleRenameProject}
            onUpdateProjectAvatar={handleUpdateProjectAvatar}
            themeVariant={themeVariant}
            themeMode={themeMode}
            systemPrefersDark={systemPrefersDark}
            onThemeModeChange={handleThemeModeChange}
            onToggleTheme={handleToggleTheme}
            terminalFontSize={terminalFontSize}
            onTerminalFontSizeChange={setTerminalFontSize}
            taskDisplayWindow={taskDisplayWindow}
            onTaskDisplayWindowChange={setTaskDisplayWindow}
            attentionBadge={attentionBadge}
            onAttentionBadgeChange={setAttentionBadge}
            terminalScrollback={terminalScrollback}
            onTerminalScrollbackChange={handleTerminalScrollbackChange}
            openFilePanelOnProjectOpen={openFilePanelOnOpen}
            onOpenFilePanelChange={handleOpenFilePanelToggle}
            uiFontFamily={uiFontFamily}
            onUiFontFamilyChange={setUiFontFamily}
            monoFontFamily={monoFontFamily}
            onMonoFontFamilyChange={setMonoFontFamily}
          />
        </div>
      )}
    </div>
  );
  return <ProjectAppearanceProvider projects={projects}>{appTree}</ProjectAppearanceProvider>;
}

export default App;
