import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { attachCopyOnSelect, attachSmartCopy } from "./terminalCopyHelper";
import { useTerminalPathDrop } from "./useTerminalPathDrop";
import {
  DEFAULT_SHIFT_ENTER_NEWLINE,
  matchesTerminalNewline,
  normalizeShiftEnterNewline,
  TERMINAL_NEWLINE_SEQUENCE,
} from "../shortcuts";
import type { TerminalFontSize, TerminalScrollback, FontFamily, ThemeVariant } from "../types";
import {
  applyTerminalThemeOnPanel,
  initTerminal,
  loadWebglAddon,
  attachLinkHandlers,
  safeFit,
  createSmartWriter,
  attachMacWebKitTerminalGuard,
  attachTerminalScrollbarAutoHide,
  applyTerminalFontSize,
  applyTerminalFontFamily,
  applyDomCharSizeOverride,
  refreshTerminalDisplay,
  unregisterActiveTerminal,
} from "./terminalShared";
import { attachLinuxIMEFix, attachMacWebKitShiftInputFix } from "./terminalInputFix";
import { APP_SETTINGS_CHANGED_EVENT } from "./app-settings/types";
import {
  readDragPayload,
  toProjectRelative,
  formatTerminalRef,
  LINGMIAO_FILE_MIME,
} from "./file-explorer/dragUtils";
import "@xterm/xterm/css/xterm.css";

interface ImagePreviewData {
  dataUrl: string;
  mimeType: string;
  byteLength: number;
}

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

// 用 bracketed paste 转义序列包裹一段文本，模拟终端“粘贴”而非逐字输入。
// Claude Code 据此把图片路径识别为 inline 附件；结尾附一个空格分隔多个附件。
function wrapBracketedPaste(text: string): string {
  return `\x1b[200~${text}\x1b[201~ `;
}

function normalizeImageDataUrl(dataUrl: string, file: File): string {
  const mime = file.type.startsWith("image/") ? file.type : imageMimeFromName(file.name);
  if (!mime) return dataUrl;
  return dataUrl
    .replace(/^data:;base64,/, `data:${mime};base64,`)
    .replace(/^data:application\/octet-stream;base64,/, `data:${mime};base64,`);
}

interface TerminalViewProps {
  onInput: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onRegisterTerminal: (
    writeFn: ((data: string, callback?: () => void) => void) | null,
  ) => number;
  onReady?: (generation: number) => void;
  themeVariant: ThemeVariant;
  terminalFontSize: TerminalFontSize;
  terminalScrollback: TerminalScrollback;
  monoFontFamily: FontFamily;
  isActive?: boolean;
  initialData?: string;
  initialSnapshot?: string;
  onSnapshot?: (snapshot: string) => void;
  projectPath?: string;
  taskId?: string;
  pathSeparator?: string;
  /** 点击终端中的文件路径链接时触发，line 从 1 开始 */
  onOpenFile?: (path: string, line?: number) => void;
}

export function TerminalView({
  onInput,
  onResize,
  onRegisterTerminal,
  onReady,
  themeVariant,
  terminalFontSize,
  terminalScrollback,
  monoFontFamily,
  isActive = true,
  initialData,
  initialSnapshot,
  onSnapshot,
  projectPath,
  taskId,
  pathSeparator = "/",
  onOpenFile,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const onInputRef = useRef(onInput);
  const onResizeRef = useRef(onResize);
  const onRegisterRef = useRef(onRegisterTerminal);
  const onReadyRef = useRef(onReady);
  const onSnapshotRef = useRef(onSnapshot);
  const onOpenFileRef = useRef(onOpenFile);
  const lastSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const shiftEnterNewlineRef = useRef<boolean>(DEFAULT_SHIFT_ENTER_NEWLINE);
  const readImageFilesRef = useRef<(files: File[]) => boolean>(() => false);
  onReadyRef.current = onReady;
  onSnapshotRef.current = onSnapshot;
  onOpenFileRef.current = onOpenFile;

  // Keep refs current on every render
  onInputRef.current = onInput;
  onResizeRef.current = onResize;
  onRegisterRef.current = onRegisterTerminal;

  // 仅在 cols/rows 真正变化时回调；否则会触发 resize_pty → SIGWINCH →
  // 下游 TUI（Claude Code / Codex）全屏重绘，导致每次切回都看到一次多余重画。
  const notifyResize = useCallback((cols: number, rows: number) => {
    const last = lastSizeRef.current;
    if (last && last.cols === cols && last.rows === rows) return;
    lastSizeRef.current = { cols, rows };
    onResizeRef.current(cols, rows);
  }, []);

  const insertDroppedPathText = useCallback((text: string) => {
    onInputRef.current(text);
    terminalRef.current?.focus();
  }, []);

  const insertImageDataUrls = useCallback(async (dataUrls: string[]) => {
    if (!projectPath || !taskId || dataUrls.length === 0) return;
    try {
      const paths = await invoke<string[]>("save_task_image_attachments", {
        projectPath,
        taskId,
        images: dataUrls,
      });
      if (paths.length === 0) return;
      // Claude Code 仅在图片路径以 bracketed paste(ESC[200~ … ESC[201~)送入时，
      // 才把它转成 inline [Image] 附件(走 base64 视觉通道)；否则会当普通 @路径
      // 引用，触发 Read 工具——而 Read 读图对自定义 ANTHROPIC_BASE_URL 端点只发
      // 文件名、不发图片数据，导致模型看到空白。故此处用绝对路径 + bracketed
      // paste 包裹，逐个附件注入，复刻终端拖拽/粘贴图片的行为。
      const text = paths.map((path) => wrapBracketedPaste(path)).join("");
      onInputRef.current(text);
      terminalRef.current?.focus();
    } catch (e) {
      console.warn("Failed to attach terminal images", e);
    }
    // pathSeparator 曾用于拼相对路径，改用绝对路径 + bracketed paste 后已不再引用，
    // 留在依赖里只会让回调被无意义重建
  }, [projectPath, taskId]);

  const readImageFiles = useCallback((files: File[]) => {
    const imageFiles = files.filter(isImageFile);
    if (imageFiles.length === 0) return false;
    void Promise.all(
      imageFiles.map((file) => new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          const raw = ev.target?.result as string;
          resolve(raw ? normalizeImageDataUrl(raw, file) : null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      })),
    ).then((results) => insertImageDataUrls(results.filter((dataUrl): dataUrl is string => !!dataUrl)));
    return true;
  }, [insertImageDataUrls]);
  readImageFilesRef.current = readImageFiles;

  const readImagePaths = useCallback(async (paths: string[]) => {
    const imagePaths = paths.filter((path) => !!imageMimeFromName(path));
    if (imagePaths.length === 0) return false;
    const results = await Promise.all(
      imagePaths.map((path) =>
        invoke<ImagePreviewData>("read_dropped_image", { path })
          .then((preview) => preview.dataUrl)
          .catch((e) => {
            console.warn("Failed to read dropped terminal image", path, e);
            return null;
          }),
      ),
    );
    await insertImageDataUrls(results.filter((dataUrl): dataUrl is string => !!dataUrl));
    return true;
  }, [insertImageDataUrls]);

  useEffect(() => {
    if (!isActive || !projectPath || !taskId) return;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        void readImagePaths(event.payload.paths);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((e) => console.warn("Failed to listen for terminal image drops", e));
    return () => unlisten?.();
  }, [isActive, projectPath, taskId, readImagePaths]);

  useTerminalPathDrop({
    containerRef,
    isActive,
    onInsertText: insertDroppedPathText,
    externalDrops: true,
  });

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;

    const { term, fitAddon, whenFontsReady } = initTerminal(
      themeVariant,
      terminalScrollback,
      terminalFontSize,
      monoFontFamily,
    );
    applyTerminalThemeOnPanel(term, themeVariant, container);
    terminalRef.current = term;
    fitAddonRef.current = fitAddon;
    let disposed = false;

    const serializeAddon = new SerializeAddon();
    term.loadAddon(serializeAddon);
    term.open(container);
    // 必须在 term.open() 之后挂：_charSizeService 在 open 时才实例化。
    const disposeCharSizeOverride = applyDomCharSizeOverride(term);
    const disposeScrollbarAutoHide = attachTerminalScrollbarAutoHide(term, container);
    const disposeInputFix = attachMacWebKitShiftInputFix(term);
    const webglHandle = loadWebglAddon(term);
    const disposeLinkHandlers = attachLinkHandlers(term, {
      projectPath,
      onOpenFile: (p, line) => onOpenFileRef.current?.(p, line),
    });

    const size = safeFit(fitAddon, term, container);
    if (size) notifyResize(size.cols, size.rows);

    // 字体 ready 后真实 cell 宽度可能变化，再 fit 一次让 cols/rows 跟上。
    whenFontsReady.then(() => {
      if (disposed) return;
      const s = safeFit(fitAddon, term, container);
      if (s) notifyResize(s.cols, s.rows);
    });

    const focusTerminal = () => {
      window.requestAnimationFrame(() => {
        term.focus();
      });
    };

    const writer = createSmartWriter(term);
    const disposeMacWebKitGuard = attachMacWebKitTerminalGuard({ term, container, writer });

    const terminalGeneration = onRegisterRef.current(writer.write);

    const completeRestore = () => {
      onReadyRef.current?.(terminalGeneration);
      focusTerminal();
    };

    window.requestAnimationFrame(() => {
      const s = safeFit(fitAddon, term, container);
      if (s) notifyResize(s.cols, s.rows);
      if (initialSnapshot) {
        term.write(initialSnapshot, () => {
          if (initialData) {
            term.write(initialData, completeRestore);
            return;
          }
          completeRestore();
        });
        return;
      }
      if (initialData) {
        term.write(initialData, completeRestore);
        return;
      }
      completeRestore();
    });

    const disposeSmartCopy = attachSmartCopy(term, {
      matchesNewline: (e) => matchesTerminalNewline(e, shiftEnterNewlineRef.current),
      onNewline: () => onInputRef.current(TERMINAL_NEWLINE_SEQUENCE),
      onPasteImages: (files) => readImageFilesRef.current(files),
    });
    // 必须挂在 attachMacWebKitTerminalGuard 之后:guard 的 pointerup(恢复
    // textarea + refocus)先按注册顺序执行,复制动作发生在防线状态复原之后。
    const disposeCopyOnSelect = attachCopyOnSelect(term, container);
    const linuxIME = attachLinuxIMEFix(term, (data) => onInputRef.current(data));
    const disposeOnData = { dispose: () => linuxIME.dispose() };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button === 0) {
        focusTerminal();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      window.requestAnimationFrame(() => {
        const s = safeFit(fitAddon, term, container);
        if (s) notifyResize(s.cols, s.rows);
        refreshTerminalDisplay(term);
        term.focus();
      });
    };

    // xterm 的隐藏 textarea 会抢先消费 paste(把复制的文件名当文本敲入),
    // 故在 capture 阶段拦截:若剪贴板含图片则由我们处理并阻止 xterm 的默认粘贴。
    const handlePaste = (e: ClipboardEvent) => {
      const data = e.clipboardData;
      if (!data) return;
      if (readImageFilesRef.current(Array.from(data.files))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const imageItems = Array.from(data.items).filter((item) => item.type.startsWith("image/"));
      if (imageItems.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        readImageFilesRef.current(
          imageItems.map((item) => item.getAsFile()).filter((f): f is File => !!f),
        );
      }
    };

    container.addEventListener("pointerdown", handlePointerDown as EventListener);
    container.addEventListener("paste", handlePaste, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const s = safeFit(fitAddon, term, container);
        if (s) notifyResize(s.cols, s.rows);
      }, 50);
    });
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      // 必须最先 unregister:后续任一 dispose 调用抛错会中断 cleanup,
      // 让 term 永久滞留 activeTerminals,下次 sibling 广播命中 zombie。
      unregisterActiveTerminal(term);
      try {
        const snapshot = serializeAddon.serialize();
        if (snapshot) onSnapshotRef.current?.(snapshot);
      } catch {
        /* ignore */
      }
      onRegisterRef.current(null);
      fitAddonRef.current = null;
      disposeCharSizeOverride();
      webglHandle.dispose();
      disposeLinkHandlers();
      disposeScrollbarAutoHide();
      disposeMacWebKitGuard();
      disposeInputFix();
      disposeSmartCopy();
      disposeCopyOnSelect();
      disposeOnData.dispose();
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      container.removeEventListener("pointerdown", handlePointerDown as EventListener);
      container.removeEventListener("paste", handlePaste, true);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      terminalRef.current = null;
      term.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the configured "insert newline" combo in sync with app settings.
  // Mirrors NewTaskView: load once, then react to the global settings event.
  useEffect(() => {
    function loadNewlineShortcut() {
      invoke<{ terminal_shift_enter_newline?: unknown }>("load_app_settings")
        .then((settings) => {
          shiftEnterNewlineRef.current = normalizeShiftEnterNewline(
            settings.terminal_shift_enter_newline,
          );
        })
        .catch(() => {
          shiftEnterNewlineRef.current = DEFAULT_SHIFT_ENTER_NEWLINE;
        });
    }
    loadNewlineShortcut();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, loadNewlineShortcut);
    return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, loadNewlineShortcut);
  }, []);

  useEffect(() => {
    if (!isActive) return;
    window.requestAnimationFrame(() => {
      if (!fitAddonRef.current || !terminalRef.current || !containerRef.current) return;
      const s = safeFit(fitAddonRef.current, terminalRef.current, containerRef.current);
      if (s) notifyResize(s.cols, s.rows);
      refreshTerminalDisplay(terminalRef.current);
      terminalRef.current.focus();
    });
  }, [isActive, notifyResize]);

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.cursorBlink = isActive;
    }
  }, [isActive]);

  useEffect(() => {
    if (!terminalRef.current || !containerRef.current) return;
    // 后台 task 的 RunningView 容器是 visibility:hidden,此时设置
    // term.options.theme 虽同步生效,但 xterm WebGL renderer 不会把新主题色
    // 提交到不可见的 canvas;等用户切回该 task 时这个 effect 不会再跑,看到的
    // 还是旧主题色。守在 isActive,切回前台 (isActive false→true) 时补 apply 一次。
    if (!isActive) return;
    applyTerminalThemeOnPanel(terminalRef.current, themeVariant, containerRef.current);
    // 主题/对比度变化后 xterm 算出的最终前景色变了，但 WebGL atlas 仍缓存
    // 旧色的 glyph 纹理，不刷新会看到颜色和字形错位。
    refreshTerminalDisplay(terminalRef.current);
  }, [themeVariant, isActive]);

  useEffect(() => {
    if (!terminalRef.current || !fitAddonRef.current || !containerRef.current) return;
    const size = applyTerminalFontSize(
      terminalRef.current,
      fitAddonRef.current,
      terminalFontSize,
      containerRef.current,
    );
    if (size) notifyResize(size.cols, size.rows);
  }, [terminalFontSize, notifyResize]);

  useEffect(() => {
    if (!terminalRef.current || !fitAddonRef.current || !containerRef.current) return;
    const result = applyTerminalFontFamily(
      terminalRef.current,
      fitAddonRef.current,
      monoFontFamily,
      containerRef.current,
    );
    if (!result) return;
    if (result.immediate) notifyResize(result.immediate.cols, result.immediate.rows);
    let cancelled = false;
    result.whenSettled.then((s) => {
      if (cancelled || !s) return;
      notifyResize(s.cols, s.rows);
    });
    return () => {
      cancelled = true;
    };
  }, [monoFontFamily, notifyResize]);

  return (
    <div
      ref={containerRef}
      className="lingmiao-xterm-host"
      onDragOver={
        projectPath
          ? (e) => {
              if (
                e.dataTransfer.types.includes(LINGMIAO_FILE_MIME) ||
                e.dataTransfer.types.includes("Files")
              ) {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
              }
            }
          : undefined
      }
      onDrop={
        projectPath
          ? (e) => {
              if (e.dataTransfer.types.includes("Files")) {
                if (readImageFiles(Array.from(e.dataTransfer.files))) e.preventDefault();
                return;
              }
              const payload = readDragPayload(e);
              if (!payload) return;
              e.preventDefault();
              const rel = toProjectRelative(payload.path, projectPath, pathSeparator);
              onInputRef.current(formatTerminalRef(rel));
            }
          : undefined
      }
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        cursor: "text",
      }}
    />
  );
}
