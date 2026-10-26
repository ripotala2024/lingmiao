# 批次 4 启动提示词（CloudCLI 设置面板 · 远程列表 + Windows 全链路）

> 用法：在新窗口把下面「提示词正文」整段贴进去。它会先让 agent 读齐上游文档，
> 再用 `/aib:superpowers-writing-plans` 产出计划，**不直接动代码**。

---

## 提示词正文

请用 `/aib:superpowers-writing-plans` 为 CloudCLI 设置面板的**批次 4** 写实施计划。先读齐下面的上游文档再动笔，不要直接写代码。

### 要读的

- **Spec A**（权威）：`docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md` —— 本批次范围是 §5.4 远程服务器列表、§3.4 远程机存密码也要免登录、§3.9 Windows 首发、§7.2 Windows 未验证项四条、§5.5 凭据存储、§3.7 访问范围（本机管局域网、远程机管公网）
- **前三批的计划**（看它们怎么分 task、怎么写 Review Focus）：`docs/superpowers/plans/2026-10-2{5,6,7}-cloudcli-settings-batch{1,2,3}.md`（批次 3 是 `2026-10-27-cloudcli-settings-batch3.md`）
- **批次 3 的待填证据文档**：`docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md` —— **这里有批次 3 遗留的交付缺口，见下方「必须先处理的遗留」**
- **仓库约束**：`AGENTS.md` 的 cloudcli 模块那段（**十一条不可回退的约束**，⑧⑨⑩⑪ 是批次 3 加的）、「写 Tauri 命令前」checklist、终端性能红线章节
- **既有实现**：`src-tauri/src/cloudcli/`（`mod.rs` / `auth.rs` / `service.rs` / `env.rs` / `install.rs` / `jwt.rs` / `webview.rs`）、`src/components/app-settings/cloudcli/`（五卡片）、`src/components/cloudcli-entry/`（右栏入口）

### 本批次范围

1. **§5.4 远程服务器列表**：每条记录 = 名字 + 地址（host+port）+ 用户名 + 密码。能做的只有两件——`GET /health` 的连通性与版本探测（免认证，返回 `{status, timestamp, installMode, version}`）、一键打开 + 自动登录（复用批次 3 的 webview 通路）。**安装 / 更新 / 服务启停 / 清空重置对远程条目一律禁用并说明原因，不是隐藏**（隐藏会让用户以为功能缺失，这是前三批立过的规矩）。
2. **§3.9 Windows 全链路实测**：§7.2 列的四条必须全部实测——winget / nvm-windows 的探测与调用、全局 npm 安装时 node-gyp + MSVC 工具链是否就绪（`better-sqlite3` 要本地编译，是安装失败头号来源）、`~/.cloudcli/` 在 Windows 上的实际位置、**WebView2 的 localStorage 注入时机是否与 macOS 一致**（上游文档指出 Windows 的 init script「always added to subframes」，与 macOS 的 `WKUserScript` + `AtDocumentStart` 行为不同——这条直接决定批次 3 的自动登录在 Windows 上是否成立）。

### 必须先处理的遗留（批次 3 欠的，优先级高于新功能）

批次 3 的 **§7.1 终端性能实测没做完**，而 kickoff 把它列为交付门槛。证据文档已备好命令与前置状态，但需要真实桌面交互的格子还空着：

- A/B 四步（CloudCLI 窗口开/关 × 里面有无终端，拖选 + 切输入法）
- 卡顿现场的 `sample <WebContent-pid> 8` 抓栈 + 对照组
- 十条人工验收，其中**第 5 条是安全项**：在 CloudCLI 窗口里点外链导航后，devtools 看 `localStorage.getItem('auth-token')` **必须是 null**。有值就是注入脚本的 origin 守卫失守，立刻停下。

**计划里要明确**：这些由用户亲自跑，agent 只能备命令和记录表。另外「灵妙主窗口与 CloudCLI 窗口是两个 WebContent 进程」这条是**推理未实测**（基于 WebKit 按 origin 分进程）——若实际是同一个进程，两套 xterm 就在抢同一个主线程，而终端红线章节的既有结论（IME 占用 99.7% → <5%）是单套 xterm 下测的，可能不再成立。所以验进程拓扑要排在 sample 之前。

### 批次 3 已经立好、本批次要沿用的地基

- **注入脚本的 origin 守卫**（`injection_script`）：`initialization_script` 每次顶层导航都跑，没守卫就是把 7 天有效的 JWT 送给用户点开的任意站点。守卫比对完整 origin 且在 `setItem` 之前，两个参数都 `serde_json` 转义。**远程条目复用这条通路时，守卫的 origin 必须是那台远程机的 origin，不能沿用本机的。**
- **同源对由一次解析得出**（`resolve_launch` 返回 `(url, origin)`）：`localhost` 与 `127.0.0.1` 的 localStorage 不互通。远程地址由用户手填，更容易出畸形输入——`resolve_launch` 已经挡了非 http(s) 与 opaque origin，远程条目要走同一个函数而不是另拼一遍。
- **窗口 label**：本机是固定的 `cloudcli-local`，已存在则聚焦不重建（`build()` 对重复 label 返回 Err）。**多台远程机意味着多个窗口，label 要按条目区分**，而 `capabilities/default.json` 的 `windows: ["main"]` 这道隔离必须对每个新 label 都成立。
- **`on_window_event` 的 label 守卫**（`lib.rs`）：目前是 `window.label() == "main"`，新增窗口 label 时这个判断仍然正确（非 main 一律走默认关闭），但要复核。
- **JWT 过期判定**（`jwt.rs::token_usable`，skew 120 秒）：`TOKEN_CACHE` 目前**不按 base_url / 用户分区**。远程机进来后这一点要重新审——多台机器的 token 混用一个缓存会出错。这是本批次最可能咬人的既有设计。
- **凭据存储**：`~/.lingmiao/cloudcli.json`（0600，含明文密码），JWT 不落盘。远程条目的密码存同一个文件还是分开，计划里要定并给理由。

### 交付要求

- 分 task，每个 task 的测试先写、能看到红
- Rust 测试命令必须带 `+stable`（默认 nightly 会因 pathfinder_simd 报错）；`cargo test` 编译失败时会复用旧二进制看起来全绿，用 `cargo +stable test <name> -- --list` 确认新测试真在跑
- 基线：前端 `pnpm test` 538、Rust `cargo +stable test` 355（批次 3 合入后的数字）
- 回归：`pnpm build` / `pnpm test` / `pnpm lint` / `cd src-tauri && cargo +stable test`
- 新组件禁止 `style={{}}`；i18n 双语对称；单组件文件 ≤400 行；新 Tauri 命令以完整模块路径注册到 `lib.rs::invoke_handler!`
- 写一节 **Review Focus**，列出本批次最可能咬到用户的输入类，每条挂到拥有那段代码的 task
- 如实标注哪些路径只有单测、哪些完全未实测

### 前置状态（agent 可直接引用，2026-10-27 已核实）

| 项 | 值 |
| --- | --- |
| macOS | 27.0.1 |
| cloudcli | 1.37.5.4（`~/.nvm/versions/node/v22.12.0/bin/cloudcli`） |
| 本机服务 | 在跑，`http://localhost:3001`，绑 `0.0.0.0` |
| 本机 marker 的 url | `localhost`（而代码 `DEFAULT_BASE_URL` 是 `127.0.0.1`） |
| 凭据 | 已配，`~/.lingmiao/cloudcli.json` 0600 |

**Windows 机器是本批次的硬前提**——§7.2 四条都需要真机。计划里要先确认用户有没有 Windows 环境，没有的话这部分只能出「待实测」记录表，而那等于批次 4 也交不齐。
