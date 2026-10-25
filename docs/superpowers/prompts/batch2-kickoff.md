# 批次 2 启动提示词（复制到新窗口）

> 用法：把下面分隔线之间的全文复制进新窗口即可。
> 本文件只是提示词载体，不是计划；计划由新窗口自己写。

---

在 /Volumes/DevSpace/codespace/lingmiao-cc/extends/lingmiao 实施「CloudCLI 设置面板 · 批次 2（Node 环境 + 安装管理）」。

**先写实施计划，再实施。** 批次 1 的计划已有，批次 2 的还没写——这次要你先产出计划、经我确认，然后再按计划 TDD 落地。

## 先读这三份

1. `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（Spec A，权威设计）——重点 §5.1 卡片一/卡片二、§3.5 三层降级、§3.9 Windows、§4 硬约束
2. `docs/superpowers/plans/2026-10-25-cloudcli-settings-batch1.md`（批次 1 的计划，照这个格式与颗粒度写批次 2 的）
3. `AGENTS.md` 的 `cloudcli/` 模块表一行 + 「写 Tauri 命令前」checklist + 「终端性能红线」章节

批次 1 的 CHANGELOG 条目（`CHANGELOG.md` 顶部）记了五条已经踩过的坑与取舍，别重新论证也别推翻。

## 批次 2 范围

Spec A 的卡片一 + 卡片二 + §3.5 三层降级：

- **卡片一 · Node 环境**：探测版本、是否满足 22+；完全没 node 给安装按钮（mac 优先 nvm，无则 Homebrew；Windows 优先 winget，无则 nvm-windows）；**有 node 但版本不够只提示 + 给命令，绝不自动切版本**
- **卡片二 · CloudCLI 安装/更新**：已装版本、npm latest、是否需更新、安装/更新按钮
- **§3.5 三层降级**：自动安装 → 失败则生成自带诊断上下文的提示词交给 claude → 手动命令兜底

**不做**（批次 3/4，别顺手做）：右栏入口、webview + token 注入、§7.1 sample 对照、远程服务器列表、§3.9 Windows 全链路实测。

## 几件我已经核实过的本机事实，直接用，不要重新论证

**版本号是四段，而 npm 上是三段。** 本机 `cloudcli --version` 输出 `1.37.5.4`，npm registry 的 latest 是 `1.37.5`。`parseFloat("1.37.5.4")` 得到 `1.37`，朴素字符串比较会把本机判成「比 latest 新」。上游自己的 `isNewerVersion`（`../claudecodeui/server/modules/cli/cli.service.ts:70`）**只比前三段**，所以 `1.37.5.4` vs `1.37.5` 判为「不需要更新」——这是正确行为，不是 bug，照它的语义实现，并为四段号写测试。

**`cloudcli --version` 会往 stderr 喷噪音**：`No .env file found or error reading it: ENOENT ... /.env`。解析版本时必须只取 stdout 或过滤掉这行，否则版本串里会混进这段英文。

**本机环境**（验收时的起点）：node v22.12.0（走 nvm，`~/.nvm/versions/node/`，另装有 v20.19.0 / v22.23.3 / v22.9.0）· brew 在 `/opt/homebrew/bin/brew` · 无 winget（mac）· cloudcli 1.37.5.4 已装在 nvm 的 node v22.12.0 下。

**所以「没装 node」和「版本不够」两条路径在本机无法真机验证**——计划里要写明怎么验（比如临时 PATH 隔离、或明确标为未实测并说明理由），不要假装验过了。

**安装耗时超过 10 分钟**（`better-sqlite3` 本地编译，Spec A §1 实测）。进度反馈不能阻塞 UI，这条是卡片二的主要设计压力。国内镜像优先 `registry.npmmirror.com`。

## 可复用的已有件，不要重做

- `src-tauri/src/cloudcli/service.rs` 已有 `spawn_env` / `resolve_claude_cli_path` / 服务启停与 `terminate_service_child`（先 TERM 再硬杀）
- `src-tauri/src/cloudcli/auth.rs` 已有错误码分类的形状可照搬
- 前端 `src/components/app-settings/cloudcli/` 已有 `CloudCliPanel`（`Promise.allSettled` 并行探测的现成写法）+ `ServiceCard` + `AccountCard` + `CredentialForm` + `types.ts`（纯判定集中在这里）。新卡片往这个目录加，`CloudCliPanel` 里编排
- `src/components/app-settings/useAgentLatestVersion.ts` 是现成的「查 npm latest + 升级按钮」hook，卡片二优先复用而不是另写
- 内嵌 shell 发命令的先例：`ProjectPage.tsx` 的 happy 登录（向内嵌 shell 发 `happy auth login\n`），§3.5 第二层降级沿用这条路
- 样式进 `src/styles/panels.ts`（已有 `cloudcliWarnRow` / `cloudcliMonoText` / `cloudcliInlineIconBtn` / `cloudcliForm` / `cloudcliSecretBox`）

## 硬约束（批次 1 踩过或立过的）

- **新命令必须以 `cloudcli::service::*` 这样的完整路径注册**到 `lib.rs::invoke_handler!`——`#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走，批次 1 在这里卡过
- **错误串返回纯 i18n key，不要拼状态码**。`t()` 查不到 key 时原样返回 key，拼了码用户会看到 `cloudcli.xxx.failed:500` 这种字面量（批次 1 review 抓出来的）
- **进程启动 / 文件 I/O / 网络一律 `spawn_blocking` + `kill_on_drop(true)` + `timeout`**
- **优雅终止发 SIGTERM，别用 `Child::kill()`**（那是 SIGKILL）。批次 1 的 `terminate_service_child` 是现成参照
- **探测一律各自降级**（`Promise.allSettled`），一个失败不能让面板空白。「没装」「版本不够」「探测失败」是三种不同状态，不要合并
- `parking_lot::Mutex` 不裸 `.unwrap()`；禁止 `style={{}}` 行内样式（`style={s.xxx}` 引用 `src/styles/` 模块对象是仓库既有做法，允许）；单组件文件 ≤400 行；i18n 双语对称（`src/test/i18n-keys.test.ts` 会断言）
- **只新增，不碰**上一批的会话切换链路（`handed_off`、`hand_off_task`、`release_plan`、`useHandoffReconciliation`）与终端性能红线那三个文件

## 流程

1. 先用 `/aib:aib-guard-worktree` 创建隔离 worktree（当前在 main，别直接在主干写）。分支名 `feat/cloudcli-settings-batch2`。**worktree 里要先 `pnpm install`**（新 worktree 没有 node_modules，批次 1 踩过）
2. 写实施计划到 `docs/superpowers/plans/2026-10-26-cloudcli-settings-batch2.md`，照批次 1 的格式（Goal / Global Constraints / Review Focus / File Structure / 逐 task 的 Interfaces + TDD 步骤）。**写完等我确认再实施**
3. 确认后按 `/aib:superpowers-executing-plans` 逐 task 实施，每步 TDD：先写失败测试、**跑一遍看它真的失败**、再实现
4. 最后派一个全新 reviewer 审整个分支，报出的问题逐条核实（别照单全收也别照单驳回）

## 测试与验证

`pnpm build` / `pnpm test` / `pnpm lint` / `cd src-tauri && cargo +stable test`（**Rust 必须加 `+stable`**，默认 nightly 会因 pathfinder_simd 报错）。

注意 `cargo test` 在编译失败时会复用旧的测试二进制、看起来「全绿」——批次 1 被这个骗过一次。确认新测试真的跑了：`cargo +stable test <name> -- --list`。

需要 GUI 的验收项必须我自己启动（`! pnpm tauri dev`）——后台任务拿不到 macOS 的 WindowServer 连接，二进制会立刻 exit 0。纯前端视觉可以用 Vite + agent-browser 读计算样式核对（批次 1 用这招抓到一个按钮层级问题），但那样拿不到图像，间距对齐仍要我看。

## 批次 1 的遗留，别重复踩

- `CLOUDCLI_ENABLED`（`src/featureFlags.ts`）当前 `true`，门控点只有 `AppSettingsDialog.tsx::visibleNavItems`
- 批次 1 的真 GUI 截图与「清空重置」实操**尚未做**，不是你的任务，但如果你的改动影响到那两张卡片，要在计划里说明
- Spec A §3.10 要求「首次合入即交齐全部证据」，我已明确要求分批，这个偏差批次 1 的 CHANGELOG 里记过了，批次 2 照此沿用
