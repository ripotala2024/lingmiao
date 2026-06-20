# Happy 设置面板设计

- 日期：2026-06-20
- 状态：设计已确认，待写实施计划
- 范围：在应用设置对话框新增一个 Happy 面板，集中管理本地 happy 的安装检查、登录、daemon 状态与环境变量。

---

## 1. 背景与目标

nezha 已把 happy 作为第三种 agent（`agent: "claude" | "codex" | "happy"`），后端 `happy.rs` 提供了会话列表/停止/daemon 控制等命令，前端有 `HappySessionsPanel` 会话面板。但**设置面板里没有任何 happy 的配置或检查入口**：用户无法在 GUI 内查看 happy 是否安装/登录、daemon 是否在跑，也无法配置 happy 连接的 backend / webapp 地址。

目标：在设置对话框 agents 分区新增 `HappyPanel`，覆盖四件事——安装状态、登录、daemon 状态、环境变量配置。

### 现有可复用元素

后端命令（已存在，直接复用）：

- `happy_available` — 检测 `happy` 是否在 PATH。
- `happy_daemon_status` — 读 `~/.happy/daemon.state.json`，pid 探活，返回 httpPort 或 None。
- `happy_daemon_ensure` — daemon 未运行则 `happy daemon start` 拉起，轮询至就绪。
- `open_shell` — 开内嵌交互 shell PTY（用于跑交互式登录命令）。

happy CLI 接口（已实测确认）：

- `happy auth status` — 非交互查状态，已登录打印 Machine ID + Host。
- `happy auth login [--force]` — 交互式登录/重新认证。
- `happy auth logout` — 删凭据 + machine data + 停 daemon（破坏性）。

环境变量：

- `HAPPY_SERVER_URL` — happy 连接的 backend 地址，缺省 `https://api.cluster-fluster.com`。当前仅被 `resolve_server_url` 用于 nezha 列会话时连 backend。
- `HAPPY_WEBAPP_URL` — happy webapp 地址，当前代码未使用。

---

## 2. 关键设计决策

### 2.1 面板放置 — agents 分区

放进现有 agents 分区，与 Claude Code / Codex 并列。理由：happy 在数据模型里已是同级 agent，语义最一致，导航结构无需新增分区。

### 2.2 环境变量策略 — 方案 A（注入子进程，不写系统环境）

环境变量存到 nezha 自己的 `AppSettings`（`~/.nezha/settings.json`），spawn happy 子进程时通过 `AgentLaunchSpec.extra_env` 注入。**不写操作系统级 / shell rc 文件。**

理由：

- 跨平台完全一致。它绕开了两端真正不兼容的部分（写系统环境：Windows 有 `setx`，macOS 无等价物，只能污染 shell rc 或用 `launchctl`）。方案 A 根本不做这个动作，故无兼容问题。
- 符合现有架构：happy 是 nezha 直接 spawn 的 PTY 子进程，`extra_env` 注入机制（pty.rs 已有 `for (k,v) in &launch.extra_env { cmd.env(k,v) }`，spawn / resume 两路都覆盖）。
- 零污染、可随时改、易回滚。

边界（定义而非缺陷）：变量只对 nezha 启动的 happy 生效；用户在外部终端手动跑 `happy` 时不读该值。本面板的使用场景就是在 nezha 内管理 happy，覆盖范围对得上。

### 2.3 两个 URL 变量的双重用途

`HAPPY_SERVER_URL` 有两个独立用途，设计上都要覆盖：

1. **注入 happy 子进程**（spawn 时进 `extra_env`）—— 影响 happy CLI 自身行为。
2. **nezha 后端列会话连 backend**（`resolve_server_url`）—— 必须改为 settings 优先于 shell env，否则会出现 happy 连 A backend、nezha 去 B backend 查会话的不一致。

`HAPPY_WEBAPP_URL` 仅注入 happy 子进程，nezha 后端不消费它。

### 2.4 登录 — 方案 B + 复用 open_shell

登录态展示用 `happy auth status` 拿权威结果（不裸读 `access.key`）。登录是交互式 OAuth（扫码/确认），点「登录」按钮后**复用现有内嵌 shell 终端**跑 `happy auth login`，用户在真实终端里完成交互。非交互的 status / logout 由后端命令直接跑。

理由：登录是低频一次性操作，复用现成 PTY 设施最稳，避免在模态设置框里嵌终端的复杂度，也不需要 nezha 代理 OAuth 的浏览器跳转/验证码。

---

## 3. 面板结构

`HappyPanel`（`src/components/app-settings/HappyPanel.tsx`），挂在 agents 分区，排在 Codex 之后。导航项 `key: "happy"`、`labelKey: "Happy"`、logo 用 `src/assets/happy.svg`。

自上而下四个卡片，复用 `HooksPanel` 的 card/row/StatusIcon 视觉范式：

| 卡片 | 数据来源 | 操作 |
|------|----------|------|
| 1. 安装状态 | `happy_available` | 未安装显示 npm 安装指引（纯文字） |
| 2. 登录状态 | `happy auth status`（→ `happy_auth_status`） | 登录（open_shell 跑 `happy auth login`）、重新登录（`--force`）、登出（`happy_auth_logout`，二次确认） |
| 3. Daemon 状态 | `happy_daemon_status` | 启动 daemon（`happy_daemon_ensure`）、刷新 |
| 4. 环境变量 | `load_app_settings` | 两个输入框 `HAPPY_SERVER_URL` / `HAPPY_WEBAPP_URL`，留空恢复默认；保存写 `AppSettings` |

---

## 4. 后端改动

集中在 `happy.rs` + `app_settings.rs`，无新模块。

### 4.1 AppSettings 加两字段

`app_settings.rs` 的 `AppSettings` struct + `Default` + `types.ts` 的 `AppSettings` 接口同步：

```rust
#[serde(default)] pub happy_server_url: String,   // 空 = 用默认
#[serde(default)] pub happy_webapp_url: String,   // 空 = 不注入
```

`normalize_settings` 里 trim 两字段；空串视为未设置。

> 注意 AGENTS.md 铁律：改 Task/Settings 数据结构必须前后端同步，否则序列化静默丢字段。

### 4.2 注入 happy 子进程

`get_agent_launch_spec_from_settings` 的 happy 分支：把非空的 `happy_server_url` / `happy_webapp_url` push 进 `extra_env`。pty.rs 现有的注入循环（spawn + resume 两路）自动带上，无额外改动。

### 4.3 resolve_server_url 改优先级

```
settings.happy_server_url 非空  →  用它
否则 shell env 的 HAPPY_SERVER_URL 非空  →  用它
否则  →  默认 https://api.cluster-fluster.com
```

保证 nezha 列会话与 happy 连同一 backend。

### 4.4 新增 Tauri 命令

- `happy_auth_status() -> HappyAuthStatus { logged_in: bool, machine_id: Option<String>, host: Option<String> }` — `spawn_blocking` 跑 `happy auth status`，解析输出。
- `happy_auth_logout() -> ()` — `spawn_blocking` 跑 `happy auth logout`。
- 登录不新增命令，复用 `open_shell`（前端拼 `happy auth login` / `--force`）。

所有跑 happy CLI 的命令用 `spawn_blocking` + login shell PATH（`detect_path("happy")`），不阻塞异步运行时。新命令在 `lib.rs` 的 invoke_handler 注册。

---

## 5. 前端改动

### 5.1 导航注册

`AppSettingsDialog.tsx` + `app-settings/types.ts`：

- `NavKey` 加 `"happy"`。
- `NAV_ITEMS` 在 codex 后插 `{ key:"happy", labelKey:"Happy", section:"agents", logo: happyLogo }`。
- 渲染分支加 `activeNav === "happy" ? <HappyPanel/> : ...`。

### 5.2 HappyPanel

仿 HooksPanel 的 hook 结构：

- state：`available`、`auth`（`{logged_in,machine_id,host}`）、`daemonPort`、`serverUrl`、`webappUrl`、`busy`。
- `refresh()`：并发 `happy_available` / `happy_auth_status` / `happy_daemon_status`，从 `load_app_settings` 读两个 URL。
- 登录按钮：调 `open_shell`（带 `happy auth login` / `--force`），**开 shell 面板后自动关闭设置对话框**，让用户看到终端交互。
- 登出：`happy_auth_logout`，前置二次确认（复用现有确认 UI 原语）。
- daemon 启动：`happy_daemon_ensure`。
- URL 保存：改 `AppSettings` 后 `save_app_settings`，带「已保存」反馈；留空即清空。

### 5.3 i18n / 样式

- i18n.tsx 中英双块加 `appSettings.happy.*` 一组 key（标题、各状态文案、按钮、确认语）。
- 优先复用 `s.hooksPanel*` 样式；happy 特有的（env 输入行）按需加到 `styles/panels.ts`，不写行内 style。

---

## 6. 测试

- `HappyPanel` vitest（mock invoke）：未装 / 未登录 / 已登录 / daemon 关开 / URL 保存往返 / 登出二次确认。
- 后端 cargo 单测：`happy auth status` 输出解析（已登录含 Machine ID + Host / 未登录两种）。
- 全量回归：`cargo +stable test`、`pnpm test`、`pnpm build`。

---

## 7. 风险与边界

- 方案 A 的环境变量不对外部终端的 happy 生效（见 2.2，已知边界，非缺陷）。
- `happy auth status` 的输出格式依赖 happy CLI 版本；解析需容错（拿不到字段时降级为「已登录但信息不全」而非报错）。
- 登出是破坏性操作（删凭据 + 停 daemon），必须二次确认。
- happy 未安装时，登录/daemon/env 区应禁用或给明确提示，不让用户点了报错。
