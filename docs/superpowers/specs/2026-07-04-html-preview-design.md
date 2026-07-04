# HTML 预览功能设计

- 日期：2026-07-04
- 状态：待实现
- 范围：前端 `FileViewer.tsx` + 一次性 Tauri 配置（asset 协议 + CSP）

## 背景与目标

主编辑区（`FileViewer` / `FilePreviewPane`）当前已支持 markdown 的「预览/编辑」切换与图片预览，但 **HTML 文件只能以 CodeMirror 代码形式查看，无渲染预览**。

目标：打开 `.html` / `.htm` 文件时，主编辑区直接显示页面渲染效果；提供「在浏览器打开」按钮用系统默认浏览器打开该文件；提供手动刷新按钮重载预览。

## 需求确认（brainstorm 结论）

| 维度 | 结论 |
|------|------|
| 预览保真度 | **完整渲染**——加载同目录相对 CSS/JS/图片并执行脚本，接近真实浏览器 |
| 默认打开态 | **默认预览**（与 markdown 一致），工具栏可切回代码编辑 |
| 浏览器打开方式 | **file:// 直开**——复用现有 `tauri-plugin-opener`，零后端新增 |
| 预览刷新 | **手动刷新**——打开/切到预览时加载一次，提供刷新按钮；不做文件监听自动刷新 |
| 安全权衡 | **完整渲染优先**——asset scope `$HOME/**`，iframe `sandbox="allow-scripts allow-same-origin"` |
| 样式范围 | **仅新增部分走 className**——存量 inline style 不在本 PR 迁移 |

## 方案选型

采用 **方案 A：Tauri asset 协议 + `convertFileSrc`**。

iframe 的 `src` 用 `convertFileSrc(filePath)` 指向真实磁盘文件，由 WebView 引擎自行解析相对资源、执行脚本。这是唯一能干净实现「完整渲染」且前端复杂度最低的路径，代价是一次性的 asset 协议 / CSP 配置。

已否决方案：
- **方案 B（srcdoc + 相对路径正则重写）**：正则重写脆弱、受 `read_file_content` 2MB 限制、脚本受 CSP `default-src` 约束，与完整渲染目标冲突。
- **方案 C（本地 HTTP 静态服务）**：需管理服务器生命周期，且浏览器打开已选 file://，两套机制不统一，过重。

## 架构与配置改动

### 一次性 Tauri 配置（`src-tauri/tauri.conf.json`）

1. `app.security` 新增 `assetProtocol`：
   ```json
   "assetProtocol": { "enable": true, "scope": ["$HOME/**"] }
   ```
2. `app.security.csp` 的 `frame-src` 追加 asset 协议来源，保留原有 `http://127.0.0.1:*`：
   - macOS（WKWebView）：`asset:` 与 `http://asset.localhost`
   - Windows（WebView2）：`http://asset.localhost`
   - 追加后示例：`frame-src http://127.0.0.1:* asset: http://asset.localhost;`
   - 同步在 `img-src` / `style-src` / `script-src` 视实测需要放行 asset 来源（iframe 内部资源由 WebView 处理，但父页面 CSP 仍约束 frame 来源；以 dev 实测为准）。

3. `src-tauri/Cargo.toml` → tauri 依赖须加 `protocol-asset` feature：`tauri = { version = "2", features = ["protocol-asset"] }`。否则 build script 报 “does not match the allowlist … add the `protocol-asset` feature”。

> capabilities：`opener:default` 已在 `default.json`，浏览器打开无需新增权限。asset 协议由 `tauri.conf.json` 的 `assetProtocol` 启用 + Cargo `protocol-asset` feature，无需额外 capability 条目。

### 安全边界（已知取舍，明确记录）

asset scope 是**静态**配置，无法按当前打开的项目动态收窄。取 `$HOME/**` 保证通用性。

iframe 使用 `sandbox="allow-scripts allow-same-origin"`：
- `allow-scripts` 让页面脚本执行；
- `allow-same-origin` 让相对资源（同目录 CSS/JS/img）能加载。
- 二者同开等于不构成 origin 隔离，因此 iframe 内脚本理论上可通过 asset URL 读取 `$HOME` 下其它文件。

**风险评估**：这是本地开发工具，预览对象通常是用户自己项目的页面；用户已明确选择「完整渲染优先」，接受此边界。此项作为已知安全说明留档，不做进一步收窄。

## 组件与数据流

改动集中在 `src/components/FileViewer.tsx`，**无新增 Tauri 命令、无新增事件、无新增持久化字段**。

### 判定函数

新增：
```ts
function isHtmlFile(fileName: string): boolean {
  const ext = fileName.split(".").pop()?.toLowerCase();
  return ext === "html" || ext === "htm";
}
```

### `FilePreviewPane` 渲染分支

在现有分支（`isPreviewableImage` → `isMarkdown && previewMode` → CodeMirror）中新增 `isHtml && previewMode` 分支：

```tsx
<iframe
  key={reloadNonce}
  src={convertFileSrc(filePath)}
  sandbox="allow-scripts allow-same-origin"
  className="html-preview-frame"
  onError={...}   // 兜底错误态
/>
```

- `convertFileSrc` 来自 `@tauri-apps/api/core`。
- `reloadNonce`（`useState<number>`）绑定到 iframe 的 `key`；点刷新按钮 `nonce++` 强制 iframe 重挂载 → 重新加载文件（手动刷新机制）。
- iframe 加载不经 `read_file_content`，天然绕过 2MB 限制。

### `FileViewer` 顶层

- `previewModes` 默认值：现有 `isMarkdownFile(tab.name)` → 扩展为 `isMarkdownFile(tab.name) || isHtmlFile(tab.name)`（三处默认值同步：初始化 useEffect、`activePreviewMode` 回落、`FilePreviewPane` 的 `previewMode` prop）。
- 工具栏「预览/编辑」切换按钮显示条件：`activeIsMarkdown` → `activeIsMarkdown || activeIsHtml`。
- HTML 预览态（`activeIsHtml && activePreviewMode`）时，工具栏额外显示：
  - **刷新按钮**（`RotateCw`，lucide-react）：`setReloadNonce(n => n + 1)`。nonce 需提升到 `FileViewer` 或通过 props 下传，使工具栏按钮能触发 `FilePreviewPane` 的 iframe 重载（实现时确定 state 归属：倾向放 `FilePreviewPane`，工具栏刷新按钮改为对 active pane 的 ref 调用，或将 nonce 按 path 维护在 `FileViewer`）。
  - **在浏览器打开按钮**（`ExternalLink`，lucide-react）：调 `@tauri-apps/plugin-opener` 的 `openPath(filePath)`，系统默认浏览器 file:// 打开。

### 「在浏览器打开」

前端直接调 `openPath(filePath)`（`opener:default` 已授权），无需后端命令。失败走现有 Toast。

## 错误处理

- iframe 加载失败 / 文件不存在：`onError` 兜底，显示复用 `AlertCircle` 的错误态提示文案。
- CSP 未放行 asset：iframe 被拦截显示空白——属配置错误，dev 环境立即可见；验证清单强制实测真实渲染成功。
- `openPath` 失败：promise catch → Toast 提示。

## 样式

遵守 AGENTS 红线：
- 新增 iframe 容器、刷新/浏览器按钮样式进 `src/styles/`（归 `panels` 模块），**用 className + data-* 表达状态，禁止 inline style**。
- 存量工具栏按钮 inline style **不在本 PR 迁移**（保持 PR 单一职责，避免混入无关样式重构）。
- iframe 样式：`width:100%; height:100%; border:none; background:#fff`（HTML 默认白底，避免暗色主题透出怪异背景）。主题变量走 `var(--name)`，白底为 iframe 内容底色（非 app 背景）故用固定白。

## 测试

Vitest 组件测试（可覆盖）：
- `isHtmlFile` 判定：`.html` / `.htm` 为真，其它为假。
- HTML tab 默认 `previewMode === true`。
- HTML 预览态工具栏渲染出刷新按钮与浏览器打开按钮。
- 点刷新按钮使 iframe `key`（reloadNonce）变化。
- 切到编辑态渲染 CodeMirror（非 iframe）。

手动验证项（WebView/系统集成，单测覆盖不到，`pnpm tauri dev` 实测）：
- 打开含相对 CSS/JS/img 的 `.html`，iframe 内样式生效、脚本执行、图片显示。
- 刷新按钮重载后反映文件最新内容。
- 「在浏览器打开」用系统默认浏览器 file:// 打开该文件。
- 暗色 / 亮色主题下预览区背景正常。

## 影响面与红线核对

- **不触及终端性能红线**（`TerminalView` / `terminalShared` / `useTerminalManager` 均不改）。
- 不新增后端 Tauri 命令、事件、持久化字段。
- 唯一后端侧改动是 `tauri.conf.json` 的 asset 协议 + CSP（配置，非代码）。
- `FileViewer.tsx` 已 1022 行（超 400 行红线）——本次为最小侵入新增，不做大重构；若后续拆分该文件另开 PR。

## 提交流程提醒

nezha 为 issue-first 硬性流程：本功能涉及 UI 新增，**需先开 GitHub issue 提案并待 maintainer 批复后再开 PR**；PR 需附改前/改后截图（暗色+亮色主题、预览态/编辑态多状态）。此约束在进入实现/提 PR 阶段执行。

## 实测调试记录（tauri dev 手测暴露的三个根因）

初版实现按 quickplan 用了 `convertFileSrc` + `openPath` + `assetProtocol.scope=["$HOME/**"]`，手测暴露三处问题，逐一定位根因（均查实 Tauri 源码 / ACL manifest，非猜测）：

1. **浏览器按钮无反应 → 报 `Not allowed to open path`**
   - 根因：`opener:default` 权限集不含 `open_path` 命令；且即便加 `opener:allow-open-path` 也只启用命令、不含路径 scope。
   - 修复：capability 中将该权限写成对象形式并配 scope：`{"identifier":"opener:allow-open-path","allow":[{"path":"**"}]}`。

2. **打开的页面白屏（项目在 `/Volumes/...`）**
   - 根因：asset 协议 scope 设为 `$HOME/**`，而项目不在 home 下 → scope 不匹配 → 403。
   - 修复：`assetProtocol.scope` 放宽为 `["**"]`（本地开发工具场景，同 iframe sandbox 的安全权衡，已接受）。

3. **页面渲染但样式全丢（相对 CSS/JS 404）**
   - 根因：Tauri 原生 `convertFileSrc` 在 macOS 把整条路径 `encodeURIComponent` 成**单个 URL segment**（`/`→`%2F`），iframe base URL 退化为 `asset://localhost/`，相对资源 `assets/app.css` 解析错位 → 404。改用真斜杠后又**全白**：因 asset handler（`tauri/src/protocol/asset.rs`）只 `strip` **一个**前导 `/` 再当文件路径打开，单斜杠使主文档路径变相对、打不开。
   - 修复：自建 `toAssetPreviewUrl()`，输出 `asset://localhost//<真斜杠、逐段编码的绝对路径>`——**双前导斜杠**使 handler 剥一个后，主文档与相对资源解析后都仍是绝对路径。Windows 路径委托回 `convertFileSrc`（其用 http scheme 形式）。
   - 回归覆盖：`toAssetPreviewUrl` 三个单测（保留斜杠、段内编码、Windows 委托）。

配套：`openPath` 失败改为 Toast 可见提示（新增 `file.openInBrowserFailed` 文案），替换原静默 `catch(() => {})`，便于后续排查。
