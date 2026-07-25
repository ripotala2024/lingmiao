# Quickplan: 终端文件路径链接修复

## 做什么

1. `src/components/terminalShared.ts` — 修复 `provideLinks` 的 range 计算 + 扩展正则
2. `src/components/RunningView.tsx` — 新增 `onOpenFile` prop 传递给 TerminalView
3. `src/components/ProjectPage.tsx` — 给 RunningView 传 `handleOpenFileFromTerminal`

## 改动细节

### terminalShared.ts

- 新增辅助函数 `buildCharToCellMap(line, cols)` 遍历 buffer cells，建立 string charIndex → cell x 的映射
- 替换 `startX = match.index + prefixLen` → 用 cellMap 查找
- 扩展正则：允许 `word/` 开头的路径（`src/foo.ts`），增加 `:line:col` 支持

### RunningView.tsx

- props 类型增加 `onOpenFile?: (path: string, line?: number) => void`
- 解构 + 传给内部 `<TerminalView onOpenFile={onOpenFile} />`

### ProjectPage.tsx

- `<RunningView ... onOpenFile={handleOpenFileFromTerminal} />`

## 验证方式

- `pnpm build` 通过
- 手动确认：中文行内路径下划线位置正确；裸相对路径可识别；点击打开文件面板
