// 文件树拖拽工具：拖拽载荷读写 + 绝对/相对路径转换 + 终端注入格式化。
// 拖拽源（TreeItem）与两处落点（PromptEditor、TerminalView）共用。

export const LINGMIAO_FILE_MIME = "application/x-lingmiao-file";

export interface DragPayload {
  path: string;
  name: string;
  isDir: boolean;
}

export function setDragPayload(
  e: React.DragEvent,
  node: { path: string; name: string; is_dir: boolean },
): void {
  const payload: DragPayload = { path: node.path, name: node.name, isDir: node.is_dir };
  e.dataTransfer.setData(LINGMIAO_FILE_MIME, JSON.stringify(payload));
  // 兜底：拖到外部编辑器等非本应用落点时仍可用裸路径
  e.dataTransfer.setData("text/plain", node.path);
  e.dataTransfer.effectAllowed = "copy";
}

export function readDragPayload(e: React.DragEvent): DragPayload | null {
  const raw = e.dataTransfer.getData(LINGMIAO_FILE_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DragPayload;
    if (typeof parsed?.path !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

// 绝对路径 → 相对项目根；不在项目内则回退绝对路径（理论不触发，文件树只列项目内）
export function toProjectRelative(absPath: string, projectPath: string, sep: string): string {
  const root = projectPath.endsWith(sep) ? projectPath.slice(0, -sep.length) : projectPath;
  if (absPath === root) return ".";
  if (absPath.startsWith(root + sep)) return absPath.slice(root.length + sep.length);
  return absPath;
}

// 终端注入格式：含空格用单引号包裹，避免 @file 语法被空格截断
export function formatTerminalRef(rel: string): string {
  return /\s/.test(rel) ? `@'${rel}' ` : `@${rel} `;
}
