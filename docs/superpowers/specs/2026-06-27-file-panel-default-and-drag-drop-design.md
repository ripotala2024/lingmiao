# 设计：文件面板默认打开 + 文件树拖拽到输入框/终端

- 日期：2026-06-27
- 状态：待用户复核
- 范围：两块独立前端功能（含一处 Rust app_settings 字段）

## 1. 背景与目标

两个用户需求：

1. **功能 A**：项目打开时，右侧文件按钮与文件视图（FileExplorer）默认展开。需带全局开关，用户可关闭这个默认行为。
2. **功能 B**：支持把文件树（FileExplorer）里的文件/文件夹拖拽到两处落点：
   - **新建任务**输入框（PromptEditor，contentEditable）
   - **claude/codex 工作窗口**（RunningView 内的 TerminalView / xterm 终端）

现状（探索结论）：

- 右侧面板状态在 `src/hooks/useProjectPanels.ts`，`rightPanel` 初始为 `null`，故当前默认不展开。
- 项目内**目前没有任何拖拽实现**，功能 B 为全新能力。
- 拖拽源 `FileExplorer/TreeItem` 的 `node.path` 是**绝对路径**，带 `is_dir`/`name`。
- 输入框已有 `@文件 mention chip` 机制：chip 的 `data-file-path` 存**相对项目根**路径，`serializeEditor` 输出 `@相对路径`。
- 终端输入通过已有 `onInput` 回调 → `send_input` 命令注入。
- `AppSettings`（`src-tauri/src/app_settings.rs`）无 `rename_all`，字段统一 **snake_case**，前后端同名。

## 2. 用户已确认的决策

| 维度 | 决策 |
|------|------|
| 功能 A 默认行为 | 默认打开，但加**全局开关**可关（落在 app-level settings，非 project config） |
| 拖入终端注入内容 | `@相对路径`（相对项目根） |
| 拖入输入框呈现 | 复用 `@文件 chip`（文件夹需新增支持） |
| 终端含空格路径 | 注入 `@'相对路径'`（单引号包裹）；不含空格注入 `@相对路径` |
| ShellTerminalPanel（嵌入式 shell） | **本期不做**，仅 agent 工作窗口 |
| 终端注入复用通路 | 复用 TerminalView 已有 `onInput` 回调 |

## 3. 架构与数据流

```
拖拽源（新增）          传输载荷                       落点（新增 onDrop）
FileExplorer/           dataTransfer:                  ┌─ PromptEditor (contentEditable)
  TreeItem              - "application/x-nezha-file"   │    绝对→相对 → createChipElement(支持dir)
  draggable=true          = JSON {path,name,isDir}     │    → 落点插入 chip → 派发 input 事件
  onDragStart           - "text/plain" = node.path     │
                          （兜底，拖到外部可用）        └─ TerminalView (xterm 容器 div)
                                                             绝对→相对 → onInput(formatTerminalRef(rel))
```

要点：

- 自定义 MIME `application/x-nezha-file` 装 JSON `{path,name,isDir}`，同时写 `text/plain` 兜底。
- 绝对转相对：两个落点都能拿到 `projectPath`，用去前缀方式计算；不在项目内则回退绝对路径（理论不触发，文件树只列项目内）。
- 终端注入复用已有 `onInput` 通路，不新增后端命令。

## 4. 组件改动清单

### 功能 A — 文件面板默认打开

| 文件 | 改动 |
|------|------|
| `src-tauri/src/app_settings.rs` | `AppSettings` 加字段 `open_file_panel_on_project_open: bool`，`#[serde(default = "default_true")]`；新增 `fn default_true() -> bool { true }`；`Default::default()` 中置 `true` |
| `src/types.ts` | `AppSettings` 接口加 `open_file_panel_on_project_open: boolean`（snake_case，与 Rust 同名） |
| `src/components/AppSettingsDialog.tsx` | 新增一行 Radix Switch 开关（遵守「交互原语用组件库」铁律） |
| `src/hooks/useProjectPanels.ts` | `useProjectPanels(initialPanel: RightPanel = null)`，`rightPanel` 初始化为该参数 |
| `src/App.tsx` / `src/components/ProjectPage.tsx` | 把 settings 值映射成初始面板 `settings.open_file_panel_on_project_open ? "files" : null` 传入 hook |

> 注意 serde 默认值：旧 `~/.nezha/settings.json` 无此字段时反序列化得 `true`（符合「默认打开」），迁移安全。

### 功能 B — 拖拽源

| 文件 | 改动 |
|------|------|
| `src/components/file-explorer/dragUtils.ts`（新增） | `NEZHA_FILE_MIME`、`setDragPayload`、`readDragPayload`、`toProjectRelative`、`formatTerminalRef` |
| `src/components/file-explorer/TreeItem.tsx` | 根 div 加 `draggable` + `onDragStart={(e) => setDragPayload(e, node)}` |

### 功能 B — 落点 1：输入框

| 文件 | 改动 |
|------|------|
| `src/components/new-task/PromptEditor.tsx` | editor div 加 `onDragOver`（preventDefault + `dropEffect="copy"`）/ `onDrop`；drop 内 `readDragPayload` → `toProjectRelative` → 扩展 `createChipElement` 接受 `{path,name,isDir,ext}`（目录用文件夹图标）→ 在落点插入 chip → 派发 input 事件 |
| `src/components/NewTaskView.tsx` | 给 PromptEditor 传入 `projectPath`、`pathSeparator` props |

> `createChipElement` 现接受 `FileEntry`（含 `ext`）。目录无 `ext`，扩展签名让 `isDir` 时走文件夹图标分支；chip 的 `data-file-path` 写**相对路径**，序列化沿用既有 `@相对路径` 逻辑无需改动。

### 功能 B — 落点 2：终端

| 文件 | 改动 |
|------|------|
| `src/components/TerminalView.tsx` | 容器 div 加 `onDragOver`/`onDrop`；drop 内 `readDragPayload` → `toProjectRelative` → `onInput(formatTerminalRef(rel))`；新增 props `projectPath`、`pathSeparator` |
| `src/components/RunningView.tsx` | 给 TerminalView 传入 `projectPath`、`pathSeparator` |

> ShellTerminalPanel 不改。

## 5. 关键工具实现

```ts
// src/components/file-explorer/dragUtils.ts
export const NEZHA_FILE_MIME = "application/x-nezha-file";

export interface DragPayload { path: string; name: string; isDir: boolean; }

export function setDragPayload(
  e: React.DragEvent,
  node: { path: string; name: string; is_dir: boolean },
) {
  const payload: DragPayload = { path: node.path, name: node.name, isDir: node.is_dir };
  e.dataTransfer.setData(NEZHA_FILE_MIME, JSON.stringify(payload));
  e.dataTransfer.setData("text/plain", node.path); // 兜底
  e.dataTransfer.effectAllowed = "copy";
}

export function readDragPayload(e: React.DragEvent): DragPayload | null {
  const raw = e.dataTransfer.getData(NEZHA_FILE_MIME);
  if (!raw) return null;
  try { return JSON.parse(raw) as DragPayload; } catch { return null; }
}

// 绝对路径 → 相对项目根；不在项目内则回退绝对路径
export function toProjectRelative(absPath: string, projectPath: string, sep: string): string {
  const root = projectPath.endsWith(sep) ? projectPath.slice(0, -sep.length) : projectPath;
  if (absPath === root) return ".";
  if (absPath.startsWith(root + sep)) return absPath.slice(root.length + sep.length);
  return absPath;
}

// 终端注入格式：含空格用单引号包裹
export function formatTerminalRef(rel: string): string {
  return /\s/.test(rel) ? `@'${rel}' ` : `@${rel} `;
}
```

## 6. 边界与错误处理

- payload 解析失败 / 自定义 MIME 缺失（外部文件拖入）→ `readDragPayload` 返回 null，**静默忽略**，不阻断默认行为。
- 路径不在项目内 → `toProjectRelative` 回退绝对路径（理论不触发）。
- 多选拖拽：FileExplorer 当前单选，本期一个一个拖，不支持多选。
- `sep`：复用 FileExplorer 已有 `pathSeparator`。
- 输入框 drop 落点定位：用 `document.caretRangeFromPoint`（或退回末尾）确定插入位置。

## 7. ⚠️ 实现后需真机验证

- **claude/codex 对 `@'相对路径'` 的解析**：单引号包裹是否被 claude/codex CLI 的 `@file` 语法识别，无法仅凭本仓库代码确认（属 CLI 侧语法）。实现后须在真实 claude 工作窗口拖一个含空格路径验证；若不识别，回退为裸引号路径 `'相对路径'`（去掉 `@`）。

## 8. 测试计划（Vitest）

- `dragUtils.test.ts`：
  - `toProjectRelative`：根路径、子路径、`projectPath` 带尾分隔符、不在项目内回退、Windows `\` 分隔符。
  - `formatTerminalRef`：含空格 → `@'...'`、不含空格 → `@...`。
  - `readDragPayload`：合法 JSON / 非法字符串 / 空。
- `PromptEditor` drop：mock `DragEvent`/`dataTransfer`，断言生成带 `data-file-path` 的 chip，`serializeEditor` 输出 `@相对路径`；目录 chip 走文件夹图标分支。
- 功能 A：`useProjectPanels(initialPanel)` 初始值断言；Rust 侧 `AppSettings` 缺字段反序列化得 `true`（serde default 测试）。
- 纯 `draggable` 属性不写测试（无业务逻辑）。

## 9. 不做（YAGNI）

- ShellTerminalPanel 拖入。
- 多选/批量拖拽。
- 拖拽排序、拖出到外部以外的其他 DnD 场景。
- 每项目记忆面板状态（采用全局开关而非 per-project 持久化）。
