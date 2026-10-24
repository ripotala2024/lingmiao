import { useRef, useCallback, useEffect } from "react";
import type { Project } from "../../types";
import type { ClaudeSkillInfo } from "../../types";
import { CODE_EXTS } from "../../utils";
import type { FileEntry, CrossProjectRef, MentionItem } from "./MentionPopover";
import { useI18n } from "../../i18n";
import { APP_PLATFORM } from "../../platform";
import {
  readDragPayload,
  toProjectRelative,
  LINGMIAO_FILE_MIME,
} from "../file-explorer/dragUtils";
import {
  FILE_TREE_POINTER_DRAG_EVENT,
  type FileTreePointerDragDetail,
} from "../pathDrop";
import {
  shouldInsertPromptNewlineKey,
  shouldSubmitPromptKey,
  type SendShortcut,
} from "../../shortcuts";
import s from "../../styles";

const FILE_CODE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 12.5 8 15l2 2.5"/><path d="m14 12.5 2 2.5-2 2.5"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/></svg>`;
const FILE_TEXT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`;
const FOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`;

function getMentionInfo(): {
  node: Text;
  atOffset: number;
  endOffset: number;
  query: string;
} | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return null;
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const textNode = range.startContainer as Text;
  const textBefore = textNode.textContent!.substring(0, range.startOffset);
  const atIdx = textBefore.lastIndexOf("@");
  if (atIdx === -1) return null;
  const query = textBefore.substring(atIdx + 1);
  if (query.includes(" ") || query.includes("\n")) return null;
  return { node: textNode, atOffset: atIdx, endOffset: range.startOffset, query };
}

// 检测光标前的 `/技能` 触发，仅在行首（`/` 之前同行只有空白）生效
function getSlashInfo(): {
  node: Text;
  slashOffset: number;
  endOffset: number;
  query: string;
} | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return null;
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const textNode = range.startContainer as Text;
  const textBefore = textNode.textContent!.substring(0, range.startOffset);
  const slashIdx = textBefore.lastIndexOf("/");
  if (slashIdx === -1) return null;
  // 行首约束：`/` 之前（最后一个换行之后）的同行内容必须为空白
  const lineStart = textBefore.lastIndexOf("\n") + 1;
  if (textBefore.substring(lineStart, slashIdx).trim() !== "") return null;
  const query = textBefore.substring(slashIdx + 1);
  if (query.includes(" ") || query.includes("\n") || query.includes("/")) return null;
  return { node: textNode, slashOffset: slashIdx, endOffset: range.startOffset, query };
}

function createChipElement(
  file: FileEntry,
  crossProject?: CrossProjectRef,
  isDir?: boolean,
): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.dataset.filePath = file.path;
  chip.dataset.fileExt = file.ext;
  if (isDir) chip.dataset.isDir = "true";
  if (crossProject) {
    chip.dataset.projectId = crossProject.id;
    chip.dataset.projectPath = crossProject.path;
    chip.dataset.projectName = crossProject.name;
  }

  const iconSpan = document.createElement("span");
  iconSpan.innerHTML = isDir ? FOLDER_SVG : CODE_EXTS.has(file.ext) ? FILE_CODE_SVG : FILE_TEXT_SVG;
  iconSpan.style.cssText = "display:inline-flex;align-items:center;flex-shrink:0;";

  chip.appendChild(iconSpan);

  if (crossProject) {
    const projSpan = document.createElement("span");
    projSpan.textContent = crossProject.name;
    projSpan.style.cssText = "opacity:0.55;font-size:11.5px;flex-shrink:0;";

    const sepSpan = document.createElement("span");
    sepSpan.textContent = "/";
    sepSpan.style.cssText = "opacity:0.35;font-size:11px;flex-shrink:0;margin:0 1px;";

    const nameSpan = document.createElement("span");
    nameSpan.textContent = file.name;

    chip.appendChild(projSpan);
    chip.appendChild(sepSpan);
    chip.appendChild(nameSpan);
  } else {
    const nameSpan = document.createElement("span");
    nameSpan.textContent = file.name;
    chip.appendChild(nameSpan);
  }

  const baseStyles = [
    "display:inline-flex",
    "align-items:center",
    "gap:3px",
    "padding:0px 4px 0px 3px",
    "border:none",
    "border-radius:3px",
    "font-size:13.5px",
    "font-weight:500",
    "color:var(--accent)",
    "vertical-align:middle",
    "margin:0 1px",
    "cursor:default",
    "-webkit-user-select:none",
    "user-select:none",
    "line-height:inherit",
    "opacity:0.85",
  ];

  chip.style.cssText = [
    ...baseStyles,
    crossProject
      ? "background:color-mix(in srgb, var(--accent) 8%, transparent)"
      : "background:none",
  ].join(";");

  return chip;
}

function getAdjacentChip(range: Range, key: "Backspace" | "Delete"): HTMLElement | null {
  if (!range.collapsed) return null;

  const { startContainer: node, startOffset } = range;
  const isBackspace = key === "Backspace";

  let sibling: Node | undefined | null;

  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || "";
    const adjacentText = isBackspace ? text.slice(0, startOffset) : text.slice(startOffset);
    if (adjacentText.trim()) return null;
    sibling = isBackspace ? node.previousSibling : node.nextSibling;
  } else if (node.nodeType === Node.ELEMENT_NODE) {
    sibling = node.childNodes[isBackspace ? startOffset - 1 : startOffset];
  }

  while (sibling?.nodeType === Node.TEXT_NODE && !(sibling.textContent || "").trim()) {
    sibling = isBackspace ? sibling.previousSibling : sibling.nextSibling;
  }

  return sibling instanceof HTMLElement && sibling.dataset.filePath ? sibling : null;
}

function removeChipAtCaret(chip: HTMLElement) {
  const parent = chip.parentNode;
  if (!parent) return;
  const index = Array.prototype.indexOf.call(parent.childNodes, chip);
  const trailingSpace = chip.nextSibling;

  chip.remove();
  if (trailingSpace?.nodeType === Node.TEXT_NODE && trailingSpace.textContent === " ") {
    trailingSpace.remove();
  }

  const range = document.createRange();
  range.setStart(parent, Math.min(index, parent.childNodes.length));
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/**
 * 智能路由标识（badge）：输入区里代表 `/aib:go` 的原子块。
 *
 * 归属权：开关（NewTaskView 的 autoRoute state）是唯一数据源，badge 只是它的可视化映射。
 * 因此 badge 不可编辑、不可退格删除——想去掉必须点开关。这样永远不存在
 * 「DOM 与 state 不同步」的状态，省掉双向同步的一堆边界情况（全选删除、粘贴覆盖、
 * 撤销、输入法组合键）。
 */
export const AUTO_ROUTE_BADGE_SELECTOR = "[data-auto-route]";

export function createAutoRouteBadge(slashName: string): HTMLSpanElement {
  const badge = document.createElement("span");
  // contentEditable=false 让它成为原子块；不加 data-file-path，避免被 @提及 的
  // chip 逻辑（getAdjacentChip / removeChipAtCaret）当成可删除的文件 chip。
  // 用 setAttribute 而非 IDL 赋值：jsdom 下 IDL 赋值不落成 HTML 属性，无法断言
  badge.setAttribute("contenteditable", "false");
  badge.dataset.autoRoute = slashName;
  badge.className = "auto-route-badge";
  badge.textContent = slashName;
  return badge;
}

/**
 * 让编辑器里的 badge 与开关状态对齐（幂等）。
 * 开启且不存在 → 插到最前面；关闭且存在 → 连同后随空格一起移除。
 */
export function syncAutoRouteBadge(
  editor: HTMLElement,
  enabled: boolean,
  slashName: string,
): void {
  const existing = editor.querySelector<HTMLElement>(AUTO_ROUTE_BADGE_SELECTOR);

  if (!enabled) {
    if (!existing) return;
    const trailing = existing.nextSibling;
    existing.remove();
    // 插入时补的那个空格要一并回收，否则反复开关会攒出一串空格
    if (trailing?.nodeType === Node.TEXT_NODE && trailing.textContent === " ") {
      trailing.remove();
    }
    return;
  }

  if (existing) {
    // slashName 变了（理论上不会）也保持同步
    if (existing.dataset.autoRoute !== slashName) {
      existing.dataset.autoRoute = slashName;
      existing.textContent = slashName;
    }
    return;
  }

  const badge = createAutoRouteBadge(slashName);
  editor.insertBefore(badge, editor.firstChild);
  badge.after(document.createTextNode(" "));
}

/** 编辑器正文（不含 badge）——badge 是开关的映射，不该让空输入被判成非空。 */
export function editorTextWithoutBadge(editor: HTMLElement): string {
  const badge = editor.querySelector<HTMLElement>(AUTO_ROUTE_BADGE_SELECTOR);
  if (!badge) return editor.textContent || "";
  const full = editor.textContent || "";
  const badgeText = badge.textContent || "";
  // badge 恒在最前面，去掉一次前缀即可
  return full.startsWith(badgeText) ? full.slice(badgeText.length) : full;
}

export function serializeEditor(editor: HTMLDivElement): string {
  const parts: string[] = [];

  function walk(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || "");
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.tagName === "BR") {
        parts.push("\n");
      } else if (el.dataset.autoRoute) {
        // 路由头与正文之间留空行，与 withAutoRoutePrefix 的拼装格式一致
        parts.push(`${el.dataset.autoRoute}\n\n`);
      } else if (el.dataset.filePath) {
        if (el.dataset.projectPath) {
          parts.push(`@${el.dataset.projectPath}/${el.dataset.filePath}`);
        } else {
          parts.push(`@${el.dataset.filePath}`);
        }
      } else if (el.tagName === "DIV" || el.tagName === "P") {
        if (parts.length > 0 && parts[parts.length - 1] !== "\n") {
          parts.push("\n");
        }
        el.childNodes.forEach(walk);
      } else {
        el.childNodes.forEach(walk);
      }
    }
  }

  editor.childNodes.forEach(walk);
  return parts
    .join("")
    .replace(/\u00A0/g, " ")
    .replace(/\u200B/g, "")
    .trim();
}

function insertEditorLineBreak() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const newline = document.createTextNode("\n");
  range.insertNode(newline);
  range.setStart(newline, 1);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

export interface PromptEditorHandle {
  serialize: () => string;
  clear: () => void;
  focus: () => void;
  insertSkill: (slashName: string) => void;
  insertText: (text: string) => void;
  /**
   * 整段改写输入区：可选的 slash 头独占首行，正文跟在空行之后。
   * badge 不在这里重建——调用方随后自己 `syncAutoRoute` 对齐开关（唯一数据源）。
   */
  setPromptBody: (head: string, body: string) => void;
  /** 让输入区里的智能路由标识与开关状态对齐（开关是唯一数据源） */
  syncAutoRoute: (enabled: boolean, slashName: string) => void;
  /** 输入区是否已有用户手选的 slash 技能（badge 不算） */
  hasExplicitSkill: () => boolean;
}

export interface PromptEditorContent {
  html: string;
  text: string;
  hasChips: boolean;
}

export function usePromptEditor() {
  const editorRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);

  const handle: PromptEditorHandle = {
    serialize: () => (editorRef.current ? serializeEditor(editorRef.current) : ""),
    clear: () => {
      if (editorRef.current) editorRef.current.innerHTML = "";
    },
    focus: () => editorRef.current?.focus(),
    syncAutoRoute: (enabled: boolean, slashName: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      syncAutoRouteBadge(editor, enabled, slashName);
      // 程序化改动不触发 input 事件，手动派发以驱动 isEmpty / 内容捕获
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
    hasExplicitSkill: () => {
      const editor = editorRef.current;
      if (!editor) return false;
      return editorTextWithoutBadge(editor).trimStart().startsWith("/");
    },
    insertSkill: (slashName: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const sel = window.getSelection();
      const text = document.createTextNode(`${slashName} `);
      // 光标在编辑器内则就地插入，否则追加到末尾
      let range: Range;
      if (sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer)) {
        range = sel.getRangeAt(0);
        range.deleteContents();
      } else {
        range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      range.insertNode(text);
      const after = document.createRange();
      after.setStart(text, text.length);
      after.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(after);
      // 程序化插入不触发 input 事件，手动派发以驱动 isEmpty/捕获/提及更新
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
    setPromptBody: (head: string, body: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.innerHTML = "";
      const frag = document.createDocumentFragment();
      const lines = [...(head ? [head, ""] : []), ...body.split("\n")];
      // 首个正文行的末尾——光标落这里，用户接着就能补内容
      let caretTarget: Text | null = null;
      lines.forEach((line, i) => {
        if (i > 0) frag.appendChild(document.createElement("br"));
        const node = document.createTextNode(line);
        frag.appendChild(node);
        if (!caretTarget && line && (!head || i > 1)) caretTarget = node;
      });
      editor.appendChild(frag);
      editor.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      if (caretTarget) {
        range.setStart(caretTarget, (caretTarget as Text).length);
      } else {
        range.selectNodeContents(editor);
      }
      range.collapse(caretTarget ? true : false);
      sel?.removeAllRanges();
      sel?.addRange(range);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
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
  };

  return { editorRef, isComposingRef, handle };
}

export function PromptEditor({
  editorRef,
  isComposingRef,
  isEmpty,
  mentionItems,
  mentionIndex,
  skillItems,
  skillIndex,
  onSetIsEmpty,
  onUpdateMention,
  onSelectFile,
  onSelectProject,
  onSelectSkill,
  onSetMentionIndex,
  onSetSkillIndex,
  sendShortcut,
  onSubmit,
  onContentChange,
  onPasteLargeText,
  projectPath,
  pathSeparator = "/",
}: {
  editorRef: React.RefObject<HTMLDivElement | null>;
  isComposingRef: React.MutableRefObject<boolean>;
  isEmpty: boolean;
  mentionItems: MentionItem[];
  mentionIndex: number;
  skillItems: ClaudeSkillInfo[];
  skillIndex: number;
  onSetIsEmpty: (empty: boolean) => void;
  onUpdateMention: () => void;
  onSelectFile: (file: FileEntry, crossProject?: CrossProjectRef) => void;
  onSelectProject: (project: Project) => void;
  onSelectSkill: (slashName: string) => void;
  onSetMentionIndex: (index: number) => void;
  onSetSkillIndex: (index: number) => void;
  sendShortcut: SendShortcut;
  onSubmit: (immediate: boolean) => void;
  onContentChange?: (content: PromptEditorContent) => void;
  onPasteLargeText?: (text: string) => void;
  projectPath?: string;
  pathSeparator?: string;
}) {
  const { t } = useI18n();
  const captureContent = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    onContentChange?.({
      // badge 是开关的映射而非用户输入，不计入正文——否则只勾开关就会被判成非空，
      // 让「发送」按钮亮起、草稿被误存
      text: editorTextWithoutBadge(editor),
      html: editor.innerHTML,
      hasChips: !!editor.querySelector("[data-file-path]"),
    });
  }, [editorRef, onContentChange]);

  const selectFile = useCallback(
    (file: FileEntry, crossProject?: CrossProjectRef) => {
      const editor = editorRef.current;
      if (!editor) return;
      const info = getMentionInfo();
      if (!info) return;

      const { node, atOffset, endOffset } = info;
      const range = document.createRange();
      range.setStart(node, atOffset);
      range.setEnd(node, endOffset);
      range.deleteContents();

      const chip = createChipElement(file, crossProject);
      range.insertNode(chip);

      const space = document.createTextNode(" ");
      chip.after(space);
      const newRange = document.createRange();
      newRange.setStart(space, 1);
      newRange.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(newRange);

      onSelectFile(file, crossProject);
      onSetIsEmpty(false);
      captureContent();
      editor.focus();
    },
    [captureContent, editorRef, onSelectFile, onSetIsEmpty],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!projectPath) return;
      const payload = readDragPayload(e);
      if (!payload) return;
      e.preventDefault();
      const editor = editorRef.current;
      if (!editor) return;

      const rel = toProjectRelative(payload.path, projectPath, pathSeparator);
      const lastSep = rel.lastIndexOf(pathSeparator);
      const file: FileEntry = {
        path: rel,
        name: payload.name,
        dir: lastSep >= 0 ? rel.slice(0, lastSep) : "",
        ext: payload.isDir ? "" : (payload.name.includes(".") ? payload.name.split(".").pop()! : ""),
      };
      const chip = createChipElement(file, undefined, payload.isDir);

      // 优先插到拖放位置的光标；否则追加到编辑器末尾
      const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      let range: Range;
      if (caret && editor.contains(caret.startContainer)) {
        range = caret;
      } else {
        range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      range.insertNode(chip);

      const space = document.createTextNode(" ");
      chip.after(space);
      const newRange = document.createRange();
      newRange.setStart(space, 1);
      newRange.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(newRange);

      onSelectFile(file);
      onSetIsEmpty(false);
      captureContent();
      editor.focus();
    },
    [captureContent, editorRef, onSelectFile, onSetIsEmpty, projectPath, pathSeparator],
  );

  // 监听文件树的 pointer drag（非原生 HTML5 drag），实现从右侧面板拖文件到编辑器
  useEffect(() => {
    if (!projectPath) return;
    function handlePointerDrag(event: Event) {
      const { detail } = event as CustomEvent<FileTreePointerDragDetail>;
      if (detail.type !== "drop" || detail.paths.length === 0) return;
      const editor = editorRef.current;
      if (!editor) return;
      const rect = editor.getBoundingClientRect();
      if (
        detail.x < rect.left ||
        detail.x > rect.right ||
        detail.y < rect.top ||
        detail.y > rect.bottom
      ) {
        return;
      }

      // 对每个拖入的路径插入 chip
      for (let i = 0; i < detail.paths.length; i++) {
        const absPath = detail.paths[i];
        const nodeInfo = detail.nodes?.[i];
        const sep = pathSeparator;
        const rel = toProjectRelative(absPath, projectPath!, sep);
        const lastSep = rel.lastIndexOf(sep);
        const name = nodeInfo?.name ?? (lastSep >= 0 ? rel.slice(lastSep + sep.length) : rel);
        const isDir = nodeInfo?.isDir ?? false;
        const file: FileEntry = {
          path: rel,
          name,
          dir: lastSep >= 0 ? rel.slice(0, lastSep) : "",
          ext: isDir ? "" : (name.includes(".") ? name.split(".").pop()! : ""),
        };
        const chip = createChipElement(file, undefined, isDir);

        const caret = document.caretRangeFromPoint?.(detail.x, detail.y);
        let range: Range;
        if (caret && editor.contains(caret.startContainer)) {
          range = caret;
        } else {
          range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
        }
        range.insertNode(chip);

        const space = document.createTextNode(" ");
        chip.after(space);
        const newRange = document.createRange();
        newRange.setStart(space, 1);
        newRange.collapse(true);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(newRange);

        onSelectFile(file);
      }
      onSetIsEmpty(false);
      captureContent();
      editor.focus();
    }

    window.addEventListener(FILE_TREE_POINTER_DRAG_EVENT, handlePointerDrag);
    return () => {
      window.removeEventListener(FILE_TREE_POINTER_DRAG_EVENT, handlePointerDrag);
    };
  }, [projectPath, pathSeparator, editorRef, onSelectFile, onSetIsEmpty, captureContent]);

  const selectProject = useCallback(
    (proj: Project) => {
      const editor = editorRef.current;
      if (!editor) return;
      const info = getMentionInfo();
      if (!info) return;

      const { node, atOffset, endOffset } = info;
      const range = document.createRange();
      range.setStart(node, atOffset);
      range.setEnd(node, endOffset);
      range.deleteContents();

      const inserted = document.createTextNode(`@${proj.name}/`);
      range.insertNode(inserted);

      const newRange = document.createRange();
      newRange.setStart(inserted, inserted.length);
      newRange.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(newRange);

      onSelectProject(proj);
      captureContent();
      editor.focus();
    },
    [captureContent, editorRef, onSelectProject],
  );

  const selectSkill = useCallback(
    (slashName: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      const info = getSlashInfo();
      if (!info) return;

      const { node, slashOffset, endOffset } = info;
      const range = document.createRange();
      range.setStart(node, slashOffset);
      range.setEnd(node, endOffset);
      range.deleteContents();

      const inserted = document.createTextNode(`${slashName} `);
      range.insertNode(inserted);

      const newRange = document.createRange();
      newRange.setStart(inserted, inserted.length);
      newRange.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(newRange);

      onSelectSkill(slashName);
      onSetIsEmpty(false);
      captureContent();
      editor.focus();
    },
    [captureContent, editorRef, onSelectSkill, onSetIsEmpty],
  );

  function updateMentionState() {
    const info = getMentionInfo();
    if (info) {
      onUpdateMention();
    } else {
      onUpdateMention();
    }
  }

  function handleInput() {
    const editor = editorRef.current;
    if (!editor) return;
    // Skip processing during IME composition to prevent duplicate text on Linux WebKitGTK
    if (isComposingRef.current) return;
    const text = editor.textContent || "";
    const hasChips = !!editor.querySelector("[data-file-path]");
    onSetIsEmpty(!text.trim() && !hasChips);
    captureContent();
    onUpdateMention();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!isComposingRef.current && (e.key === "Backspace" || e.key === "Delete")) {
      const editor = editorRef.current;
      const sel = window.getSelection();
      if (editor && sel?.rangeCount) {
        const range = sel.getRangeAt(0);
        const chip = getAdjacentChip(range, e.key);
        if (chip) {
          e.preventDefault();
          removeChipAtCaret(chip);
          const text = editor.textContent || "";
          const hasChips = !!editor.querySelector("[data-file-path]");
          onSetIsEmpty(!text.trim() && !hasChips);
          captureContent();
          onUpdateMention();
          return;
        }
      }
    }

    if (mentionItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        onSetMentionIndex(Math.min(mentionIndex + 1, mentionItems.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        onSetMentionIndex(Math.max(mentionIndex - 1, 0));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const item = mentionItems[mentionIndex];
        if (item) {
          if (item.kind === "file") selectFile(item.file, item.crossProject);
          else selectProject(item.project);
        }
        return;
      }
      if (e.key === "Escape") {
        onUpdateMention();
        return;
      }
    }
    if (skillItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        onSetSkillIndex(Math.min(skillIndex + 1, skillItems.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        onSetSkillIndex(Math.max(skillIndex - 1, 0));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const item = skillItems[skillIndex];
        if (item) selectSkill(item.slashName);
        return;
      }
      if (e.key === "Escape") {
        onUpdateMention();
        return;
      }
    }
    if (!isComposingRef.current && shouldSubmitPromptKey(e, sendShortcut, APP_PLATFORM)) {
      e.preventDefault();
      onSubmit(true);
      return;
    }
    if (!isComposingRef.current && shouldInsertPromptNewlineKey(e, sendShortcut, APP_PLATFORM)) {
      e.preventDefault();
      insertEditorLineBreak();
      onSetIsEmpty(false);
      captureContent();
      onUpdateMention();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const items = Array.from(e.clipboardData.items);
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (imageItems.length > 0) {
      // Image paste is handled by the parent — we just prevent default
      return;
    }
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;

    // Large text (>=1000 chars) → treat as attachment
    if (text.length >= 1000 && onPasteLargeText) {
      onPasteLargeText(text);
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    onSetIsEmpty(false);
    captureContent();
    onUpdateMention();
  }

  return (
    <div style={{ position: "relative" }}>
      {isEmpty && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            padding: "22px 24px 12px",
            color: "var(--text-hint)",
            fontSize: 14,
            lineHeight: 1.65,
            pointerEvents: "none",
            userSelect: "none",
            fontFamily: "var(--font-ui)",
          }}
        >
          {t("newTask.promptPlaceholder")}
        </div>
      )}
      <div
        ref={editorRef}
        contentEditable
        role="textbox"
        aria-multiline="true"
        suppressContentEditableWarning
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onDragOver={
          projectPath
            ? (e) => {
                if (e.dataTransfer.types.includes(LINGMIAO_FILE_MIME)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                }
              }
            : undefined
        }
        onDrop={projectPath ? handleDrop : undefined}
        onSelect={updateMentionState}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          // Capture the final composed text after IME composition completes
          const editor = editorRef.current;
          if (editor) {
            const text = editor.textContent || "";
            const hasChips = !!editor.querySelector("[data-file-path]");
            onSetIsEmpty(!text.trim() && !hasChips);
          }
          captureContent();
          onUpdateMention();
        }}
        style={
          {
            ...s.composeTextarea,
            height: 120,
            overflowY: "auto",
            wordBreak: "break-word",
            whiteSpace: "pre-wrap",
            userSelect: "text",
            WebkitUserSelect: "text",
            boxSizing: "border-box",
          } as React.CSSProperties
        }
      />
    </div>
  );
}
