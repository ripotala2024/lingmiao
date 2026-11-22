# CloudCLI 一条龙设置与远程访问入口 — 设计文档

> **局部取代说明（2026-11-22，同日澄清）**：新的 APP 职责边界见 [ADR-0001](../../decisions/0001-thin-client-and-cloudcli.md)。APP 保留 Claude Code／Codex 宿主 CLI 的最小检测、安装、更新与验证；本文的一条龙 CloudCLI 安装、其余依赖和初始化由运行中的宿主 Agent 通过 Harness Doctor 处理，不在 APP 内另建 AI 安装器。参数仅保存、不写宿主配置，认证、凭据隔离、WebView 与远程访问的历史实现依据继续保留。正文中的状态与现状描述是当时快照，不表示新架构已实施。

- 日期：2026-10-24
- 状态：待实现
- 关联记忆：`cloudcli-ws-protocol-verified`、`cloudcli-nezha-integration-plan`

## 1. 意图与动机

### 要解决的真实场景

用户在电脑（或自己准备的远程服务器）上跑 claude/codex 任务，出门在外时希望用手机看到任务进行情况。

CloudCLI（`@cloudcli-ai/cloudcli`，原 claudecodeui，仓库在 `../claudecodeui`）正好提供这个能力：它自带移动端适配的 web 界面和 PWA manifest，手机浏览器开箱可用。

**关键事实（2026-10-24 实测）**：CloudCLI 不只能看自己启动的会话，它能完整读取 `~/.claude/projects/` 下**任何来源**的 Claude 会话历史。实测拿一个由 Claude Code CLI 启动、与 CloudCLI 毫无关系的会话 id 去请求 `GET /api/providers/sessions/:id/messages`，成功返回，帧结构与它自建会话完全一致，并附带 `tokenUsage` 与分页 `total/hasMore`。

这个事实决定了本设计的全部形状：**nezha 的任务执行链路一行都不用改**。nezha 照旧本地 spawn claude/codex，CloudCLI 作为旁路的 web 视图自动就能看到这些任务。

### 真正的卡点

卡点不在能力，而在安装与配置的繁琐：

1. 需要 Node 22+（`.nvmrc` 写的 `v22`）
2. 全局 npm 安装要编译原生模块（`better-sqlite3` 本地编译，`node-pty` 走预编译）。实测在 mac + 国内镜像下耗时超过 10 分钟
3. 起服务、浏览器注册单用户账号、记住密码
4. 想在 nezha 里一键打开还要处理登录态

每一步都能卡住人。本设计把这一串收进 nezha 设置页。

## 2. 目标 / 非目标 / 反目标

### 目标

- nezha 设置对话框新增 CloudCLI 面板，完成本机环境的检测、安装、更新、服务启停、账号注册、凭据保存、清空重置
- 区分 macOS 与 Windows 的安装路径
- 自动安装失败时有可用的降级路径，不把用户留在死胡同
- 右侧工具条提供入口，一键打开 CloudCLI web 页并自动登录
- 支持远程服务器条目（用户自备环境），同样支持一键打开并自动登录
- 面板可反复打开查看当前状态，不是一次性向导

### 非目标

- **不新增 cloudcli 任务类型**。CloudCLI web 页已能看到 nezha 启动的所有 claude 会话，新增任务类型没有收益
- 不做 iframe 内嵌右栏面板（改为独立 webview 窗口，见 §5.2）
- 不把远端任务状态同步进 nezha 任务列表
- 不碰 `AgentType`、`Task` 结构体、`pty.rs`、`session.rs`、`event_watcher.rs`、worktree、会话读取链路
- 不在远程机上安装环境（技术上做不到，见 §4 约束）
- 容器编排控制面服务是独立项目（Spec B），本文档只预留接入点

### 反目标（即使技术上跑通了也算失败）

- 让用户以为 CloudCLI 里的任务是「另一种 nezha 任务」，产生两套任务心智模型
- 破坏终端性能红线（`AGENTS.md` 同名章节）。webview 窗口里跑着 CloudCLI 的 xterm.js，这是实测项不是推理项，见 §7
- 静默把用户的会话历史暴露到局域网。CloudCLI 默认绑 `0.0.0.0` 且能读整机 Claude 会话历史，绑定地址必须是显眼的安全提示而非普通配置项
- 安装失败后只丢一句「安装失败」

## 3. 用户决定的设计

以下各项由用户在 brainstorming 中明确拍定，实现时不要擅自改动。

### 3.1 不新增任务类型

用户原话：「我感觉现在 cloudcli 的 web 页面对我来说完全足够了，而且运行中的 claude 任务，它也可以看到并刷新」。

### 3.2 本机与远程是两个独立场景，数据不互通

- **本机**：方便用 web 或手机查看本机任务
- **远程机**：为了关掉电脑后任务还能跑

两边数据**有意**不互通，项目之间通过 git 互相提交和更新。这是设定，不是待解决的缺陷。不要设计任何跨端数据同步。

### 3.3 一键打开 + 自动登录，走内嵌 webview

用户要求右侧工具条有入口，点击后打开对应 CloudCLI web 页并自动登录。

技术约束（实测）：CloudCLI 前端把 token 存在 `localStorage['auth-token']`（`src/shared/authToken.ts:103`），且**前端不读 URL 里的 token 参数**（只有 clone-progress 那个 SSE 端点用 query token，登录态不走这条）。

因此：
- 外部浏览器（`openUrl`）无法注入 localStorage → 做不到自动登录
- iframe 受同源策略限制 → 同样碰不到
- **唯一可行路径**：nezha 开自己的 webview 窗口，先注入 `localStorage.setItem('auth-token', <jwt>)` 再导航

用户在了解代价（需新增 webview 能力 + 必须实测终端性能影响）后选择了这条路。

### 3.4 远程机存密码，也要一键免登录

用户选择让 nezha 保存远程账号密码以换取一键免登录。实现时必须同时满足 §5.5 的凭据存储要求。

### 3.5 安装失败的降级：把提示词交给 claude

用户原话：「你如果自动安装失败，我建议可以弹一个提示词给用户自己调用 cc 来完成安装」。

三层降级：

1. **自动安装**：探测到包管理器就直接执行
2. **交给 claude**：失败时生成一段**自带诊断上下文**的提示词（当前操作系统与版本、已探测到的 node/cloudcli 版本、卡在哪一步、完整报错输出、已尝试过的命令），一键塞给 claude 处理。这一层的价值在于 claude 能看到真实报错，比用户自己试强
3. **手动兜底**：把命令和官方文档链接摆出来供复制

nezha 已有内嵌 shell 发送命令的先例（happy 登录走 `ProjectPage.tsx:389-393`，向内嵌 shell 发 `happy auth login\n`），第 2 层可沿用同一条路。

### 3.6 面板是状态面板，不是一次性向导

用户明确「可以反复看，甚至可以清空数据重新设置」。每次打开都重新探测并显示当前状态。

### 3.7 访问范围：本机管局域网，远程机管公网

**本机**：绑 `0.0.0.0`，支持同一 Wi-Fi 下手机访问。**不做**隧道/反代/公网暴露。

**远程机**：承担「出门在外」场景。它本就常驻、本就该配 TLS 反代，这部分由用户自行准备（§4 硬约束）。

理由：CloudCLI 是纯 `http.createServer` 无 TLS（`server/index.ts:85`），而它能读整机所有 Claude 会话历史。把本机服务暴露到公网等于把「全部项目的对话记录 + 一个能跑任意命令的 agent」交给一个 7 天不可吊销、可走 query string 的 JWT 保护。隧道方案选型（tailscale / cloudflared / ssh -R）+ 域名 + 证书是独立 spec 的体量，CloudCLI 仓库里也没有任何隧道代码。

§2 反目标里「默认推荐 127.0.0.1」据此修正为：**绑定地址仍是显眼的安全提示项，但本机默认 `0.0.0.0` 以支持局域网手机访问**。提示内容改为说明「局域网内任何设备都能读到你全部项目的会话历史」，而不是劝用户绑回环。

### 3.8 服务跟随 nezha 生命周期

nezha 退出则 CloudCLI 服务停止。**不做** detach 常驻，**不做**开机自启。

这与 §3.7 自洽：本机只服务「我在电脑前、顺手用手机看一眼」的场景。要关电脑还能跑，用远程机。

实现注意：若检测到服务是**外部启动的**（用户自己用终端或官方桌面版起的，`local-server.json` 里的 pid 不是 nezha 的子进程），面板应只读展示状态且不提供停止按钮——那不是 nezha 的进程，停它属于越界。

### 3.9 Windows 首发

Windows 与 macOS 同时交付。§7.2 列出的未验证项必须在实现期间全部实测，不能留到下一轮。

最大变量是 `better-sqlite3` 全局安装：Windows 上绕不开 node-gyp + MSVC 工具链本地编译（CloudCLI 自己的预编译 bundle 是按 Electron ABI 用 `electron-rebuild` 产出的，纯 node 跑不了）。工具链缺失是安装失败的主要来源，必须走 §3.5 的三层降级。

### 3.10 验收必须交齐证据

首次合入即需交齐 §8 的全部验证证据，包括真机全链路与 §7.1 的 sample 前后对照。不接受「先以 flag=false 落代码、验收拆到后续」。

实现注意：§7.1 要求保留外部浏览器 `openUrl` 作为可切换退路，意味着**两条打开路径都要实现**，不是二选一。

## 4. 约束

### 硬约束

- **远程机环境装不了**。nezha 只能在本机执行安装命令。远程服务器的 node、cloudcli、claude 登录态、项目 git clone 全部由用户自行准备。远程条目最多只能做连通性与版本探测（`GET /health` 免认证，实测可用）
- **CloudCLI 是单用户系统**。`auth.service.ts:73` 在已有用户时直接抛 `'User already exists. This is a single-user system.'`。一个实例一个账号，注册一次就锁死；要重来只能删 `~/.cloudcli/auth.db`
- **API key 不能用于本设计所需的端点**。实测 `ck_` 前缀的 key 对 `/api/providers/*` 与 WS 一律返回 401 `AUTH_TOKEN_INVALID`，它只对 `POST /api/agent` 有效。因此远程条目要显示状态或自动登录，必须持有用用户名密码换来的 JWT
- **JWT 7 天过期且不可吊销**，`logout` 只返回 `{success:true}`（`auth.service.ts:150`）。注入 webview 前要检查有效期，过期则用保存的凭据静默重新登录
- **登录接口的字段名是 `username`**（实测：填 email 值也认，但字段名必须是 `username`，用 `email` 作字段名会失败）

### 既有规范约束（来自 `AGENTS.md`）

- 禁止 `style={{}}` 行内样式，样式进 `src/styles/` 模块并通过 `index.ts` 聚合
- UI 原语用 Radix / `lucide-react`，不用原生 `<select>` / `<dialog>`
- 单个组件文件不超过 400 行，新增功能往 `src/components/app-settings/` 子目录下沉
- 新 Tauri 命令必须在 `lib.rs::invoke_handler!` 注册，用 `invoke<ReturnType>()` 类型化
- 涉及进程启动、文件 I/O、网络请求的 Tauri 命令必须包 `tokio::task::spawn_blocking`，带 `kill_on_drop(true)` 与 `timeout`
- Mutex 用 `parking_lot::Mutex`，不裸 `.unwrap()`
- 主题变量用 `var(--name)`，不 hardcode 颜色

## 5. 设计

### 5.1 设置面板：四卡片状态面板

位置：`AppSettingsDialog` 的 agents 分区新增一项。照 `HappyPanel.tsx`（339 行，四卡片结构）的形状实现——那是项目里现成的「URL 配置 + 认证态 + 服务状态 + 环境变量」模式，与本需求高度同构。

打开时一次 `Promise.allSettled` 并行探测所有状态（`HappyPanel.tsx:34-40` 是现成写法）。

**卡片一 · Node 环境**
- 显示当前 node 版本、是否满足 22+
- **完全没有 node** → 安装按钮。mac 优先 nvm，没有则 Homebrew；Windows 优先 winget，没有则 nvm-windows；都探测不到则进第二层降级（§3.5）
- **有 node 但版本不够** → 只提示 + 给出命令供复制，**不自动切换版本**

> 「不碰已有 node」是实现者的判断，原因具体：用户机器上 nezha 依赖的全局包（`@openai/codex`、bun、claude-mem worker 等）都挂在当前 node 版本下，nvm 切版本会让这些全局包集体消失、相关功能直接失效。这是难以撤销的连带伤害，不该由一个「装 CloudCLI」的动作触发。
>
> 包管理器优先级同为实现者判断。用户只说明「win/mac 都有」。实现时若发现更合适的顺序可调整，但要在 PR 描述里说明。

**卡片二 · CloudCLI**
- 显示已安装版本、npm latest 版本、是否需要更新
- 安装/更新按钮
- 安装耗时长（实测 >10 分钟，原生模块编译），必须有进度反馈且不能阻塞 UI。建议走后台任务 + 可查看实时日志
- 国内环境优先 `registry.npmmirror.com`（`AGENTS.md` 的镜像源规范）

**卡片三 · 服务状态**
- 读 `~/.cloudcli/local-server.json` 做服务发现。实测字段：`pid` / `host` / `port` / `url` / `installMode` / `appRoot` / `updatedAt`
- 显示运行状态、端口、**绑定地址**、局域网访问地址（方便手机输入，可考虑二维码）
- 启停按钮。服务跟随 nezha 生命周期（§3.8）
- 若服务是外部启动的（pid 不是 nezha 子进程）→ 只读展示，不给停止按钮（§3.8）
- **绑定地址是安全提示项，不是普通配置项**。本机默认 `0.0.0.0` 以支持局域网手机访问（§3.7），但必须明确警示：**局域网内任何设备都能读到你全部项目的会话历史**（CloudCLI 能读整机 Claude 会话，实测）。提示的目的是让用户知情，不是劝其绑回环
- **必须注入 `CLAUDE_CLI_PATH`**：claude 走原生安装在 `~/.local/bin/claude`（见 `lingmiao_init.rs:178-190`），PATH 不一定命中。CloudCLI 缺省用 PATH 里的 `claude`，不注入会出现「服务起来了但 web 里点不动 claude」这个难诊断的失败态。启停命令应复用 nezha 已有的 agent 路径解析（`app_settings.claude_path` / `resolve_agent_launch_spec_from_path`）
- 同理 `SERVER_PORT` / `DATABASE_PATH` 这类只能 spawn 时注入的环境变量要在启动命令里给全。CloudCLI 的 `.env` 落在 npm 全局包目录里，更新即丢，不要往那儿写

**卡片四 · 账号与凭据**
- 显示是否已注册（`GET /api/auth/status` 返回 `needsSetup`，免认证）
- 一键注册：nezha 生成强密码 → `POST /api/auth/register` → 保存凭据 → 可查看/复制
- **必须提供「手填已有账号密码」入口**。CloudCLI 是单用户硬锁，已经用官方桌面版或终端注册过的用户会卡在中间态：`needsSetup` 是 false，但 nezha 不知道密码，而仅有的出路是清空重置（毁掉已有账号与会话索引）。手填入口让这类用户直接接入，填完校验一次 login 成功再保存
- 签发 api key（`POST /api/settings/api-keys`）并保存。注意这个 key 的能力边界有限（§4），主要供用户自己对接 CI 之类的场景
- 清空重置：停服务 → 删 `~/.cloudcli/auth.db` → 清本地凭据。这是破坏性操作，必须二次确认，并说清「会丢失 CloudCLI 的账号与会话索引，但 `~/.claude/projects/` 下的 transcript 本体不受影响」

### 5.2 右侧工具条入口

现有 `RightToolbar` 是「同时只有一个面板激活」的开关组（文件树 / Git 变更 / Git 历史 / 技能商店）。CloudCLI 入口与它们语义不同——点击是开独立窗口，不是切换右栏内容。

设计决定（实现者判断）：
- 在工具条上**单独成组**，视觉上与面板开关组有分隔，避免用户预期点了会换右栏内容
- **一个按钮配下拉**（本机 + 远程机列表），不是每台机器一个按钮。按钮数会随机器数膨胀，工具条撑不住
- 只有一台（本机）时可直接点击，不弹下拉

### 5.3 webview 窗口与 token 注入

点击后：

1. 检查该目标的 JWT 是否存在且未过期（JWT 的 `exp` 可本地解析，无需请求）
2. 过期或缺失 → 用保存的凭据调 `POST /api/auth/login` 换新 JWT
3. 新开 webview 窗口，**在导航前**注入 `localStorage.setItem('auth-token', <jwt>)`
4. 导航到目标 URL

窗口是独立的，可拖到其他屏幕、与 nezha 并排。关闭不影响 CloudCLI 服务本身。

Tauri 侧现状：`Cargo.toml` 只有 `tauri-plugin-opener` / `dialog` / `single-instance`，**没有 webview 相关能力**，capabilities 里也没有对应权限。需要新增。

**不要改 `tauri.conf.json` 的 CSP。** 独立 webview 窗口加载远端 URL 不受主窗口 CSP 约束，`frame-src` 只管 iframe，而本设计已否决 iframe。少放宽一处安全面。

（仅当 §7.1 实测后退回 iframe 路线时，才需要放宽 `frame-src` —— 当前为 `frame-src http://127.0.0.1:* asset: http://asset.localhost;`，远程地址无法预先枚举。附带实测前提：CloudCLI 服务端**未设置** `X-Frame-Options`，源码无 helmet，响应头干净，不会自己拒绝被嵌。）

### 5.4 远程服务器列表

每条记录：名字、地址（host + port）、用户名、密码。

能做的：
- 连通性与版本探测（`GET /health` 免认证，返回 `{status, timestamp, installMode, version}`）
- 一键打开 + 自动登录（同 §5.3）

不能做的：远程环境安装、更新、服务启停、清空重置。面板上这些动作对远程条目应当禁用并说明原因，而不是隐藏（隐藏会让用户以为功能缺失）。

未来 Spec B（容器编排控制面）落地后，这一栏是它的接入点。

### 5.5 凭据存储

存 `~/.lingmiao/cloudcli.json`，权限 **0600**。

> 路径由用户指定。项目整体已改名「灵妙」，运行时数据目录是 `~/.lingmiao/`（`~/.nezha/` 是 legacy，`config.rs:97` 已有迁移处理）。新增文件直接落在 `~/.lingmiao/`，不要再写 `.nezha`。命名残留的全面清理见 `2026-10-24-nezha-rename-cleanup-design.md`。

不放进 `~/.lingmiao/settings.json`（`app_settings.rs` 管理的那个）——它是明文且被多处读取，而这里有密码。

> 凭据与配置分离是实现者的判断。参考点：happy 的 token 由 happy CLI 自己管在 `~/.happy/access.key`，`app_settings.rs:158-160` 只存 URL 不存凭据。本设计需要存密码，所以必须分开。

JWT 是临时换的，不落盘。

### 5.6 Rust 侧命令

新建 `src-tauri/src/cloudcli.rs`，照 `happy.rs` 的骨架（reqwest + Bearer + `spawn_blocking` + 三级 URL 回退配置），但**不要** happy 的 AES-GCM 解密部分（那是 happy 特有的 E2E 加密）。

大致需要：
- 环境探测：node 版本、cloudcli 版本、npm latest 版本、包管理器可用性
- 安装/更新执行（后台任务 + 日志流）
- 服务发现（读 `local-server.json`）、启停
- 认证：`auth_status` / `register` / `login` / 签发 api key
- 凭据读写（0600）
- 远程条目的 health 探测
- 清空重置

全部注册到 `lib.rs::invoke_handler!`。

### 5.7 前端文件

- `src/components/app-settings/CloudCliPanel.tsx` — 四卡片主面板（照 `HappyPanel.tsx`）
- 卡片拆成子组件以守住 400 行上限
- `AppSettingsDialog.tsx` — `NAV_ITEMS` 加项（`:46-73`）+ 渲染分支（`:261` 附近）
- `RightToolbar.tsx` — 入口按钮 + 下拉
- `featureFlags.ts` — 加开关，沿用 happy 的下线模式（`HAPPY_ENABLED` 先例），可随时隐藏
- `src/styles/` — 新样式按已有模块归档（`dialogs` / `panels`），不建独立 `.css`
- `i18n.tsx` — 文案（happy 当前占 76 行，量级参考）

### 5.8 CloudCLI 是全功能写端，不是只读视图

本文档前文把 CloudCLI 描述为「旁路 web 视图」，这在**使用意图**上成立，但在**能力**上不准确，实现者必须知道真实边界：

- `POST /api/providers/sessions` 能新建会话，`chat.send` 带 `providerSessionId` 能 resume 已有会话
- git 路由有 25+ 个端点，含 `commit` / `push` / `discard` / `delete-untracked`
- `GET /api/projects` 第一项直接是整个 `$HOME`
- 文件路由能读写创建重命名

也就是说：用户在手机上可以 resume 一个 nezha 此刻正持着 PTY 的会话，或在 nezha 的 worktree 里 commit/push。

**本设计的处理方式：接受这个能力，不加技术护栏。** 理由是单用户单人场景（「反正是我自己」），而注入脚本限制页面能力会破坏 CloudCLI 本身的完整性，且极易随其版本更新失效。

但有两点要落实：

1. **卡片三或入口处给一句说明**，让用户知道这个 web 页是可写的，不是只读看板
2. **不做**「本机正在运行的任务」冲突提示。它需要 nezha 持续比对本地 `child_handles` 与远端会话状态，而那正是 §2 非目标里明确排除的状态同步

> 这是风险知情后的接受，不是疏漏。若将来出现实际冲突（手机 resume 了本地正在跑的会话导致 PTY 错乱），再单独评估护栏方案。

## 6. 留给实现者的判断

以下未定，由实现者按项目惯例决定：

- 卡片内部的具体布局与文案措辞
- 安装进度的呈现方式（进度条 / 日志流 / 两者）
- 强密码的生成规则
- 远程列表的增删改交互细节
- webview 窗口的尺寸、标题、是否记住位置
- 探测结果的缓存策略（每次打开都探测，但单次打开内是否复用）
- `cloudcli.json` 的具体 schema

## 7. 必须实测的风险项

### 7.1 终端性能红线

`AGENTS.md` 的「终端性能红线」章节是 2026-03 ~ 2026-05 间反复调研、`sample` 实证、A/B 验证换来的，明确要求任何相关改动必须先验证不破坏。

webview 窗口里会跑 CloudCLI 的 web 端，而它自己也用 xterm.js（`@xterm/xterm` + webgl addon，见其 `package.json`）。这意味着可能出现「同一个 WKWebView 进程里有两套终端」的情况。

**不能靠推理断言「独立窗口所以无影响」。** 必须按红线章节规定的验证流程走：

1. 30 秒 A/B 砍假设空间
2. `sample <WebContent-pid> 8 -file /tmp/x.sample` 卡顿时现场抓栈
3. 才轮到读源码推理
4. 任何「理论上拦截了 X 路径」的结论必须有修复前后的 sample 数据对照

若实测确有干扰，退路是**改回外部浏览器 `openUrl`**，放弃自动登录（代价：首次手动登录，但 JWT 7 天有效，实际是 7 天一次）。这个退路必须在实现时保留为可切换选项，不要写成单一路径。

### 7.2 Windows 路径

本设计的所有实测都在 macOS 上完成。Windows 侧未验证的点：

- winget / nvm-windows 的探测与调用
- 全局 npm 安装时 node-gyp 工具链是否就绪（`better-sqlite3` 要本地编译）
- `~/.cloudcli/` 在 Windows 上的实际位置
- webview 窗口在 Windows（WebView2）上的 localStorage 注入时机是否与 macOS 一致

### 7.3 Tauri webview 能力

`tokio-tungstenite` 之类的 Rust WS 库本设计不需要（不实现 WS 协议），但有一个相关实测记录值得注意：Node 的 `ws` 库连 CloudCLI 的 `/ws` 会报 `Unexpected server response: 101`，而 Node 22 内置 `WebSocket` 正常。手工握手确认服务端回了正确的 101 与 `sec-websocket-accept`（鉴权没问题），说明其升级响应有非标准处。若将来扩展到需要 WS 的功能，库的选择必须实测。

## 8. 验证方式

用户已明确要求首次合入即交齐全部证据（§3.10），以下每一项都是门槛而非建议。

**自动化部分**
- `pnpm build`（tsc 类型检查 + Vite 打包）
- `pnpm lint`
- `pnpm test`（Vitest）
- Rust 侧 `cargo +stable`（记忆 `nezha-cargo-stable-toolchain`：默认 nightly 会因 pathfinder_simd 报错）

**真机全链路（mac 与 Windows 各一遍，§3.9）**
- 全新环境 → 装 node → 装 cloudcli（实测 >10 分钟编译，验证进度反馈不卡 UI）→ 起服务 → 注册 → 一键打开免登录 → 清空重置
- 手填已有账号路径：先用终端自行注册，再在面板里手填接入
- 外部启动的服务：先用终端起服务，确认面板只读展示且不给停止按钮
- 局域网手机访问：同一 Wi-Fi 下手机浏览器打开，确认能看到 nezha 启动的 claude 任务
- `CLAUDE_CLI_PATH` 注入生效：确认 web 端能真正启动 claude（不注入时的失败态是「服务正常但点不动」，要确认修复有效）

**失败路径**
- 断网制造安装失败，确认三层降级（自动 → 交给 claude → 手动命令）都能走通
- 第二层降级的提示词要人工检查：是否真的带上了操作系统、版本、卡住步骤、完整报错
- Windows 上故意不装 MSVC 工具链，确认 `better-sqlite3` 编译失败能被正确识别并降级

**性能红线（§7.1）**
- `sample` 前后对照数据，不接受「体感没变化」

**UI**
- 按 `AGENTS.md` 要求提供暗色 + 亮色主题截图，覆盖各卡片的默认 / 加载中 / 已就绪 / 错误 / 禁用（远程条目）状态
