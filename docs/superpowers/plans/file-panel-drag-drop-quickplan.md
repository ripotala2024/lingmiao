# Quickplan：文件面板默认打开 + 文件树拖拽到输入框/终端

- 来源 spec：`docs/superpowers/specs/2026-06-27-file-panel-default-and-drag-drop-design.md`
- 路径：aib 轻量任务 → 计划模式直达
- 验证方式：`pnpm test`（新增单测）+ `pnpm build`（tsc 类型检查）+ 真机验证终端 `@'路径'`

## 做什么（按提交粒度分两组）

### 组 1 — 功能 A：文件面板默认打开（带全局开关）

后端：
1. `src-tauri/src/app_settings.rs`
   - 加 `fn default_true() -> bool { true }`
   - `AppSettings` 加字段 `#[serde(default = "default_true")] pub open_file_panel_on_project_open: bool`
   - `Default::default()` 中置 `true`
   - 仿 `save_terminal_scrollback` 加命令 `save_open_file_panel_on_project_open(enabled: bool) -> Result<AppSettings, String>`（`spawn_blocking` + `settings_lock` + `atomic_write`）
   - `src-tauri/src/lib.rs` 的 `invoke_handler!` 注册新命令

前端：
2. `src/types.ts`：`AppSettings` 接口加 `open_file_panel_on_project_open: boolean`
3. `src/App.tsx`
   - 加 state `openFilePanelOnOpen`（初值 `true`）
   - `load_app_settings` 的 `.then` 里读取该字段写入 state
   - 加 `handleOpenFilePanelToggle`：setState + `invoke("save_open_file_panel_on_project_open", { enabled })`
   - 把值与回调传给 AppSettingsDialog → GeneralPanel
   - 把值传给 ProjectPage（作为面板初值来源）
4. `src/components/app-settings/GeneralPanel.tsx`：加一行 `role="switch"` 开关（仿 `AgentPathSection` 的 `s.shortcutSwitchTrack/Thumb` 模式），props 加 `openFilePanelOnProjectOpen` + `onOpenFilePanelChange`
5. `src/components/AppSettingsDialog.tsx`：透传上述两个 props 到 GeneralPanel
6. `src/hooks/useProjectPanels.ts`：`useProjectPanels(initialPanel: RightPanel = null)`，`useState<RightPanel>(initialPanel)`
7. `src/components/ProjectPage.tsx`：接收 `openFilePanelOnProjectOpen` prop，调用 `useProjectPanels(openFilePanelOnProjectOpen ? "files" : null)`
8. i18n：`src/i18n.tsx` 加开关 label/hint 文案键（zh + en）

> 注意：`useProjectPanels` 初值只在 hook 首次挂载生效。ProjectPage 在项目间切换若不重新挂载，需确认 key。当前 ProjectPage 切项目的行为待执行时确认——若同一 ProjectPage 实例跨项目复用，初值只在首次生效（符合「打开时」语义，可接受）。

### 组 2 — 功能 B：文件树拖拽

新增工具：
9. `src/components/file-explorer/dragUtils.ts`（新建）：`NEZHA_FILE_MIME`、`DragPayload`、`setDragPayload`、`readDragPayload`、`toProjectRelative`、`formatTerminalRef`（实现见 spec §5）

拖拽源：
10. `src/components/file-explorer/TreeItem.tsx`：根 div 加 `draggable` + `onDragStart={(e) => setDragPayload(e, node)}`

落点 1 输入框：
11. `src/components/new-task/PromptEditor.tsx`
    - `createChipElement` 扩展：接受 `{ path, name, ext, isDir }`（目录用文件夹 SVG 图标，新增 `FILE_DIR_SVG` 常量）
    - editor div 加 `onDragOver`（preventDefault + `dataTransfer.dropEffect = "copy"`）/ `onDrop`
    - `onDrop`：`readDragPayload` → 空则 return；`toProjectRelative(payload.path, projectPath, sep)` → 用 `document.caretRangeFromPoint(e.clientX, e.clientY)` 定位（拿不到则末尾）→ 插入 chip + 尾随空格 → 派发 input 事件
    - props 加 `projectPath: string`、`pathSeparator: string`
12. `src/components/NewTaskView.tsx`：给 PromptEditor 传 `projectPath={project.path}`、`pathSeparator`（从 props/平台取，与 FileExplorer 同源）

落点 2 终端：
13. `src/components/TerminalView.tsx`
    - 容器 div（`containerRef` 所在）加 `onDragOver`/`onDrop`
    - `onDrop`：`readDragPayload` → `toProjectRelative` → `onInputRef.current(formatTerminalRef(rel))`
    - props 加 `projectPath: string`、`pathSeparator: string`
14. `src/components/RunningView.tsx`：给 TerminalView 传 `projectPath`、`pathSeparator`（ShellTerminalPanel 不改）

### 测试
15. `src/test/drag-utils.test.ts`（新建）：`toProjectRelative`（根/子路径/尾分隔符/不在项目内回退/Windows `\`）、`formatTerminalRef`（含/不含空格）、`readDragPayload`（合法/非法/空）
16. `src/test/prompt-editor-drop.test.tsx`（新建）：mock DragEvent/dataTransfer，断言文件 drop 生成 `data-file-path` chip 且 `serializeEditor` 输出 `@相对路径`；目录 drop 走文件夹图标分支
17. 功能 A：在合适测试文件断言 `useProjectPanels("files")` 初值；Rust 可选加 serde default 单测（缺字段反序列化得 `true`）

## 改哪些文件

新建 3：`dragUtils.ts`、`drag-utils.test.ts`、`prompt-editor-drop.test.tsx`
改动后端 2：`app_settings.rs`、`lib.rs`
改动前端 9：`types.ts`、`App.tsx`、`GeneralPanel.tsx`、`AppSettingsDialog.tsx`、`useProjectPanels.ts`、`ProjectPage.tsx`、`i18n.tsx`、`TreeItem.tsx`、`PromptEditor.tsx`、`NewTaskView.tsx`、`TerminalView.tsx`、`RunningView.tsx`

## 验证
- `pnpm test`（含新增单测全绿）
- `pnpm build`（tsc 严格模式无错）
- 真机：拖含空格路径到 claude 工作窗口，确认 `@'路径'` 被识别；不识别则回退裸引号路径（改 `formatTerminalRef`）
- Rust：`cargo +stable build`（按 MEMORY：须 `+stable`，否则 nightly 报 pathfinder_simd 错）

## 执行顺序
组 1（功能 A，含后端）→ 组 2（功能 B）→ 测试 → build/cargo → 真机验证 → 调 superpowers-verification-before-completion
