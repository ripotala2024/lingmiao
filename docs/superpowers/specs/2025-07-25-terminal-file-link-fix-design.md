# 终端文件路径链接修复

> 日期：2025-07-25
> 状态：已批准

## 问题

RunningView（任务运行终端）中的文件路径链接存在三个问题：

1. **宽字符偏移错误**：中文行内文件路径链接的下划线位置完全偏移，因为 `match.index`（字符偏移）被直接当成 cell 坐标，中文占 2 cells 但 `translateToString()` 只返回 1 个字符
2. **裸相对路径不识别**：`src/App.tsx` 这种 Claude Code 最常见输出格式不被识别（正则要求 `./` / `/` / `~` 前缀）
3. **点击无响应**：RunningView 没有传 `onOpenFile` 回调给 TerminalView

## 改动范围

| 文件 | 改动 |
|------|------|
| `src/components/terminalShared.ts` | 修复 range 计算（宽字符 cell 映射）+ 扩展正则 |
| `src/components/RunningView.tsx` | 新增 `onOpenFile` prop 并传给 TerminalView |
| `src/components/ProjectPage.tsx` | 给 RunningView 传入 `handleOpenFileFromTerminal` |

## 设计细节

### 1. 宽字符 → cell 坐标映射

```typescript
// 在 provideLinks 中，用 buffer line 的 cell 数据构建 charIndex → cellX 映射
function charToCellX(bufferLine: IBufferLine, cols: number): number[] {
  const map: number[] = []; // map[charIndex] = cellX (1-based)
  for (let cell = 0; cell < cols; cell++) {
    const cellData = bufferLine.getCell(cell);
    if (!cellData) break;
    const width = cellData.getWidth();
    if (width === 0) continue; // 宽字符占位 cell，跳过
    map.push(cell + 1);
  }
  return map;
}
```

使用 `map[matchIndex]` 和 `map[matchEnd]` 替代直接用 string offset 当坐标。

### 2. 正则扩展

```typescript
const FILE_PATH_RE =
  /(?:^|[\s"'(`])([.~/]?[\w][\w\-.]*(?:\/[\w\-.]+)+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|go|py|rb|java|kt|swift|c|cpp|h|hpp|cs|md|mdx|json|toml|yaml|yml|env|sh|bash|zsh|fish|css|scss|sass|less|html|htm|vue|svelte|sql|graphql|proto)(?::(\d+)(?::(\d+))?)?)/gm;
```

变化：
- 允许路径不以 `./` 开头（如 `src/App.tsx`），只要含 `/` + 已知扩展名
- 支持 `:line:col` 格式（如 `src/App.tsx:42:15`）

约束：裸路径必须包含至少一个 `/`，防止孤立单词误匹配。

### 3. onOpenFile 穿透

RunningView 增加可选 prop `onOpenFile?: (path: string, line?: number) => void`，内部传给 TerminalView。ProjectPage 将已有的 `handleOpenFileFromTerminal` 传入。

## 验证方式

- 输入含中文 + 文件路径的终端行，确认下划线精确覆盖路径文本
- 验证 `src/foo.ts`、`./src/bar.tsx:10`、`/abs/path.rs:5:3` 均可识别
- 点击链接确认右侧文件面板打开对应文件
