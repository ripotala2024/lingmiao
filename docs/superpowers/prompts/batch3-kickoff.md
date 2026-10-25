# CloudCLI 设置面板 · 批次 3（右栏入口 + webview 免登录）启动提示词

## 流程

**先写实施计划，等我确认，然后才按计划 TDD 落地。** 不要跳过确认直接写代码。

1. 计划写到 `docs/superpowers/plans/2026-10-27-cloudcli-settings-batch3.md`，照批次 1/2 的格式与颗粒度：Goal / Architecture / Global Constraints / Review Focus / File Structure / 逐 task 的 Interfaces + TDD 步骤。参照 `docs/superpowers/plans/2026-10-26-cloudcli-settings-batch2.md`（858 行，6 task，41 步）。
2. 写计划阶段**不用开 worktree**，直接在主干上写。实施阶段再开（分支 `feat/cloudcli-settings-batch3`，worktree 里要先 `pnpm install`，新 worktree 没有 node_modules，批次 1 踩过）。
3. 计划里**凡是我没指定的设计判断，你自己定并写明理由与代价**；只有产品方向性的取舍才问我。

Spec 是 `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（下称 Spec A）。批次 1 已合入 `f85432f`（#15），批次 2 已合入 `e61a657`（#16）。

## 批次 3 范围

Spec A 的 **§5.2 右侧工具条入口** + **§5.3 webview 窗口与 token 注入** + **§7.1 终端性能红线实测**。

**不做**（批次 4，别顺手做）：§5.4 远程服务器列表、§3.9 Windows 全链路实测。

> 注意一个顺序上的张力：§5.2 说入口是「一个按钮配下拉（本机 + 远程机列表）」，而远程列表在批次 4。所以本批次的下拉只有本机一条 —— Spec A 原文已经给了出路（「只有一台（本机）时可直接点击，不弹下拉」）。计划里要说明「结构按可扩展成列表来搭，但本批次只有一条、按 Spec 走直接点击」，而不是现在就为空列表造 UI。

## 我已核实的事实（直接用，不要重新论证）

这些都是在 `e61a657` 上读代码确认过的。

### 外部浏览器那条路已经存在、并且在用

Spec A §7.1 要求「外部浏览器 `openUrl` 必须保留为可切换退路，两条打开路径都要实现，不是二选一」。**退路那一半已经有了**：

- `src-tauri/src/shell.rs::open_url` —— 已注册的 Tauri 命令，只允许 http/https scheme，其他一律拒（防任意协议调用）
- `src/components/running-view/HandedOffPane.tsx:36,77` —— 已在用 `openUrl(webUrl)` 打开转交出去的会话
- `src/components/running-view/handoffActions.ts:108` —— `buildCloudCliSessionUrl(baseUrl, sessionId)` 拼 `{base}/session/{id}`，两者任一为空返回 `null`，调用方据此禁用按钮并给 title

所以本批次要做的是**新增 webview 那一半**，并让两者可切换。不要重写 `open_url`，也不要把 `HandedOffPane` 的现有行为改掉 —— 它是「会话级」入口，而本批次做的是「服务级」入口（打开 CloudCLI 首页），两者并存。

### Tauri 侧确实没有 webview 能力，要新增

- `src-tauri/Cargo.toml:25-27,54`：只有 `tauri`（features `protocol-asset` / `tray-icon`）+ `tauri-plugin-opener` + `tauri-plugin-dialog` + `tauri-plugin-single-instance`
- `src-tauri/capabilities/default.json`：permissions 只有 `core:default`、`core:window:allow-set-theme`、`core:window:allow-hide`、`opener:*`、`dialog:default` —— **没有任何 webview / 多窗口权限**
- 代码里没有任何 `WebviewWindowBuilder` 的使用先例，这是仓库第一次开独立窗口

所以权限与窗口创建都要从零加。**不要改 `tauri.conf.json` 的 CSP**（Spec A §5.3 明确要求）—— 独立 webview 窗口加载远端 URL 不受主窗口 CSP 约束，`frame-src` 只管 iframe，而 iframe 路线已被否决。少放宽一处安全面。

### JWT 现状

- `src-tauri/src/cloudcli/mod.rs:41` —— `static TOKEN_CACHE: Mutex<Option<String>>`，**进程内缓存、不落盘**（token 7 天过期且不可吊销，写文件只是多一处泄露面）
- 清缓存的点有四处（`mod.rs:303,340,604,697`），分别在改配置 / 改凭据 / 重置等路径上
- 凭据存 `~/.lingmiao/cloudcli.json`（0600，含明文密码）
- `login_authorizes_persist`（`mod.rs:454`）—— 凭据必须 login 校验成功才写盘，服务不可达同样不授权

Spec A §5.3 要求「检查 JWT 的 `exp` 是否过期（可本地解析，无需请求）→ 过期或缺失则用保存的凭据换新」。**目前没有解析 `exp` 的代码**，要新增。JWT 的 payload 是 base64url，仓库有没有 base64 依赖请自己确认（`Cargo.toml` 里查），没有的话手写解码还是加依赖由你定 —— 加依赖要用固定版本并说明理由。

### 右栏工具条的现状

`src/components/RightToolbar.tsx`（113 行）是「同时只有一个面板激活」的开关组：文件树 / Git 变更 / Git 历史 / 技能商店。CloudCLI 入口的语义不同 —— 点击是开独立窗口，不切换右栏内容。Spec A §5.2 要求**单独成组、视觉上与开关组有分隔**，避免用户预期点了会换右栏。

### 批次 2 留下的可复用件

- `cloudcli_env_and_plan` —— 一次探齐环境状态与安装计划（**不要**再分两个命令，批次 3 的 review 修掉的就是探测翻倍）
- `cloudcli_service_status` —— 返回 `url` / `host` / `port` / `lanUrls` / `ownedByUs` / `running`，webview 要打开的地址从这里来
- `cloudcli/types.ts` 的纯判定集中地（`nodeCardState` / `installCardState` / `cloudcliUpdateAvailable` / `canStopService` / `accountActionAvailability`）—— 新的纯判定继续加这里
- `src/components/app-settings/cloudcli/` 下的卡片形状（`s.hooksPanelCard` + `s.hooksPanelRow` + `s.hooksPanelActions`）

## 硬约束（前两批踩过或立过的）

- **新命令必须以完整路径注册**到 `lib.rs::invoke_handler!`（如 `cloudcli::webview::*`）—— `#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走，批次 1 在这里卡过
- **错误串返回纯 i18n key，不拼状态码** —— `t()` 查不到 key 时原样返回 key，拼了码用户会看到 `cloudcli.xxx.failed:500`
- 进程启动 / 文件 I/O / 网络一律 `spawn_blocking` + `kill_on_drop(true)` + `timeout`
- 优雅终止发 SIGTERM，别用 `Child::kill()`（那是 SIGKILL）
- 探测一律各自降级（`Promise.allSettled`）；服务不可达返回降级状态而非 `Err`
- `parking_lot::Mutex` 不裸 `.unwrap()`；禁止 `style={{}}` 行内样式（`style={s.xxx}` 引用 `src/styles/` 模块对象是既有做法，允许）；单组件文件 ≤400 行；i18n 双语对称（`src/test/i18n-keys.test.ts` 会断言）
- **只新增，不碰**会话切换链路（`handed_off`、`hand_off_task`、`release_plan`、`useHandoffReconciliation`）
- **token 绝不落盘、绝不进日志。** 注入 localStorage 的那段代码尤其注意：不要把 token 拼进任何可能被打印的字符串，也不要在 dev log 里回显

### 终端性能红线（本批次的最大风险点）

`AGENTS.md` 的「终端性能红线」章节禁止动 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`。本批次**不应该需要**改这三个文件 —— 如果你的方案要改，先停下来说明为什么。

但 Spec A §7.1 指出一个真实风险：**webview 窗口里跑的 CloudCLI web 端自己也用 xterm.js**（`@xterm/xterm` + webgl addon），所以可能出现「同一个 WKWebView 进程里有两套终端」。Spec 明确要求**不能靠推理断言「独立窗口所以无影响」**，必须按红线章节的验证流程走：

1. 30 秒 A/B 砍假设空间
2. `sample <WebContent-pid> 8 -file /tmp/x.sample` —— 卡顿时**现场抓栈**，不要事后追忆
3. 才轮到读源码推理
4. 任何「理论上无影响」的结论必须有 sample 数据对照才算证实

这一项是本批次的交付门槛，不是可选项。计划里要有一个专门的 task，写清怎么抓、抓什么、对照什么。若实测确有干扰，退路是改回外部浏览器 `openUrl` 并放弃自动登录（代价：首次手动登录，但 JWT 7 天有效，实际是 7 天一次）—— 所以两条路径都要实现且可切换，不要写成单一路径。

## 测试与验证

```bash
pnpm build          # tsc 类型检查 + Vite 打包
pnpm test           # 当前 main 上 1147/1147 通过
pnpm lint
cd src-tauri && cargo +stable test   # 339/339；必须加 +stable，默认 nightly 会因 pathfinder_simd 报错
```

**`cargo test` 在编译失败时会复用旧的测试二进制、看起来「全绿」** —— 批次 1 被这个骗过一次。确认新测试真的跑了：`cargo +stable test <name> -- --list`。

### GUI 验收（我上次的判断是错的，这次按真实情况来）

**`pnpm tauri dev` 可以在后台任务里正常启起来** —— 窗口会注册到 WindowServer（批次 2 实测过，`CGWindowListCopyWindowInfo` 能看到）。我之前说「后台任务拿不到 WindowServer 连接」是错的。

但 **`screencapture` 会因 macOS 录屏权限拿不到像素**（任何模式都返回 `could not create image from display`），那个权限授予对象是跑 agent 的终端程序，agent 自己改不了。要截图用 `agent-browser`（自带浏览器，不受该权限限制）对着 `localhost:1420`，或建一个临时预览页挂真实组件、只替换 props，截完删掉 —— 批次 2 就是这么做的，并且**靠截图逮到一个测试没逮到的 bug**（文案承诺了一个被我连带删掉的文档链接）。所以截图不是走流程，真能发现问题。

**本批次有一项必须我亲自跑**：webview 窗口的 localStorage 注入时机、以及「同屏两套 xterm」的实际手感与 sample 抓栈。那需要真实交互（打开窗口、在 web 端跑任务、同时在灵妙里跑任务、制造卡顿）。计划里把这部分列成「需要用户执行」的清单，写清每一步要观察什么、我该把什么回报给你。

## 本机环境（已核实，可直接用）

- node v22.12.0（nvm，`~/.nvm/versions/node/`）· cloudcli 1.37.5.4 装在该 node 下 · npm latest 1.37.5
- `cloudcli --version` 往 stderr 喷 `No .env file found ... ENOENT`，解析版本只取 stdout
- brew 在 `/opt/homebrew/bin/brew`，无 winget
- CloudCLI 服务默认 3001，marker 在 `~/.cloudcli/local-server.json`（字段 `pid` / `host` / `port` / `url` / `installMode` / `appRoot` / `updatedAt`）
- `~/.cloudcli/auth.db` 含本机实测 24256 条会话索引 —— 任何涉及它的操作先备份（本批次不该碰）
- CloudCLI 单用户硬锁，已注册；凭据已存在 `~/.lingmiao/cloudcli.json`
- 响应两种形状不能混：`/api/providers/*` 包 `{success,data}` 信封，`/api/auth/*` 与 `/api/settings/*` 直出。登录字段名必须是 `username`（填 email 值也认，字段名用 `email` 会失败）
- CloudCLI 服务端**未设置** `X-Frame-Options`，源码无 helmet（Spec A §5.3 实测记录）—— 这只是说明「它不会自己拒绝被嵌」，不是让你改回 iframe 路线

## 最后一步

实施完成后派一个**全新上下文**的 reviewer 审整个分支，重点给它 Spec A §5.2 / §5.3 / §7.1、你计划里的 Review Focus、以及 `AGENTS.md` 的「写 Tauri 命令前」checklist 和终端性能红线章节。

**报出的问题逐条核实** —— 不照单全收也不照单驳回，核实方式是跑命令或读代码，不是再问一个 agent。批次 2 的 reviewer 报了 1 Critical + 3 Important，核实后全部成立（其中 Critical 那条是 `brew install node@22` 的 keg-only 问题，会把一类 mac 用户锁死，而我和计划都没看出来），另有 1 条我按「用户会得到什么」把 Minor 重新分级成 Important。所以这一步不是形式。
