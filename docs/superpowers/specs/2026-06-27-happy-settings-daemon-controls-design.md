# Happy 设置面板完善 — daemon 三态控制 / 环境变量默认值显示与补配

日期：2026-06-27
状态：已批准设计，待写实施计划

## 背景

Happy 设置面板（`src/components/app-settings/HappyPanel.tsx`）存在三处不完整：

1. **daemon 启动失败**：daemon 处于关闭状态时，点「启动」会失败。
2. **daemon 控制不全**：只有「启动」+「刷新」，缺「关闭」「重启」。
3. **环境变量默认值不可见**：`HAPPY_SERVER_URL` / `HAPPY_WEBAPP_URL` 两个输入框 placeholder 仅为「留空使用默认」，看不到留空时实际生效的 URL。

涉及文件：`src-tauri/src/happy.rs`、`src-tauri/src/app_settings.rs`、`src-tauri/src/lib.rs`、`src/components/app-settings/HappyPanel.tsx`、`src/i18n.tsx`、`src/components/app-settings/types.ts`。

无数据 schema 变更，无新依赖。

## 第 1 块：根因修复 — daemon 启动失败

### 根因（已确诊）

`happy.rs::happy_daemon_ensure`（L100-108）spawn `happy daemon start` 时，是**唯一未携带 `.env("PATH", crate::platform::login_shell_path())`** 的 happy 调用点。对比 `happy_auth_status`（L224）、`happy_auth_logout`（L251）均已携带。

目标用户的 happy 经 nvm 安装（`~/.nvm/versions/node/v22.12.0/...`）。GUI 应用（Tauri）继承的 PATH 不含 nvm 路径，daemon 启动脚本内部再 spawn node 时找不到可执行文件，导致 daemon 拉起失败。

### 修复

给 `happy_daemon_ensure` 的 spawn 补 `.env("PATH", crate::platform::login_shell_path())`，与其它 happy 调用点对齐。

## 第 2 块：daemon 三态控制（启动 / 关闭 / 重启）

### happy CLI 能力（实测）

`happy daemon` 支持 `start` / `stop` / `status` / `list`，**无 `restart`**（重启 = 后端组合 stop + ensure）。

### 后端新增命令（`happy.rs`，均走 `spawn_blocking` + 携带 PATH + 注入 env，见第 3 块）

- `happy_daemon_stop() -> Result<(), String>`：执行 `happy daemon stop`，成功返回 `()`，失败返回错误串。
- `happy_daemon_restart() -> Result<u16, String>`：先 `happy daemon stop`；轮询确认 `read_daemon_state` 进程已退出（最多 ~3s）；再复用 `happy_daemon_ensure` 拉起并返回新 port。若 stop 后仍探测到旧进程存活超时，返回错误而非强杀。

`lib.rs` 的 `invoke_handler!` 注册这两个新命令。

### 前端按钮状态（HappyPanel daemon 卡片）

- **未运行**（`daemonPort == null`）：显示「启动」（启用）+「刷新」。
- **运行中**（`daemonPort != null`）：显示「关闭」+「重启」+「刷新」；「启动」隐藏。
- 三个操作期间统一受 `busy` 控制禁用，完成后调 `refresh()` 同步状态。
- 错误经现有 `error` 状态展示（复用 `s.hooksPanelErrorRow`）。

### i18n 新增键（en + zh 对称）

- `appSettings.happy.stopDaemon`（关闭 daemon / Stop daemon）
- `appSettings.happy.restartDaemon`（重启 daemon / Restart daemon）

## 第 3 块：环境变量默认值 = nexus，显示实际生效值，并主动补配

### 内置默认常量改为 nexus

- `HAPPY_DEFAULT_SERVER_URL`：`https://api.cluster-fluster.com` → `https://happy-api.nexus.lingmiaoai.com`
- 新增 `HAPPY_DEFAULT_WEBAPP_URL`：`https://happy.nexus.lingmiaoai.com`

更新依赖该常量的现有单测（`pick_server_url("", "")` 期望值）。

### resolve 优先级链

`settings 非空 → shell env 非空 → nexus 内置默认`。

- 复用现有 `resolve_server_url()`（读 `HAPPY_SERVER_URL` shell env）。
- 新增对称的 `resolve_webapp_url()`（读 `HAPPY_WEBAPP_URL` shell env）。
- 两者均复用纯函数 `pick_server_url` 同款优先级逻辑（可抽成通用 `pick_url(settings, env, default)`，附单测）。

### 注入逻辑改为「补配」

`app_settings.rs::resolve_agent_launch_spec`（L347-357）当前是「非空才注入」，导致未配机器拿不到 nexus。改为**注入 resolve 后的值**：

- happy 任务子进程：`extra_env` 始终 push resolve 后的 `HAPPY_SERVER_URL` / `HAPPY_WEBAPP_URL`（settings/shell env 都没配时即注入 nexus 默认）。shell env 已配别的地址时 resolve 链优先用它，行为不变。
- 为复用，将 resolve 逻辑放在能被 `happy.rs` 与 `app_settings.rs` 共同调用的位置（resolve 函数已在 `happy.rs`，由 `app_settings.rs` 调用，或抽到公共处——实施计划阶段定具体放置点，保持单一真相源）。

### daemon 进程也注入 nexus（已确认）

第 2 块的 daemon spawn（`ensure` / `restart` / 间接 `stop`）除补 PATH 外，也注入 resolve 后的 `HAPPY_SERVER_URL` / `HAPPY_WEBAPP_URL`，保证远程会话列表 backend 与 happy 任务子进程一致连到 nexus。

### 前端显示实际生效值

- 后端新增命令 `happy_effective_urls() -> { server_url, webapp_url }`，返回两个 resolve 后的真实值。
- `lib.rs` 注册。
- `HappyPanel` 在 `refresh()` 中拉取，将两个值设为对应输入框的 `placeholder`（替换 `urlPlaceholder` 那条「留空使用默认」）。用户留空 → 看到真正会生效的 URL；输入 → 覆盖。
- `types.ts` 增加该命令返回类型。

## 测试

- 后端：`pick_url` 优先级三态单测；更新受默认常量影响的现有单测；`resolve_webapp_url` 单测。daemon stop/restart 因依赖外部 happy CLI，以逻辑分支（轮询退出/超时）为单测重点，不做端到端。
- 前端：HappyPanel daemon 三态按钮渲染与禁用逻辑测试（扩展 `src/test/happy-panel.test.tsx`）；placeholder 显示生效值的测试。

## 验收

1. daemon 关闭态点「启动」能成功拉起（PATH 修复生效）。
2. daemon 卡片随状态展示 启动 / 关闭 / 重启 / 刷新。
3. 两个 URL 输入框 placeholder 显示 resolve 后的实际生效 URL；未配机器显示 nexus 默认。
4. 未配 server/webapp 的机器，happy 任务子进程与 daemon 均连到 nexus。
5. `pnpm build`、`pnpm lint`、`pnpm test`、`cargo +stable test`（src-tauri）全绿。
