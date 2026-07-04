# HTML 预览 · Quickplan

Spec: `docs/superpowers/specs/2026-07-04-html-preview-design.md`

## 做什么
主编辑区打开 .html/.htm 默认渲染预览（iframe + asset 协议），工具栏加刷新 + 在浏览器打开按钮；复用 markdown 的 previewModes 机制。

## 改哪些文件
1. `src-tauri/tauri.conf.json` — 启用 assetProtocol（scope `$HOME/**`）；CSP frame-src 追加 `asset: http://asset.localhost`。
2. `src/components/FileViewer.tsx`：
   - 新增 `isHtmlFile()`。
   - `FilePreviewPane` 加 `isHtml && previewMode` → `<iframe key={reloadNonce} src={convertFileSrc(filePath)} sandbox="allow-scripts allow-same-origin">` + onError 兜底。
   - previewModes 三处默认值（L644 init、L668 fallback、L943 prop）扩展为 `isMarkdownFile || isHtmlFile`。
   - 工具栏「预览/编辑」显示条件 `activeIsMarkdown || activeIsHtml`；HTML 预览态额外渲染刷新(RotateCw)+浏览器(ExternalLink)按钮。
   - reloadNonce 按 path 存于 FileViewer（仿 previewModes），下传 prop；刷新按钮 nonce++。
   - 浏览器打开：`openPath(filePath)`（@tauri-apps/plugin-opener），catch→Toast。
3. `src/App.css` — 新增 `.html-preview-frame`（100%/100%/border none/bg #fff）+ 新按钮类。
4. 新增 Vitest 测试。

## 验证
- `pnpm build`（tsc + vite）+ `pnpm lint` + `pnpm test`。
- 手动 `pnpm tauri dev`：相对资源+JS 渲染、刷新、浏览器打开、暗/亮主题背景。
