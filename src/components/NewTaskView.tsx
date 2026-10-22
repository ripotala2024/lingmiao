import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { TriangleAlert, Sparkles } from "lucide-react";
import type { Project, AgentType, PermissionMode, ClaudeSkillInfo, GitRoot } from "../types";
import {
  APP_SETTINGS_CHANGED_EVENT,
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type HookAgentReadiness,
} from "./app-settings/types";
import { useToast } from "./Toast";
import {
  MentionPopover,
  type FileEntry,
  type CrossProjectRef,
  type MentionItem,
} from "./new-task/MentionPopover";
import {
  PromptEditor,
  usePromptEditor,
  editorTextWithoutBadge,
  type PromptEditorContent,
} from "./new-task/PromptEditor";
import { ImageAttachments } from "./new-task/ImageAttachments";
import { TextAttachments, type PastedText } from "./new-task/TextAttachments";
import { AgentPermSelector } from "./new-task/AgentPermSelector";
import { LaunchModeSelector, type LaunchMode } from "./new-task/LaunchModeSelector";
import { SkillSelector } from "./new-task/SkillSelector";
import { SkillMentionPopover } from "./new-task/SkillMentionPopover";
import { QuickSkillBar } from "./new-task/QuickSkillBar";
import { AutoRouteToggle } from "./new-task/AutoRouteToggle";
import { OptimizePromptButton } from "./new-task/OptimizePromptButton";
import { AUTO_ROUTE_SLASH, splitSkillHead, stripAutoRoutePrefix } from "../config/quickSkills";
import { TaskModelSelector } from "./new-task/TaskModelSelector";
import { CLAUDE_DEFAULT_MODEL, CLAUDE_MODELS } from "../config/claudeModels";
import { useI18n } from "../i18n";
import { findProjectByName } from "../projectName";
import { APP_PLATFORM } from "../platform";
import { HAPPY_ENABLED } from "../featureFlags";
import {
  DEFAULT_SEND_SHORTCUT,
  getSendShortcutKeys,
  normalizeSendShortcut,
  type SendShortcut,
} from "../shortcuts";
import { interleaveSkillsBySource } from "../utils";
import claudeGif from "../assets/gif/claude.gif";
import codexGif from "../assets/gif/codex.gif";
import s from "../styles";

interface PastedImage {
  id: string;
  dataUrl: string;
}

interface ImagePreviewData {
  dataUrl: string;
  mimeType: string;
  byteLength: number;
}

/**
 * Claude 的候选模型是固定表（见 config/claudeModels.ts 里写死的原因），
 * 不走 AppSettings 的 catalog，所以这里包成一个常量对象复用。
 */
const CLAUDE_MODEL_CATALOG = { models: CLAUDE_MODELS, initialized: true };

function imageMimeFromName(name: string): string | null {
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    case "bmp": return "image/bmp";
    case "svg": return "image/svg+xml";
    default: return null;
  }
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || !!imageMimeFromName(file.name);
}

function normalizeImageDataUrl(dataUrl: string, file: File): string {
  const mime = file.type.startsWith("image/") ? file.type : imageMimeFromName(file.name);
  if (!mime) return dataUrl;
  return dataUrl
    .replace(/^data:;base64,/, `data:${mime};base64,`)
    .replace(/^data:application\/octet-stream;base64,/, `data:${mime};base64,`);
}

export interface NewTaskDraft {
  promptHtml: string;
  agent: AgentType;
  permMode: PermissionMode;
  model?: string;
  reasoningEffort?: string;
  planMode: boolean;
  autoRoute?: boolean;
  pastedImages: PastedImage[];
  pastedTexts?: PastedText[];
  launchMode?: LaunchMode;
  baseBranch?: string;
}

type CrossProjectFileMap = Map<string, FileEntry[]>;

function parseFileEntry(f: string): FileEntry {
  const parts = f.split("/");
  const name = parts[parts.length - 1];
  const dir = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return { name, path: f, dir, ext };
}

function parseCrossProject(search: string, projects: Project[]): CrossProjectRef | null {
  const slashIdx = search.indexOf("/");
  if (slashIdx < 0) return null;
  const prefix = search.substring(0, slashIdx);
  const match = findProjectByName(projects, prefix);
  return match ? { id: match.id, path: match.path, name: match.name } : null;
}

export function NewTaskView({
  project,
  repoPath,
  roots,
  onSetRepoPath,
  otherProjects = [],
  onSubmit,
  initialDraft,
  onCacheDraft,
}: {
  project: Project;
  /** 当前活动 git 根的绝对路径（单仓库 = project.path，多仓库 = 选中的 sub-repo） */
  repoPath: string;
  /** 项目下所有 git 根，用于 worktree 模式下的 sub-repo picker 与校验 */
  roots: GitRoot[];
  /** 切换 sub-repo —— 直接代理到全局 useGitRoots.setSelectedRoot，让 BranchBar / Git 面板跟着切 */
  onSetRepoPath: (path: string) => void;
  otherProjects?: Project[];
  onSubmit: (t: {
    prompt: string;
    agent: AgentType;
    permissionMode: PermissionMode;
    model?: string;
    reasoningEffort?: string;
    images: string[];
    texts: string[];
    immediate: boolean;
    launchMode: LaunchMode;
    baseBranch: string;
  }) => void;
  initialDraft?: NewTaskDraft | null;
  onCacheDraft?: (draft: NewTaskDraft | null) => void;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();

  const handleOptimize = useCallback(
    async (raw: string): Promise<string> => {
      try {
        return await invoke<string>("optimize_prompt", {
          projectPath: project.path,
          rawPrompt: raw,
        });
      } catch (e) {
        showToast(`优化失败：${String(e)}`, "error");
        return raw;
      }
    },
    [project.path, showToast],
  );

  const [agent, setAgent] = useState<AgentType>(initialDraft?.agent ?? "claude");
  const [permMode, setPermMode] = useState<PermissionMode>(initialDraft?.permMode ?? "full_access");
  // claude 没有「智能体默认」档：初始即显式选中 opus-5-5，随任务以 --model 传入
  const [model, setModel] = useState<string | undefined>(
    initialDraft?.model ?? ((initialDraft?.agent ?? "claude") === "claude"
      ? CLAUDE_DEFAULT_MODEL
      : undefined),
  );
  const [reasoningEffort, setReasoningEffort] = useState<string | undefined>(
    initialDraft?.reasoningEffort,
  );
  const [planMode, setPlanMode] = useState(initialDraft?.planMode ?? false);
  // 智能路由默认开启：多数任务描述都该先过 /aib:go 判定技能与 Tier
  const [autoRoute, setAutoRoute] = useState(initialDraft?.autoRoute ?? true);
  const [launchMode, setLaunchMode] = useState<LaunchMode>(initialDraft?.launchMode ?? "local");
  const [baseBranch, setBaseBranch] = useState<string>(initialDraft?.baseBranch ?? "");
  const [skills, setSkills] = useState<ClaudeSkillInfo[]>([]);

  const [allFiles, setAllFiles] = useState<FileEntry[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [crossProjectFiles, setCrossProjectFiles] = useState<CrossProjectFileMap>(new Map());
  const loadedProjectIds = useRef<Set<string>>(new Set());

  const [mentionSearch, setMentionSearch] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [slashSearch, setSlashSearch] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [pastedImages, setPastedImages] = useState<PastedImage[]>(
    initialDraft?.pastedImages ?? [],
  );
  const [initButtonHovered, setInitButtonHovered] = useState(false);
  const [pastedTexts, setPastedTexts] = useState<PastedText[]>(
    initialDraft?.pastedTexts ?? [],
  );
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [isEmpty, setIsEmpty] = useState(
    () =>
      !(initialDraft?.promptHtml ?? "").replace(/<[^>]+>/g, "").trim() &&
      (initialDraft?.pastedImages.length ?? 0) === 0 &&
      (initialDraft?.pastedTexts?.length ?? 0) === 0,
  );
  const [sendShortcut, setSendShortcut] = useState<SendShortcut>(DEFAULT_SEND_SHORTCUT);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  const { editorRef, isComposingRef, handle: editorHandle } = usePromptEditor();
  const editorContentRef = useRef<PromptEditorContent>({
    html: initialDraft?.promptHtml ?? "",
    text: (initialDraft?.promptHtml ?? "").replace(/<[^>]+>/g, ""),
    hasChips: !!initialDraft?.promptHtml?.includes("data-file-path"),
  });

  // Restore prompt HTML from draft on mount (DOM-level state outside React).
  useEffect(() => {
    if (initialDraft?.promptHtml && editorRef.current) {
      editorRef.current.innerHTML = initialDraft.promptHtml;
      editorContentRef.current = {
        html: editorRef.current.innerHTML,
        // badge 是开关的映射，不计入正文（草稿里可能带着上次的 badge）
        text: editorTextWithoutBadge(editorRef.current),
        hasChips: !!editorRef.current.querySelector("[data-file-path]"),
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 开关是唯一数据源：状态一变就把输入区的 /aib:go 标识对齐。
  // 幂等且首帧即执行，所以草稿恢复带回的旧 badge 也会被校正到与开关一致。
  useEffect(() => {
    editorHandle.syncAutoRoute(autoRoute, AUTO_ROUTE_SLASH);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRoute]);

  // Cache draft on unmount so reopening the new-task view restores work in progress.
  // Cleared after submit to avoid re-restoring the just-sent prompt.
  const submittedRef = useRef(false);
  const draftDataRef = useRef({
    agent,
    permMode,
    model,
    reasoningEffort,
    planMode,
    autoRoute,
    pastedImages,
    pastedTexts,
    launchMode,
    baseBranch,
  });
  useEffect(() => {
    draftDataRef.current = {
      agent,
      permMode,
      model,
      reasoningEffort,
      planMode,
      autoRoute,
      pastedImages,
      pastedTexts,
      launchMode,
      baseBranch,
    };
  }, [
    agent,
    permMode,
    model,
    reasoningEffort,
    planMode,
    autoRoute,
    pastedImages,
    pastedTexts,
    launchMode,
    baseBranch,
  ]);
  useEffect(() => {
    return () => {
      if (!onCacheDraft) return;
      if (submittedRef.current) {
        onCacheDraft(null);
        return;
      }
      const data = draftDataRef.current;
      const editorContent = editorContentRef.current;
      if (
        !editorContent.text.trim() &&
        !editorContent.hasChips &&
        data.pastedImages.length === 0 &&
        data.pastedTexts.length === 0 &&
        !data.model &&
        !data.reasoningEffort
      ) {
        onCacheDraft(null);
        return;
      }
      onCacheDraft({
        promptHtml: editorContent.html,
        agent: data.agent,
        permMode: data.permMode,
        model: data.model,
        reasoningEffort: data.reasoningEffort,
        planMode: data.planMode,
        autoRoute: data.autoRoute,
        pastedImages: data.pastedImages,
        pastedTexts: data.pastedTexts,
        launchMode: data.launchMode,
        baseBranch: data.baseBranch,
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function loadTaskSettings() {
      invoke<AppSettings>("load_app_settings")
        .then((settings) => {
          setAppSettings(settings);
          setSendShortcut(normalizeSendShortcut(settings.send_shortcut));
        })
        .catch(() => {
          setAppSettings(DEFAULT_APP_SETTINGS);
          setSendShortcut(DEFAULT_SEND_SHORTCUT);
        });
    }

    loadTaskSettings();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, loadTaskSettings);
    return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, loadTaskSettings);
  }, []);

  useEffect(() => {
    if (!project.path) return;
    invoke<ClaudeSkillInfo[]>("list_claude_skills", { projectPath: project.path })
      .then(setSkills)
      .catch(() => setSkills([]));
  }, [project.path]);

  // Load default agent and permission mode from project config when project changes
  useEffect(() => {
    if (initialDraft) return;
    invoke<{ agent: { default: string; default_permission_mode?: string } }>(
      "read_project_config",
      { projectPath: project.path },
    )
      .then((cfg) => {
        const defaultAgent = cfg.agent.default;
        // happy 下线期间忽略 config 里的 happy 遗留值，保持初值 claude。
        const agentAllowed =
          defaultAgent === "claude" ||
          defaultAgent === "codex" ||
          (defaultAgent === "happy" && HAPPY_ENABLED);
        if (agentAllowed) {
          setAgent(defaultAgent as AgentType);
        }
        const defaultPerm = cfg.agent.default_permission_mode;
        if (defaultPerm === "ask" || defaultPerm === "auto_edit" || defaultPerm === "full_access") {
          setPermMode(defaultPerm);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  // happy 未安装时不应能选；探测前默认不可用更安全。
  const [happyAvailable, setHappyAvailable] = useState(false);
  useEffect(() => {
    // happy 下线期间不探测（省掉每次挂载的无意义 invoke）。
    if (!HAPPY_ENABLED) {
      setHappyAvailable(false);
      setAgent((cur) => (cur === "happy" ? "claude" : cur));
      return;
    }
    invoke<boolean>("happy_available")
      .then((ok) => {
        setHappyAvailable(ok);
        // 已选 happy 但实际不可用（如配置遗留），回退到 claude。
        if (!ok) setAgent((cur) => (cur === "happy" ? "claude" : cur));
      })
      .catch(() => setHappyAvailable(false));
  }, []);

  const [hasMdFile, setHasMdFile] = useState<boolean | null>(null);

  useEffect(() => {
    setHasMdFile(null);
    const filename = agent !== "codex" ? "CLAUDE.md" : "AGENTS.md";
    invoke<string>("read_file_content", {
      path: `${project.path}/${filename}`,
      projectPath: project.path,
    })
      .then(() => setHasMdFile(true))
      .catch(() => setHasMdFile(false));
  }, [project.path, agent]);

  // Hook 就绪状态：版本过低 / 无 node 时软提示用户(任务仍可启动,已回退轮询)。
  const [hookReadiness, setHookReadiness] = useState<HookAgentReadiness[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<HookAgentReadiness[]>("get_hook_readiness")
      .then((r) => {
        if (!cancelled) setHookReadiness(r);
      })
      .catch(() => {
        if (!cancelled) setHookReadiness([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const agentReadiness = hookReadiness?.find((r) => r.agent === agent) ?? null;
  const hookBanner = (() => {
    if (!agentReadiness || agentReadiness.usable) return null;
    const agentName = agent === "codex" ? "Codex" : agent === "happy" ? "Happy" : "Claude Code";
    if (agentReadiness.reason === "version_too_low") {
      return t("newTask.hookVersionLow", {
        agent: agentName,
        detected: agentReadiness.detectedVersion,
        min: agentReadiness.minVersion,
      });
    }
    if (agentReadiness.reason === "no_node") {
      return t("newTask.hookNoNode");
    }
    if (agentReadiness.reason === "not_installed") {
      return t("newTask.hookNotInstalled", { agent: agentName });
    }
    return null;
  })();

  // Load current project file list
  useEffect(() => {
    if (!project.path) return;
    setAllFiles([]);
    setFilesLoading(true);
    invoke<string[]>("list_project_files", { projectPath: project.path })
      .then((files) => {
        setAllFiles(files.map(parseFileEntry));
      })
      .catch((e: unknown) => {
        showToast(t("toast.loadProjectFilesFailed", { error: String(e) }), "warning");
      })
      .finally(() => setFilesLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.path]);

  // Lazily load cross-project files when user enters cross-project mode
  useEffect(() => {
    if (mentionSearch === null || otherProjects.length === 0) return;
    const cp = parseCrossProject(mentionSearch, otherProjects);
    if (!cp || loadedProjectIds.current.has(cp.id)) return;
    loadedProjectIds.current.add(cp.id);
    invoke<string[]>("list_project_files", { projectPath: cp.path })
      .then((files) => {
        setCrossProjectFiles((prev) => new Map(prev).set(cp.id, files.map(parseFileEntry)));
      })
      .catch(() => {
        loadedProjectIds.current.delete(cp.id);
      });
  }, [mentionSearch, otherProjects]);

  // Compute the dropdown items based on current mentionSearch
  const mentionItems = useMemo((): MentionItem[] => {
    if (mentionSearch === null) return [];

    const cp = parseCrossProject(mentionSearch, otherProjects);
    if (cp) {
      const files = crossProjectFiles.get(cp.id) ?? [];
      const search = mentionSearch.substring(mentionSearch.indexOf("/") + 1);
      return files
        .filter(
          (f) =>
            !search ||
            f.name.toLowerCase().includes(search.toLowerCase()) ||
            f.path.toLowerCase().includes(search.toLowerCase()),
        )
        .slice(0, 12)
        .map((f) => ({ kind: "file", file: f, crossProject: cp }));
    }

    const search = mentionSearch;
    const currentFiles: MentionItem[] = allFiles
      .filter(
        (f) =>
          !search ||
          f.name.toLowerCase().includes(search.toLowerCase()) ||
          f.path.toLowerCase().includes(search.toLowerCase()),
      )
      .slice(0, 8)
      .map((f) => ({ kind: "file", file: f }));

    const matchingProjects: MentionItem[] = otherProjects
      .filter((p) => !search || p.name.toLowerCase().includes(search.toLowerCase()))
      .slice(0, 5)
      .map((p) => ({ kind: "project", project: p }));

    return [...currentFiles, ...matchingProjects];
  }, [mentionSearch, allFiles, otherProjects, crossProjectFiles]);

  const activeCrossProject =
    mentionSearch !== null ? parseCrossProject(mentionSearch, otherProjects) : null;
  const isCrossMode = activeCrossProject !== null;
  const isCrossLoading = isCrossMode && !crossProjectFiles.has(activeCrossProject!.id);

  const slashItems = useMemo((): ClaudeSkillInfo[] => {
    if (slashSearch === null) return [];
    const q = slashSearch.trim().toLowerCase();
    const list = !q
      ? skills
      : skills.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.slashName.toLowerCase().includes(q) ||
            (s.description ?? "").toLowerCase().includes(q),
        );
    // 先按来源交错再截断，避免 aib 独占前 8 项把其他来源全挤掉
    return interleaveSkillsBySource(list).slice(0, 8);
  }, [slashSearch, skills]);

  function updateMentionState() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      setMentionSearch(null);
      setSlashSearch(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) {
      setMentionSearch(null);
      setSlashSearch(null);
      return;
    }
    const textNode = range.startContainer as Text;
    const textBefore = textNode.textContent!.substring(0, range.startOffset);

    // `/` 技能触发：仅在行首（`/` 之前同行只有空白）生效，且仅 claude
    const slashIdx = textBefore.lastIndexOf("/");
    if (agent !== "codex" && slashIdx !== -1) {
      const lineStart = textBefore.lastIndexOf("\n") + 1;
      const slashQuery = textBefore.substring(slashIdx + 1);
      if (
        textBefore.substring(lineStart, slashIdx).trim() === "" &&
        !slashQuery.includes(" ") &&
        !slashQuery.includes("\n") &&
        !slashQuery.includes("/")
      ) {
        setSlashSearch(slashQuery);
        setSlashIndex(0);
        setMentionSearch(null);
        return;
      }
    }
    setSlashSearch(null);

    const atIdx = textBefore.lastIndexOf("@");
    if (atIdx === -1) {
      setMentionSearch(null);
      return;
    }
    const query = textBefore.substring(atIdx + 1);
    if (query.includes(" ") || query.includes("\n")) {
      setMentionSearch(null);
      return;
    }
    setMentionSearch(query);
    setMentionIndex(0);
  }

  function handleInitializeMd() {
    // 直接调用 /aib:init 技能，它会处理 CLAUDE.md / AGENTS.md 的智能初始化
    const prompt = "/aib:init";
    onSubmit({
      prompt,
      agent,
      permissionMode: permMode,
      model,
      reasoningEffort,
      images: [],
      texts: [],
      immediate: true,
      launchMode: "local",  // 初始化不涉及代码改动，无需 worktree
      baseBranch: "",
    });
  }

  function handleSubmit(immediate: boolean) {
    // serialize() 已把 badge 还原成 `/aib:go\n\n` 头部，此处不再二次拼接
    const text = editorHandle.serialize();
    // 空输入判定要看剥掉路由头后的正文——只勾开关不打字不该算有内容
    const body = stripAutoRoutePrefix(text);
    if (!body && pastedImages.length === 0 && pastedTexts.length === 0 && !immediate) return;
    if (!immediate && launchMode === "worktree") {
      showToast(t("newTask.worktreeMustSend"), "warning");
      return;
    }
    if (launchMode === "worktree") {
      // sub-repo 必须落在 roots 中：项目无 git 根（roots = []）或选错路径都拒绝启动。
      // 单仓库（roots.length === 1）路径自然等于 project.path / 唯一 root，校验通过。
      const hasValidRepo = roots.length > 0 && roots.some((r) => r.path === repoPath);
      if (!hasValidRepo) {
        showToast(
          roots.length === 0 ? t("newTask.noGitRepoForWorktree") : t("newTask.subRepoRequired"),
          "warning",
        );
        return;
      }
    }
    submittedRef.current = true;
    // planSuffix 按正文判定：只有路由头没正文时不该追加计划模式说明
    const planSuffix = planMode && body ? `\n\nPlease use plan mode.` : "";
    const finalPrompt = `${text}${planSuffix}`;
    onSubmit({
      prompt: finalPrompt,
      agent,
      permissionMode: permMode,
      model,
      reasoningEffort,
      images: pastedImages.map((img) => img.dataUrl),
      texts: pastedTexts.map((t) => t.text),
      immediate,
      launchMode,
      baseBranch,
    });
    editorHandle.clear();
    // clear() 把 badge 一起清了，但 autoRoute 没变、effect 不会重跑 →
    // 会出现「开关还亮着但输入区没标识」的不一致。手动补一次同步。
    editorHandle.syncAutoRoute(autoRoute, AUTO_ROUTE_SLASH);
    setIsEmpty(true);
    setMentionSearch(null);
    setSlashSearch(null);
    setPastedImages([]);
    setPastedTexts([]);
  }

  // Read image File objects into pastedImages (shared by paste + HTML5 drag-drop fallback).
  const addImageFiles = useCallback((files: File[]) => {
    const imageFiles = files.filter(isImageFile);
    if (imageFiles.length === 0) return false;
    for (const file of imageFiles) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const raw = ev.target?.result as string;
        if (!raw) return;
        setPastedImages((prev) => [...prev, { id: `${Date.now()}-${Math.random()}`, dataUrl: normalizeImageDataUrl(raw, file) }]);
        setIsEmpty(false);
      };
      reader.readAsDataURL(file);
    }
    return true;
  }, []);

  const addImagePaths = useCallback(async (paths: string[]) => {
    const imagePaths = paths.filter((p) => !!imageMimeFromName(p));
    if (imagePaths.length === 0) return false;

    const results = await Promise.all(
      imagePaths.map((path) =>
        invoke<ImagePreviewData>("read_dropped_image", { path })
          .then((preview) => preview.dataUrl)
          .catch((e) => {
            console.warn("Failed to read dropped image", path, e);
            return null;
          }),
      ),
    );
    const dataUrls = results.filter((dataUrl): dataUrl is string => !!dataUrl);
    if (dataUrls.length === 0) {
      showToast("图片读取失败，请确认图片格式和大小", "error");
      return true;
    }
    setPastedImages((prev) => [
      ...prev,
      ...dataUrls.map((dataUrl) => ({ id: `${Date.now()}-${Math.random()}`, dataUrl })),
    ]);
    setIsEmpty(false);
    return true;
  }, [showToast]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDraggingImage(true);
          return;
        }
        if (event.payload.type === "leave") {
          setIsDraggingImage(false);
          return;
        }
        if (event.payload.type === "drop") {
          setIsDraggingImage(false);
          void addImagePaths(event.payload.paths);
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((e) => console.warn("Failed to listen for native file drops", e));

    return () => unlisten?.();
  }, [addImagePaths]);

  // Handle image paste at this level (PromptEditor delegates image items up)
  function handleEditorPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const files = Array.from(e.clipboardData.files);
    if (addImageFiles(files)) {
      e.preventDefault();
      return;
    }

    const items = Array.from(e.clipboardData.items);
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (imageItems.length > 0) {
      e.preventDefault();
      const itemFiles = imageItems.map((item) => item.getAsFile()).filter((f): f is File => !!f);
      addImageFiles(itemFiles);
    }
  }

  // HTML5 fallback for environments where native Tauri file-drop is disabled.
  function handleImageDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isDraggingImage) setIsDraggingImage(true);
    }
  }
  function handleImageDragLeave(e: React.DragEvent<HTMLDivElement>) {
    // Only clear when the pointer actually leaves the compose card.
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDraggingImage(false);
  }
  function handleImageDrop(e: React.DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes("Files")) return;
    const files = Array.from(e.dataTransfer.files);
    if (addImageFiles(files)) e.preventDefault();
    setIsDraggingImage(false);
  }

  return (
    <div style={s.newTaskOuter}>
      {/* Header */}
      <div style={s.newTaskHeader}>
        <img src={agent !== "codex" ? claudeGif : codexGif} alt="" style={s.newTaskClaudeGif} />
        <span style={s.newTaskTitle}>{t("newTask.title")}</span>
      </div>

      {/* Quick skill chips */}
      <QuickSkillBar
        agent={agent}
        onApplyTemplate={(slashName, body) => {
          // 点 chip 与手选技能同理：显式选择优先于自动路由，关掉开关让 badge 让位，
          // 首行写入真正选中的技能名（否则输入区头部仍是 /aib:go，看不出选了什么）
          setAutoRoute(false);
          editorHandle.setPromptBody(slashName, body);
          setIsEmpty(false);
        }}
      />

      {/* Missing context file warning */}
      {hasMdFile === false && (
        <div style={s.agentMissingMdBanner}>
          <TriangleAlert size={15} style={s.agentMissingMdIcon} />
          <div style={s.agentMissingMdBody}>
            <div style={s.agentMissingMdText}>
              <span style={s.agentMissingMdTitle}>
                {
                  t("newTask.instructionsMissing", {
                    file: agent !== "codex" ? "CLAUDE.md" : "AGENTS.md",
                  }).split(agent !== "codex" ? "CLAUDE.md" : "AGENTS.md")[0]
                }
                <code style={s.agentMissingMdCode}>
                  {agent !== "codex" ? "CLAUDE.md" : "AGENTS.md"}
                </code>{" "}
                {
                  t("newTask.instructionsMissing", {
                    file: agent !== "codex" ? "CLAUDE.md" : "AGENTS.md",
                  }).split(agent !== "codex" ? "CLAUDE.md" : "AGENTS.md")[1]
                }
              </span>{" "}
              {t("newTask.addInstructions", {
                file: agent !== "codex" ? "CLAUDE.md" : "AGENTS.md",
                agent: agent === "codex" ? "Codex" : agent === "happy" ? "Happy" : "Claude Code",
              })}
            </div>
            <button
              type="button"
              style={initButtonHovered ? s.agentMissingMdInitBtnHovered : s.agentMissingMdInitBtn}
              onClick={handleInitializeMd}
              onMouseEnter={() => setInitButtonHovered(true)}
              onMouseLeave={() => setInitButtonHovered(false)}
            >
              <Sparkles size={13} strokeWidth={2} />
              {t("newTask.initializeButton")}
            </button>
          </div>
        </div>
      )}

      {/* Hook fallback / upgrade hint (soft — does not block task start) */}
      {hookBanner && (
        <div style={s.agentMissingMdBanner}>
          <TriangleAlert size={15} style={s.hookFallbackIcon} />
          <div style={s.hookFallbackText}>{hookBanner}</div>
        </div>
      )}

      {/* Compose card */}
      <div
        style={s.composeCardRelative}
        onPaste={handleEditorPaste}
        onDragOver={handleImageDragOver}
        onDragLeave={handleImageDragLeave}
        onDrop={handleImageDrop}
      >
        {/* Drop hint overlay (shown while dragging image files from the OS) */}
        {isDraggingImage && (
          <div style={s.imageDropOverlay}>
            <span>{t("newTask.dropImageHint")}</span>
          </div>
        )}
        {/* Mention dropdown */}
        {mentionSearch !== null && (
          <MentionPopover
            mentionSearch={mentionSearch}
            mentionItems={mentionItems}
            mentionIndex={mentionIndex}
            filesLoading={filesLoading}
            isCrossMode={isCrossMode}
            isCrossLoading={isCrossLoading}
            activeCrossProject={activeCrossProject}
            onSelectFile={() => setMentionSearch(null)}
            onSelectProject={(proj) => {
              setMentionSearch(`${proj.name}/`);
              setMentionIndex(0);
            }}
            onSetMentionIndex={setMentionIndex}
          />
        )}

        {/* Skill dropdown (`/` 行首触发) */}
        {slashSearch !== null && slashItems.length > 0 && (
          <SkillMentionPopover
            skills={slashItems}
            index={slashIndex}
            onSelect={() => setSlashSearch(null)}
            onSetIndex={setSlashIndex}
          />
        )}

        {/* Inline editor */}
        <PromptEditor
          editorRef={editorRef}
          isComposingRef={isComposingRef}
          isEmpty={isEmpty}
          mentionItems={mentionSearch !== null ? mentionItems : []}
          mentionIndex={mentionIndex}
          skillItems={slashSearch !== null ? slashItems : []}
          skillIndex={slashIndex}
          onSetIsEmpty={setIsEmpty}
          onUpdateMention={updateMentionState}
          onSelectFile={() => setMentionSearch(null)}
          onSelectProject={(proj) => {
            setMentionSearch(`${proj.name}/`);
            setMentionIndex(0);
          }}
          onSelectSkill={() => {
            setSlashSearch(null);
            // 输入区打 `/` 选技能也是显式选择，与下拉框入口一致地让位
            setAutoRoute(false);
          }}
          onSetMentionIndex={setMentionIndex}
          onSetSkillIndex={setSlashIndex}
          sendShortcut={sendShortcut}
          onSubmit={handleSubmit}
          onContentChange={(content) => {
            editorContentRef.current = content;
          }}
          onPasteLargeText={(text) => {
            setPastedTexts((prev) => [...prev, { id: `${Date.now()}-${Math.random()}`, text }]);
            setIsEmpty(false);
          }}
          projectPath={project.path}
          pathSeparator={project.path.includes("\\") ? "\\" : "/"}
        />

        {/* Attachment previews (images + pasted text on a single row) */}
        {(pastedImages.length > 0 || pastedTexts.length > 0) && (
          <div style={s.attachmentsRow}>
            <ImageAttachments
              images={pastedImages}
              onRemove={(id) => {
                setPastedImages((prev) => {
                  const next = prev.filter((i) => i.id !== id);
                  if (next.length === 0 && pastedTexts.length === 0) {
                    const text = editorContentRef.current.text;
                    const hasChips = editorContentRef.current.hasChips;
                    setIsEmpty(!text.trim() && !hasChips);
                  }
                  return next;
                });
              }}
            />
            <TextAttachments
              texts={pastedTexts}
              onRemove={(id) => {
                setPastedTexts((prev) => {
                  const next = prev.filter((t) => t.id !== id);
                  if (next.length === 0 && pastedImages.length === 0) {
                    const text = editorContentRef.current.text;
                    const hasChips = editorContentRef.current.hasChips;
                    setIsEmpty(!text.trim() && !hasChips);
                  }
                  return next;
                });
              }}
            />
          </div>
        )}

        {/* Toolbar */}
        <AgentPermSelector
          agent={agent}
          permMode={permMode}
          planMode={planMode}
          isEmpty={isEmpty}
          hasImages={pastedImages.length > 0 || pastedTexts.length > 0}
          saveAsTodoDisabledReason={
            launchMode === "worktree" ? t("newTask.worktreeMustSend") : undefined
          }
          sendShortcutKeys={getSendShortcutKeys(sendShortcut, APP_PLATFORM)}
          happyAvailable={happyAvailable}
          modelSelector={
            <TaskModelSelector
              catalog={
                agent === "claude" ? CLAUDE_MODEL_CATALOG : appSettings.codex_model_catalog
              }
              model={model}
              reasoningEffort={reasoningEffort}
              defaultModel={agent === "claude" ? CLAUDE_DEFAULT_MODEL : undefined}
              onSetModel={setModel}
              onSetReasoningEffort={setReasoningEffort}
            />
          }
          onSetAgent={(nextAgent) => {
            if (nextAgent !== agent) {
              // 换 agent 后旧模型 ID 不再适用；claude 回落到固定默认而非「无」
              setModel(nextAgent === "claude" ? CLAUDE_DEFAULT_MODEL : undefined);
              setReasoningEffort(undefined);
            }
            setAgent(nextAgent);
          }}
          onSetPermMode={setPermMode}
          onTogglePlanMode={() => setPlanMode((v) => !v)}
          onAddImages={(dataUrls) => {
            setPastedImages((prev) => [
              ...prev,
              ...dataUrls.map((dataUrl) => ({
                id: `${Date.now()}-${Math.random()}`,
                dataUrl,
              })),
            ]);
            setIsEmpty(false);
          }}
          onSubmit={handleSubmit}
        />
      </div>

      {/* Launch mode + base branch (compose card 外、独立一栏) */}
      <div style={s.launchModeBar}>
        <LaunchModeSelector
          projectRoot={project.path}
          repoPath={repoPath}
          roots={roots}
          launchMode={launchMode}
          baseBranch={baseBranch}
          onSetLaunchMode={setLaunchMode}
          onSetBaseBranch={setBaseBranch}
          onSetRepoPath={onSetRepoPath}
        />
        {agent !== "codex" && (
          <>
            <AutoRouteToggle checked={autoRoute} onToggle={setAutoRoute} />
            <SkillSelector
              skills={skills}
              onPick={(slashName) => {
                // 手选技能是显式选择，优先于自动路由：关掉开关，badge 随之移除
                setAutoRoute(false);
                editorHandle.insertSkill(slashName);
              }}
            />
          </>
        )}
        <OptimizePromptButton
          disabled={isEmpty}
          getBody={() => {
            // 只把正文交给优化，slash 头（技能/路由）留在本地重新拼回去，
            // 否则优化模型可能把命令行当正文改写掉
            const body = splitSkillHead(stripAutoRoutePrefix(editorHandle.serialize())).body;
            return body.trim() || null;
          }}
          optimize={handleOptimize}
          onOptimized={(text) => {
            const head = splitSkillHead(stripAutoRoutePrefix(editorHandle.serialize())).head;
            editorHandle.setPromptBody(head, text);
            editorHandle.syncAutoRoute(autoRoute, AUTO_ROUTE_SLASH);
          }}
        />
      </div>
    </div>
  );
}
