# CloudCLI 设置面板 · 批次 2（Node 环境 + 安装管理）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在灵妙设置面板里看清「本机 node 够不够、CloudCLI 装没装、要不要更新」，并在缺环境时拿到一条可执行的出路——自动装、交给 Claude 装、或复制命令自己装。缺任何一环都不把用户留在死胡同里。

**Architecture:** 在批次 1 的 `CloudCliPanel` 上游插两张卡片（Node 环境、CloudCLI 安装/更新），顺序即依赖顺序：没 node 装不了 cloudcli，没 cloudcli 起不了服务，服务不跑配不了账号。Rust 侧新增 `cloudcli/env.rs`（探测：装了什么、版本多少、有哪些包管理器）与 `cloudcli/install.rs`（决策：该跑什么命令、诊断提示词怎么拼）。**所有安装动作走内嵌 shell，不在 Rust 里 spawn**（理由见 Global Constraints）。npm latest 复用已有的 `useAgentLatestVersion`。

**Tech Stack:** React 19 + TypeScript + lucide-react（前端）· Tauri 2 + Rust（后端）· Vitest · `cargo +stable test`

**Spec:** `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（Spec A）§5.1 卡片一/卡片二、§3.5、§3.9、§4

**批次定位：** Spec A 共四批，本计划是第 2 批。

- 批次 1（已合入 `f85432f`）— 面板骨架 + 服务状态卡片 + 账号与凭据卡片
- **批次 2（本计划）**— 卡片一 Node 环境 + 卡片二 CloudCLI 安装/更新 + §3.5 三层降级
- 批次 3 — §5.2 右栏入口 + §5.3 webview + token 注入 + §7.1 sample 对照
- 批次 4 — §5.4 远程服务器列表 + §3.9 Windows 全链路实测

**对批次 1 的影响：** 只在 `CloudCliPanel` 里往 `ServiceCard` 之前插两张卡片，**不改** `ServiceCard` / `AccountCard` 的 props 与行为。但面板纵向变长、卡片顺序变化，批次 1 遗留的「真 GUI 截图」与「清空重置实操」若在本批次之后再补，截图要按四卡片的新布局拍。

---

## Global Constraints

### 本批次最重的一条设计决定

**安装动作全部走内嵌 shell（`OPEN_AGENT_UPGRADE_EVENT` → `ProjectPage` 的 pending 机制），不在 Rust 里 spawn。** 三条都是硬理由，不是偷懒：

1. **sudo 会挂死 Rust spawn。** 非 nvm 环境下 `npm install -g` 要写 `/usr/local/lib/node_modules`，需要密码。Rust spawn 的 stdin 是 `null`，密码提示无处输入，表现为进程永久卡住而不是报错。内嵌 shell 是交互 PTY，用户直接输。
2. **nvm 是 shell function，不是可执行文件。** 本机实测 `which nvm` 返回的是 `.zshrc` 里的函数定义，`sh -c 'nvm --version'` 报 command not found。Rust spawn 根本调不到 nvm。
3. **10 分钟的编译需要实时输出，而内嵌 shell 本来就是实时的。** Spec A §5.1 卡片二说「必须有进度反馈且不能阻塞 UI」——走内嵌 shell，这条设计压力直接消失，不必自造日志流与进度条。

代价与补偿：灵妙拿不到安装的退出码与报错输出。补偿是**探测结果就是判据**——装上了版本号就会变，这比解析退出码可靠（npm 有时退 0 但包是坏的）。连带影响是 §3.5 的第二层从「失败时自动弹」改成「随时可点」，见自审记录。

### 环境与版本

- **版本号是四段，npm 上是三段。** 本机 `cloudcli --version` 输出 `1.37.5.4`，npm registry latest 是 `1.37.5`。上游自己的 `isNewerVersion`（`../claudecodeui/server/modules/cli/cli.service.ts:70`）**只比前三段**，所以这个状态判为「不需要更新」是正确行为。照它的语义实现并为四段号写测试。
- **`cloudcli --version` 往 stderr 喷 `No .env file found ... ENOENT`**（本机实测）。版本解析只取 stdout，或按「挑出像版本号的那一行」解析——绝不能把整段 `output` 当版本串。
- **node 要求 22+**，依据是 CloudCLI 的 `.nvmrc` 写 `v22`（其 `package.json` 没有 `engines` 字段）。
- **「没装」「版本不够」「探测失败」是三种状态，不许合并。** 判据：可执行路径为空 → 没装；路径有但版本解析不出来 → 探测失败；解析出来但 < 22 → 版本不够。把「探测失败」显示成「没装」会让用户去装一个其实已经存在的环境。
- **有 node 但版本不够只提示 + 给命令，绝不自动切版本**（Spec A §5.1 卡片一）。用户机器上的全局包（`@openai/codex`、bun、claude-mem worker、cloudcli 自己）都挂在当前 node 版本下，nvm 切版本会让它们集体消失。这是难以撤销的连带伤害，不该由一个「装 CloudCLI」的动作触发。
- **`login_shell_path()` 是 `OnceLock`，应用启动时解析一次。** 装完 node 后新路径不在缓存里，探测会报「还是没装」，用户会以为安装失败并重复安装。本批次用两层兜底：探测走空时回退跑一次交互登录 shell（能 source 到 `.zshrc` 里的 nvm），以及界面上一句「刚装完没识别到？重启灵妙」。
- **国内镜像优先** `registry.npmmirror.com`（AGENTS.md 镜像源规范）。

### 既有规范（AGENTS.md + 批次 1 踩过的）

- **新命令必须以 `cloudcli::env::*` / `cloudcli::install::*` 完整路径注册**到 `lib.rs::invoke_handler!`——`#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走，批次 1 在这里卡过。
- **错误串返回纯 i18n key，不拼状态码。** `t()` 查不到 key 时原样返回 key，拼了码用户会看到 `cloudcli.xxx.failed:500` 这种字面量（批次 1 review 抓出来的）。
- **进程启动 / 文件 I/O / 网络一律 `spawn_blocking` + `timeout`**；子进程 `kill_on_drop(true)`。
- **探测各自降级**：`cloudcli_env_status` 内部每个子项独立降级，外层**永不因单项失败而 `Err`**；前端继续用 `Promise.allSettled` 编排。
- `parking_lot::Mutex` 不裸 `.unwrap()`；**禁止 `style={{}}` 行内样式**（`style={s.xxx}` 引用 `src/styles/` 模块对象是仓库既有做法，允许）；**单组件文件 ≤400 行**；**i18n 双语对称**（`src/test/i18n-keys.test.ts` 断言 key 集合相同）。
- **只新增，不碰**会话切换链路（`handed_off`、`hand_off_task`、`release_plan`、`useHandoffReconciliation`）与终端性能红线那三个文件（`TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`）。
- **回归**：`pnpm build` / `pnpm test` / `pnpm lint` / `cd src-tauri && cargo +stable test`（**必须加 `+stable`**，默认 nightly 会因 pathfinder_simd 报错）。`cargo test` 编译失败时会复用旧测试二进制、看起来全绿——用 `cargo +stable test <name> -- --list` 确认新测试真的在跑。

## Review Focus

本批次最可能咬到用户的七类输入，每条的测试挂在拥有那段代码的 task：

1. **四段版本号被判成「比 latest 新」或「要更新」**（Task 1）—— `1.37.5.4` vs npm 的 `1.37.5`。`parseFloat` 得 `1.37`，朴素字符串比较把本机判成更新。正确语义是只比前三段 → 不需要更新。这是本机**当前真实状态**，判错的话用户第一次打开面板就看到一个假的更新提示。
2. **版本串里混进 stderr 的英文**（Task 1）—— `cloudcli --version` 会喷 `No .env file found ... ENOENT`。混进去的表现是卡片上显示一长串英文报错而不是版本号。
3. **装完 node 却仍显示「没装」**（Task 1 + Task 2）—— `login_shell_path()` 是 `OnceLock`。用户看到的是「装了但没用」，合理反应是再装一遍。
4. **有 node 但版本不够时出现了安装按钮**（Task 2）—— 点下去 nvm 会切版本，把用户当前版本下的全局包（codex / bun / cloudcli 自己）全部变成「消失」。这是本批次唯一能造成实际破坏的误操作路径。
5. **一个包管理器都探测不到**（Task 2 + Task 3）—— 必须直接落到第三层（手动命令 + 文档链接），不能给一个点下去什么都不发生的按钮。
6. **诊断提示词没带上真实上下文**（Task 3）—— §3.5 第二层的全部价值在于「claude 能看到真实报错」。拼出一段「请帮我安装 CloudCLI」的空话等于这一层没做。必须含：操作系统、node 版本与是否达标、cloudcli 版本、探测到的包管理器、推荐命令、镜像源。
7. **安装中反复点按钮**（Task 4）—— 安装耗时 >10 分钟且走内嵌 shell（灵妙拿不到完成信号）。按钮不置 busy、不提示「去内嵌终端看进度」，用户会连点出好几个并发 npm install 抢同一个全局目录。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `src-tauri/src/cloudcli/env.rs` | **新建。** 环境探测：node 路径与版本、是否满足 22+、cloudcli 版本、包管理器可用性。含版本比较与版本串解析的纯函数 |
| `src-tauri/src/cloudcli/install.rs` | **新建。** 安装决策：按平台 + 已探测到的包管理器给出命令序列；拼诊断提示词。**全是纯函数 + 一个返回命令串的命令**，不 spawn |
| `src-tauri/src/cloudcli/mod.rs` | 挂两个子模块（`pub mod env; pub mod install;`） |
| `src-tauri/src/lib.rs` | 新命令注册（`cloudcli::env::*` / `cloudcli::install::*` 完整路径） |
| `src/components/app-settings/cloudcli/NodeCard.tsx` | **新建。** 卡片一：node 版本、是否达标、安装按钮或命令提示 |
| `src/components/app-settings/cloudcli/InstallCard.tsx` | **新建。** 卡片二：已装版本、npm latest、是否需更新、安装/更新按钮 |
| `src/components/app-settings/cloudcli/DegradeActions.tsx` | **新建。** §3.5 第二、三层共用：「交给 Claude」+「复制命令」两个动作 + 命令清单呈现 |
| `src/components/app-settings/cloudcli/types.ts` | 追加环境相关类型与纯判定（`nodeCardState` / `installCardState` / `cloudcliUpdateAvailable`） |
| `src/components/app-settings/cloudcli/CloudCliPanel.tsx` | 编排：探测扩到四路，两张新卡片插在 `ServiceCard` 之前 |
| `src/styles/panels.ts` | 新样式沿用 `cloudcli*` 前缀 |
| `src/i18n.tsx` | en/zh 文案 |

---

## Task 1: 环境探测的 Rust 命令

**Files:**
- Create: `src-tauri/src/cloudcli/env.rs`
- Modify: `src-tauri/src/cloudcli/mod.rs`、`src-tauri/src/lib.rs`
- Test: `src-tauri/src/cloudcli/env.rs` 的 `#[cfg(test)] mod tests`

**Interfaces:**
- Consumes: `crate::platform::detect_path` / `crate::platform::login_shell_path` / `crate::subprocess::configure_background_command`
- Produces（纯函数，本 task 的测试主体）:
  - `fn parse_version_output(stdout: &str) -> Option<String>` —— 从命令输出里挑出版本号，忽略噪音行
  - `fn parse_node_major(version: &str) -> Option<u32>` —— `"v22.12.0"` → `22`
  - `fn node_satisfies(version: &str) -> bool` —— major >= `MIN_NODE_MAJOR`（22）
  - `fn needs_update(local: &str, latest: &str) -> bool` —— **只比前三段**，照上游 `isNewerVersion` 语义
- Produces（Tauri 命令）:
  - `cloudcli_env_status() -> Result<CloudCliEnvStatus, String>` —— `{ node: ToolProbe, cloudcli: ToolProbe, nodeSatisfied: bool, minNodeMajor: u32, packageManagers: Vec<String> }`
  - `ToolProbe` = `{ path: Option<String>, version: Option<String>, probeFailed: bool }`

`ToolProbe` 的三态对应 Global Constraints 的判据：`path=None` → 没装；`path=Some` 且 `version=None` → `probeFailed=true`；两者都有 → 正常。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn four_segment_local_version_is_not_newer_than_three_segment_latest() {
        // 本机真实状态：cloudcli --version 给 1.37.5.4，npm latest 是 1.37.5。
        // 上游自己的 isNewerVersion 只比前三段，所以这是「不需要更新」。
        // 判错的后果是用户第一次打开面板就看到一个假的更新提示。
        assert!(!needs_update("1.37.5.4", "1.37.5"));
        // 反向也不该更新（本机版本更"长"不代表更旧）
        assert!(!needs_update("1.37.5", "1.37.5"));
    }

    #[test]
    fn needs_update_compares_first_three_segments_only() {
        assert!(needs_update("1.37.5.4", "1.37.6"));
        assert!(needs_update("1.37.5", "1.38.0"));
        assert!(needs_update("1.37.5", "2.0.0"));
        assert!(!needs_update("1.38.0", "1.37.9"));
        // 第四段的差异一律不构成更新需求
        assert!(!needs_update("1.37.5.1", "1.37.5.9"));
    }

    #[test]
    fn malformed_versions_never_claim_an_update() {
        // 解析不出来时谎称有更新，会让用户去跑一次 10 分钟的安装换来什么都没变
        assert!(!needs_update("", "1.37.5"));
        assert!(!needs_update("1.37.5", ""));
        assert!(!needs_update("unknown", "1.37.5"));
    }

    #[test]
    fn version_parsing_ignores_the_dotenv_noise_on_stderr() {
        // cloudcli --version 实测会喷：
        //   No .env file found or error reading it: ENOENT: ... open '.../.env'
        // 混进去的表现是卡片上显示一长串英文报错而不是版本号。
        let mixed = "No .env file found or error reading it: ENOENT: no such file \
                     or directory, open '/Users/x/.nvm/.../.env'\n1.37.5.4\n";
        assert_eq!(parse_version_output(mixed).as_deref(), Some("1.37.5.4"));
    }

    #[test]
    fn version_parsing_handles_the_shapes_each_tool_actually_prints() {
        assert_eq!(parse_version_output("v22.12.0\n").as_deref(), Some("22.12.0"));
        assert_eq!(parse_version_output("1.37.5.4\n").as_deref(), Some("1.37.5.4"));
        assert_eq!(parse_version_output("10.9.0\n").as_deref(), Some("10.9.0"));
        // 整段都没有版本号 → None，而不是返回整段噪音
        assert!(parse_version_output("command not found\n").is_none());
        assert!(parse_version_output("").is_none());
    }

    #[test]
    fn node_major_gate_is_22_per_upstream_nvmrc() {
        // 依据是 CloudCLI 的 .nvmrc 写 v22（其 package.json 无 engines 字段）
        assert_eq!(MIN_NODE_MAJOR, 22);
        assert!(node_satisfies("v22.12.0"));
        assert!(node_satisfies("22.12.0"));
        assert!(node_satisfies("v24.0.0"));
        assert!(!node_satisfies("v20.19.0"));
        // 解析不出来时保守判不满足——比谎称满足好，后者会让用户装到一半才发现
        assert!(!node_satisfies("unknown"));
        assert!(!node_satisfies(""));
    }

    #[test]
    fn probe_distinguishes_missing_from_failed() {
        // 「没装」与「探测失败」是两种状态（Global Constraints）。
        // 把探测失败显示成没装，会让用户去装一个其实已经存在的环境。
        let missing = ToolProbe::missing();
        assert!(missing.path.is_none());
        assert!(!missing.probe_failed, "没装不是探测失败");

        let failed = ToolProbe::probe_failed("/usr/bin/node");
        assert_eq!(failed.path.as_deref(), Some("/usr/bin/node"));
        assert!(failed.version.is_none());
        assert!(failed.probe_failed, "有路径但版本读不出来才叫探测失败");
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::env`
Expected: FAIL —— `env` 模块不存在

- [ ] **Step 3: 实现纯函数**

`parse_version_output`：按行扫，返回第一条匹配 `^v?\d+(\.\d+)+$`（trim 后）的行，剥掉前导 `v`。**不要**用正则 crate（仓库没依赖），手写字符判定即可。

`needs_update`：把两边按 `.` 切、各取前三段 `parse::<u32>`，缺段补 0；逐段比较，`latest > local` 的第一个差异决定结果。任一侧首段解析失败 → `false`（保守不更新）。

`node_satisfies`：`parse_node_major(v).map_or(false, |m| m >= MIN_NODE_MAJOR)`。

- [ ] **Step 4: 实现探测与 Tauri 命令**

探测流程（全部包 `spawn_blocking`）：

1. `detect_path("node")` / `detect_path("cloudcli")` 拿路径
2. 路径非空 → 跑 `<path> --version`，**只取 stdout** 喂 `parse_version_output`，带 8s `timeout`
3. 包管理器探测：mac 查 `brew` + nvm（见下），Windows 查 `winget` / `scoop` + nvm-windows（`nvm` 可执行）

**nvm 的探测不能用 `detect_path`**——它是 shell function，本机实测 `sh -c 'nvm --version'` 报 command not found。判据改成 `$NVM_DIR/nvm.sh` 或 `~/.nvm/nvm.sh` 文件存在。

**`login_shell_path()` 的 `OnceLock` 兜底**：`detect_path` 返回空时，再跑一次 `$SHELL -l -i -c 'command -v node'` 拿路径（交互 shell 能 source 到 `.zshrc` 里的 nvm）。这条只在「探测走空」时触发，不给常态路径加开销。

`cloudcli_env_status` **永不因单项失败而 `Err`**：每个子项各自降级成 `ToolProbe::missing()` 或 `probe_failed`。整体只在 `spawn_blocking` 自身 join 失败时返回 `Err`。

- [ ] **Step 5: 注册到 `lib.rs`**

`cloudcli/mod.rs` 加 `pub mod env;`（照 `pub mod service;` 的注释说明为何必须完整路径）。`lib.rs::invoke_handler!` 里加 `cloudcli::env::cloudcli_env_status`，紧跟 `cloudcli::service::*` 之后。

- [ ] **Step 6: 运行测试与构建**

Run: `cd src-tauri && cargo +stable test cloudcli::env -- --list && cargo +stable test cloudcli && cargo +stable build`
Expected: `--list` 要能列出上面七条测试名（确认新测试真的编进去了，不是复用旧二进制）；全 PASS，零警告

- [ ] **Step 7: 对本机实际环境联调**

加一条 `#[ignore]` 的 live 测试打印真实探测结果，断言本机已知事实：node 版本以 `22.` 开头且 `nodeSatisfied=true`、cloudcli 版本是四段、包管理器含 `brew` 与 `nvm`、**cloudcli 不需要更新**（`needs_update("1.37.5.4", <npm latest>)` 为 false）。

Run: `cd src-tauri && cargo +stable test cloudcli::env::tests::live -- --ignored --nocapture`

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src/cloudcli/env.rs src-tauri/src/cloudcli/mod.rs src-tauri/src/lib.rs
git commit -m "feat(settings): add CloudCLI environment probe commands"
```

---

## Task 2: 安装决策与诊断提示词（Rust 纯函数）

**Files:**
- Create: `src-tauri/src/cloudcli/install.rs`
- Modify: `src-tauri/src/cloudcli/mod.rs`、`src-tauri/src/lib.rs`
- Test: `src-tauri/src/cloudcli/install.rs` 的 `#[cfg(test)] mod tests`

**为什么是纯函数：** 本 task **不执行任何安装**。它只回答「该跑什么命令」和「交给 claude 时该说什么」。执行由前端送进内嵌 shell（Global Constraints 第一条）。好处是全部可测，而且两平台分支都参与编译、都能在 mac 上被覆盖——这是 §3.9 Windows 在本机唯一能验的部分。

**Interfaces:**
- Produces（纯函数）:
  - `fn node_install_commands(is_windows: bool, pm: &PackageManagers) -> Vec<InstallCommand>`
  - `fn cloudcli_install_command(update: bool) -> InstallCommand`
  - `fn diagnostic_prompt(ctx: &DiagnosticContext) -> String`
  - `InstallCommand` = `{ label: String, command: String }`（`label` 是 i18n key）
  - `PackageManagers` = `{ nvm: bool, homebrew: bool, winget: bool, scoop: bool, nvm_windows: bool }`
  - `DiagnosticContext` = `{ os: String, os_version: String, node_version: Option<String>, node_satisfied: bool, cloudcli_version: Option<String>, package_managers: Vec<String>, attempted_commands: Vec<String>, stage: String }`
- Produces（Tauri 命令）:
  - `cloudcli_install_plan() -> Result<CloudCliInstallPlan, String>` —— 探一次环境，返回 `{ nodeCommands, cloudcliCommand, updateCommand, diagnosticPrompt, docsUrl }`

**包管理器优先级**（Spec A §5.1 允许实现者调整，调整要在 PR 里说明）：
- mac：**nvm 优先**，无则 Homebrew。理由是 nvm 装的 node 在用户目录下、不需要 sudo，且与本机现状一致（本机 node 走 nvm）。
- Windows：**winget 优先**，无则 nvm-windows。winget 是系统自带、无需先装工具。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn mac_prefers_nvm_then_homebrew() {
        let both = PackageManagers { nvm: true, homebrew: true, ..Default::default() };
        let cmds = node_install_commands(false, &both);
        assert!(cmds[0].command.contains("nvm install"), "nvm 优先：装在用户目录、不要 sudo");

        let brew_only = PackageManagers { homebrew: true, ..Default::default() };
        let cmds = node_install_commands(false, &brew_only);
        assert_eq!(cmds.len(), 1);
        assert!(cmds[0].command.contains("brew install node@22"));
    }

    #[test]
    fn windows_prefers_winget_then_nvm_windows() {
        let both = PackageManagers { winget: true, nvm_windows: true, ..Default::default() };
        let cmds = node_install_commands(true, &both);
        assert!(cmds[0].command.contains("winget install"), "winget 系统自带，不需先装工具");
        assert!(cmds[0].command.contains("OpenJS.NodeJS"));

        let nvmw = PackageManagers { nvm_windows: true, ..Default::default() };
        let cmds = node_install_commands(true, &nvmw);
        assert!(cmds[0].command.contains("nvm install"));
    }

    #[test]
    fn no_package_manager_yields_no_commands_so_ui_falls_to_manual() {
        // Review Focus 5：一个包管理器都没有时不能给一个点下去什么都不发生的按钮。
        // 返回空 → 前端据此落到第三层（手动命令 + 文档链接）。
        assert!(node_install_commands(false, &PackageManagers::default()).is_empty());
        assert!(node_install_commands(true, &PackageManagers::default()).is_empty());
    }

    #[test]
    fn cloudcli_install_uses_the_china_mirror() {
        // AGENTS.md 镜像源规范。10 分钟的安装里下载占相当一部分。
        let c = cloudcli_install_command(false);
        assert!(c.command.contains("registry.npmmirror.com"));
        assert!(c.command.contains("@cloudcli-ai/cloudcli"));
        assert!(c.command.contains("-g"), "必须全局装，否则 PATH 里没有 cloudcli");
    }

    #[test]
    fn update_pins_latest_so_npm_does_not_keep_a_cached_old_version() {
        let c = cloudcli_install_command(true);
        assert!(c.command.contains("@latest"));
        assert!(c.command.contains("registry.npmmirror.com"));
    }

    #[test]
    fn diagnostic_prompt_carries_the_context_that_makes_this_layer_worth_having() {
        // Spec A §3.5 第二层的全部价值是「claude 能看到真实报错」。
        // 拼一段「请帮我安装 CloudCLI」的空话等于这一层没做（Review Focus 6）。
        let ctx = DiagnosticContext {
            os: "macos".into(),
            os_version: "15.1".into(),
            node_version: Some("20.19.0".into()),
            node_satisfied: false,
            cloudcli_version: None,
            package_managers: vec!["brew".into(), "nvm".into()],
            attempted_commands: vec![
                "npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli".into(),
            ],
            stage: "cloudcli-install".into(),
        };
        let p = diagnostic_prompt(&ctx);

        for needle in [
            "macos", "15.1",           // 操作系统与版本
            "20.19.0",                 // 实际 node 版本
            "22",                      // 要求的下限，否则 claude 不知道差多少
            "brew", "nvm",             // 可用的包管理器
            "@cloudcli-ai/cloudcli",   // 要装的包
            "npmmirror",               // 镜像源，否则 claude 会用默认源
            "cloudcli-install",        // 卡在哪一步
        ] {
            assert!(p.contains(needle), "诊断提示词缺 {needle}:\n{p}");
        }
        // 没装时要说清是「没装」，而不是留空让 claude 猜
        assert!(p.contains("better-sqlite3"), "要提示原生模块编译是主要失败来源");
    }

    #[test]
    fn diagnostic_prompt_states_node_is_fine_when_it_is() {
        // node 达标时还说「node 版本不够」会把 claude 引向错误方向
        let ctx = DiagnosticContext {
            node_version: Some("22.12.0".into()),
            node_satisfied: true,
            cloudcli_version: Some("1.37.5.4".into()),
            ..base_ctx()
        };
        let p = diagnostic_prompt(&ctx);
        assert!(p.contains("22.12.0"));
        assert!(p.contains("1.37.5.4"));
    }

    #[test]
    fn diagnostic_prompt_is_in_chinese_like_the_rest_of_the_product() {
        // 提示词是给用户的 claude 看的，用户是中文用户
        let p = diagnostic_prompt(&base_ctx());
        assert!(p.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::install`
Expected: FAIL —— `install` 模块不存在

- [ ] **Step 3: 实现命令决策**

命令内容（这些是契约，测试钉着）：

| 场景 | 命令 |
| --- | --- |
| mac + nvm | `nvm install 22 && nvm use 22` |
| mac + brew | `brew install node@22` |
| win + winget | `winget install OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements` |
| win + nvm-windows | `nvm install 22 && nvm use 22` |
| cloudcli 安装 | `npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli` |
| cloudcli 更新 | 同上 + `@latest` |

`node_install_commands` 返回 `Vec` 而非 `Option` 是为了「优先项失败可继续试下一条」，照 `lingmiao_init.rs::rg_pkg_install_command` 的既有形状。

- [ ] **Step 4: 实现诊断提示词**

中文，结构化（环境 / 目标 / 已试过 / 卡在哪）。**node 的呈现分三态**：没装 / 版本不够（写出实际版本与要求的 22）/ 达标。必须点名 `better-sqlite3` 本地编译是主要失败来源（Spec A §1 实测 >10 分钟，§3.9 指出 Windows 上绕不开 node-gyp + MSVC）。

- [ ] **Step 5: 实现 `cloudcli_install_plan` 并注册**

复用 Task 1 的探测，组装成计划。`docsUrl` 指向 CloudCLI 的 npm 页。注册走 `cloudcli::install::cloudcli_install_plan`。

- [ ] **Step 6: 运行测试与构建**

Run: `cd src-tauri && cargo +stable test cloudcli::install -- --list && cargo +stable test cloudcli && cargo +stable build`
Expected: 八条测试全部出现在 `--list` 里；全 PASS

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/cloudcli/install.rs src-tauri/src/cloudcli/mod.rs src-tauri/src/lib.rs
git commit -m "feat(settings): add CloudCLI install plan and diagnostic prompt"
```

---

## Task 3: Node 环境卡片 + 降级动作组件

**Files:**
- Create: `src/components/app-settings/cloudcli/NodeCard.tsx`
- Create: `src/components/app-settings/cloudcli/DegradeActions.tsx`
- Modify: `src/components/app-settings/cloudcli/types.ts`、`src/styles/panels.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-node-card.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `cloudcli_env_status`、Task 2 的 `cloudcli_install_plan`、既有的 `OPEN_AGENT_UPGRADE_EVENT`
- Produces:
  - `types.ts` 追加：`CloudCliEnvStatus` / `ToolProbe` / `CloudCliInstallPlan` / `InstallCommand` 接口
  - `nodeCardState(env): "missing" | "outdated" | "ok" | "probeFailed"` —— **四态纯判定**
  - `canAutoInstallNode(env, plan): boolean`
  - `NodeCard({ env, plan, busy, onRunCommand, onAskClaude, onRefresh })`
  - `DegradeActions({ commands, prompt, docsUrl, busy, onRunCommand, onAskClaude })`

- [ ] **Step 1: 写失败测试**

```tsx
describe("Node 卡片的状态判定", () => {
  it("没装 node → missing，给安装按钮", () => {
    expect(nodeCardState(envWith({ node: MISSING }))).toBe("missing");
  });

  it("版本不够 → outdated，且绝不给安装按钮", () => {
    // Review Focus 4：这是本批次唯一能造成实际破坏的误操作路径。
    // 点下去 nvm 会切版本，用户当前版本下的全局包（codex / bun / cloudcli 自己）
    // 全部变成「消失」。Spec A §5.1 卡片一明文：只提示 + 给命令，不自动切。
    const env = envWith({ node: probe("/n/v20/bin/node", "20.19.0"), nodeSatisfied: false });
    expect(nodeCardState(env)).toBe("outdated");
    expect(canAutoInstallNode(env, PLAN_WITH_NVM)).toBe(false);
  });

  it("达标 → ok，不给安装也不给命令", () => {
    const env = envWith({ node: probe("/n/v22/bin/node", "22.12.0"), nodeSatisfied: true });
    expect(nodeCardState(env)).toBe("ok");
    expect(canAutoInstallNode(env, PLAN_WITH_NVM)).toBe(false);
  });

  it("有路径但读不出版本 → probeFailed，与 missing 区分", () => {
    // 把探测失败显示成「没装」会让用户去装一个其实已经存在的环境
    expect(nodeCardState(envWith({ node: failedProbe("/usr/bin/node") }))).toBe("probeFailed");
  });

  it("没装且无包管理器 → 不给安装按钮（点了什么都不会发生）", () => {
    // Review Focus 5
    expect(canAutoInstallNode(envWith({ node: MISSING }), PLAN_NO_PM)).toBe(false);
  });

  it("没装且有包管理器 → 给安装按钮", () => {
    expect(canAutoInstallNode(envWith({ node: MISSING }), PLAN_WITH_NVM)).toBe(true);
  });
});

describe("Node 卡片的呈现", () => {
  it("版本不够时显示实际版本与要求的下限", () => {
    // 只说「版本不够」用户不知道差多少
    renderNodeCard(envWith({ node: probe("/n", "20.19.0"), nodeSatisfied: false }));
    expect(screen.getByText(/20\.19\.0/)).toBeTruthy();
  });

  it("版本不够时命令可复制，但不是一个会自动执行的按钮", () => {});

  it("刚装完识别不到的出路写在界面上", () => {
    // Review Focus 3：login_shell_path() 是 OnceLock，装完 node 新路径不在缓存里。
    // 用户看到「装了但没用」的合理反应是再装一遍。
    expect(translations.zh["cloudcli.node.restartHint"]).toMatch(/重启|重新启动/);
    expect(translations.en["cloudcli.node.restartHint"]).toMatch(/restart/i);
  });
});

describe("三层降级", () => {
  it("有命令时：点安装把命令送进内嵌 shell（第一层）", () => {
    const onRunCommand = vi.fn();
    renderDegrade({ commands: [{ label: "x", command: "nvm install 22" }], onRunCommand });
    fireEvent.click(screen.getByText("x"));
    expect(onRunCommand).toHaveBeenCalledWith("nvm install 22");
  });

  it("「交给 Claude」始终可点，不只在失败后出现（第二层）", () => {
    // 灵妙走内嵌 shell 装，拿不到退出码，所以没有「失败」这个可触发的时刻。
    // 做成随时可点：用户看到 shell 里报错后自己点。
    const onAskClaude = vi.fn();
    renderDegrade({ commands: [], onAskClaude });
    fireEvent.click(screen.getByText("cloudcli.degrade.askClaude"));
    expect(onAskClaude).toHaveBeenCalled();
  });

  it("无命令可跑时仍给出文档链接与可复制命令（第三层）", () => {
    // Review Focus 5：不能给一个点下去什么都不发生的按钮
    renderDegrade({ commands: [], docsUrl: "https://www.npmjs.com/package/@cloudcli-ai/cloudcli" });
    expect(screen.getByText("cloudcli.degrade.docs")).toBeTruthy();
  });

  it("诊断提示词可复制，让用户能检查里面带了什么再发出去", () => {
    // Spec A §8 要求人工检查这段提示词
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-node-card.test.tsx`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 `types.ts` 的纯判定**

`nodeCardState` 的四态判定顺序要紧：先看 `probeFailed`（有路径无版本），再看 `path` 是否为空（missing），再看 `nodeSatisfied`。顺序反了会把 `probeFailed` 吃进 `outdated`。

`canAutoInstallNode`：**只有 `missing` 才允许**。`outdated` 一律 `false`（Review Focus 4），`probeFailed` 也 `false`（状态未知时不该动环境）。另要求 `plan.nodeCommands.length > 0`。

- [ ] **Step 4: 实现 `DegradeActions`**

三层做成「并列呈现」而非「失败后才出现」——理由见测试注释（走内嵌 shell 没有可触发的失败时刻）。含：命令按钮（每条一个，点击送进 shell）、「交给 Claude」、「复制诊断提示词」、文档链接。无命令时隐去第一组，其余照旧。

- [ ] **Step 5: 实现 `NodeCard`**

照 `ServiceCard` 的卡片形状（`s.hooksPanelCard` + `s.hooksPanelRow` + `s.hooksPanelActions`）。四态各自的呈现：

| 状态 | 呈现 |
| --- | --- |
| `ok` | 绿勾 + 版本 + 路径，无动作 |
| `missing` | 红叉 + 「未检测到 node」+ `DegradeActions` |
| `outdated` | 黄警 + 实际版本 + 要求 22+ + **命令只给复制，不自动跑** + 一句「切换 node 版本会影响其他全局工具，请自行决定」 |
| `probeFailed` | 黄警 + 路径 + 「版本读取失败」+ 刷新按钮 |

`outdated` 下 `DegradeActions` 的命令按钮要走「只复制」模式——加一个 `copyOnly` prop，而不是靠调用方不传 `onRunCommand`（后者容易在后续改动中失守）。

- [ ] **Step 6: 运行测试**

Run: `pnpm vitest run src/test/cloudcli-node-card.test.tsx src/test/i18n-keys.test.ts && pnpm build`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/components/app-settings/cloudcli/ src/styles/panels.ts src/i18n.tsx src/test/cloudcli-node-card.test.tsx
git commit -m "feat(settings): add CloudCLI node environment card"
```

---

## Task 4: CloudCLI 安装/更新卡片

**Files:**
- Create: `src/components/app-settings/cloudcli/InstallCard.tsx`
- Modify: `src/components/app-settings/cloudcli/types.ts`、`src/i18n.tsx`、`src/styles/panels.ts`
- Test: `src/test/cloudcli-install-card.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `cloudcli_env_status`、Task 2 的 `cloudcli_install_plan`、Task 3 的 `DegradeActions`
- Produces:
  - `types.ts` 追加：`installCardState(env): "missing" | "installed" | "probeFailed"` + `cloudcliUpdateAvailable(local, latest): boolean`
  - `InstallCard({ env, plan, latest, checkingLatest, busy, nodeReady, onRunCommand, onAskClaude, onRefresh })`

**`cloudcliUpdateAvailable` 必须与 Rust 的 `needs_update` 同语义**（只比前三段）。前端也要一份是因为 npm latest 由前端查（复用 `useAgentLatestVersion` 的既有路径），不走 Rust。两处同语义的风险用测试钉住：同一组用例在两侧都断言。

- [ ] **Step 1: 写失败测试**

```tsx
describe("CloudCLI 更新判定（必须与 Rust needs_update 同语义）", () => {
  it("四段本机版本 vs 三段 npm latest → 不需要更新", () => {
    // 本机真实状态：1.37.5.4 vs npm 的 1.37.5。
    // 朴素字符串比较会判成「本机更新」，parseFloat 会得到 1.37。
    // 上游 isNewerVersion 只比前三段，这是正确行为而不是 bug。
    expect(cloudcliUpdateAvailable("1.37.5.4", "1.37.5")).toBe(false);
  });

  it("前三段真的落后才算需要更新", () => {
    expect(cloudcliUpdateAvailable("1.37.5.4", "1.37.6")).toBe(true);
    expect(cloudcliUpdateAvailable("1.37.5", "1.38.0")).toBe(true);
    expect(cloudcliUpdateAvailable("1.38.0", "1.37.9")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5.1", "1.37.5.9")).toBe(false);
  });

  it("版本缺失或非法时不谎称有更新", () => {
    // 谎称有更新 = 让用户跑一次 10 分钟的安装换来什么都没变
    expect(cloudcliUpdateAvailable("", "1.37.5")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5", "")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5", null)).toBe(false);
  });
});

describe("安装卡片", () => {
  it("已装且最新 → 显示版本，不给更新按钮", () => {
    renderInstallCard({ env: envWith({ cloudcli: probe("/n", "1.37.5.4") }), latest: "1.37.5" });
    expect(screen.getByText(/1\.37\.5\.4/)).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
  });

  it("已装且落后 → 给更新按钮并显示 latest", () => {
    renderInstallCard({ env: envWith({ cloudcli: probe("/n", "1.37.5.4") }), latest: "1.38.0" });
    expect(screen.getByText("cloudcli.install.update")).toBeTruthy();
  });

  it("node 不达标时安装按钮禁用并说明原因", () => {
    // 装不上：better-sqlite3 要本地编译，node 不对会在半路失败。
    // 禁用加原因而非隐藏——隐藏会让用户以为功能缺失（沿用批次 1 的做法）。
    renderInstallCard({ env: envWith({ cloudcli: MISSING, nodeSatisfied: false }), nodeReady: false });
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("cloudcli.install.needsNode");
  });

  it("安装中按钮禁用，并提示去内嵌终端看进度", () => {
    // Review Focus 7：耗时 >10 分钟且灵妙拿不到完成信号。
    // 不置 busy 会被连点出好几个并发 npm install 抢同一个全局目录。
    renderInstallCard({ env: envWith({ cloudcli: MISSING }), nodeReady: true, busy: true });
    expect(screen.getByText("cloudcli.install.install").closest("button")!.disabled).toBe(true);
    expect(screen.getByText("cloudcli.install.inShellHint")).toBeTruthy();
  });

  it("查 latest 期间不显示「已是最新」，避免闪一下假结论", () => {
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n", "1.37.5.4") }),
      latest: null,
      checkingLatest: true,
    });
    expect(screen.queryByText("cloudcli.install.upToDate")).toBeNull();
  });

  it("查 latest 失败（离线）→ 静默，只显示本机版本", () => {
    // 离线是常态，不该在卡片上报错
    renderInstallCard({ env: envWith({ cloudcli: probe("/n", "1.37.5.4") }), latest: null });
    expect(screen.getByText(/1\.37\.5\.4/)).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
  });
});

describe("安装耗时的预期管理", () => {
  it("文案写明耗时量级与原因", () => {
    // 不写用户会在第 3 分钟以为卡死了
    expect(translations.zh["cloudcli.install.slowHint"]).toMatch(/分钟/);
    expect(translations.zh["cloudcli.install.slowHint"]).toMatch(/编译|better-sqlite3/);
    expect(translations.en["cloudcli.install.slowHint"]).toMatch(/minutes/i);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-install-card.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 `installCardState` 与 `cloudcliUpdateAvailable`**

`cloudcliUpdateAvailable(local, latest)`：切 `.` 取前三段，`Number` 解析，`NaN` → `false`。**与 Rust 的 `needs_update` 逐条对齐**，两边的测试用例保持同一组。

- [ ] **Step 4: 实现 `InstallCard`**

含：安装状态 + 本机版本 + npm latest（查到才显示）+ 安装/更新按钮 + 耗时提示 + `DegradeActions`。

`nodeReady=false` 时安装按钮**禁用 + title 说明**（沿用批次 1「禁用而非隐藏」的做法）。`busy` 期间禁用并显示「去内嵌终端看进度」。

- [ ] **Step 5: 运行测试**

Run: `pnpm vitest run src/test/cloudcli-install-card.test.tsx src/test/i18n-keys.test.ts && pnpm build && pnpm lint`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli/ src/i18n.tsx src/styles/panels.ts src/test/cloudcli-install-card.test.tsx
git commit -m "feat(settings): add CloudCLI install and update card"
```

---

## Task 5: 面板编排（四卡片）

**Files:**
- Modify: `src/components/app-settings/cloudcli/CloudCliPanel.tsx`
- Test: `src/test/cloudcli-panel.test.tsx`（扩充既有文件）

**Interfaces:**
- Consumes: Task 3 的 `NodeCard`、Task 4 的 `InstallCard`、既有的 `ServiceCard` / `AccountCard`、`useAgentLatestVersion`
- Produces: `CloudCliPanel` 探测扩到四路；新增 `onRunCommand` / `onAskClaude` 两个动作

**`useAgentLatestVersion` 的复用边界：** 它的 `UpgradeAgent` 是 `"claude" | "codex" | "happy"` 的联合类型，且 `triggerUpgrade` 里有 claude 专属分支。**本批次不改它**——改它会牵动 `HappyPanel` 与 `agent-upgrade.test.tsx`，超出「只新增」的约束。改为：
- 查 latest 直接 `invoke("fetch_latest_agent_version", { agent: "cloudcli" })`，Rust 侧 `agent_npm_package` 加一条 `"cloudcli" => "@cloudcli-ai/cloudcli"`。这是单行扩展，不动签名，`fetch_latest_agent_version` 的 15 分钟缓存与 8s 超时直接继承。
- 触发安装不走 `triggerUpgrade`，直接 `dispatchEvent(OPEN_AGENT_UPGRADE_EVENT, { command })`——事件本身是通用的（`ProjectPage.tsx:417-429` 只读 `detail.command`），hook 里的 claude 分支与本批次无关。

**`OPEN_AGENT_UPGRADE_EVENT` 在 WelcomePage 下无接收方。** 监听方在 `ProjectPage`，而 `App.tsx:1927` 的 `!activeProject` 分支说明两者互斥：没打开项目时点安装会**静默无反应**。本批次的处理是在 `CloudCliPanel` 里加一句前置提示——没有 `projectId` 上下文可判，所以做法是文案层面说明「安装命令会送到当前项目的内嵌终端」，并在 Task 6 的真机验收里确认 WelcomePage 下的表现。若实测确实静默，加一条 i18n 提示而不是改事件机制（改机制超范围）。

- [ ] **Step 1: 写失败测试（扩充既有 `cloudcli-panel.test.tsx`）**

```tsx
describe("CloudCLI 面板（四卡片）", () => {
  it("四路探测并行，单路失败不影响其他卡片", () => {
    // 沿用批次 1 的 Promise.allSettled 约束，只是从两路扩到四路
  });

  it("探测全失败时四张卡片都渲染降级态，不白屏", () => {});

  it("卡片顺序是 node → 安装 → 服务 → 账号（即依赖顺序）", () => {
    // 没 node 装不了 cloudcli，没 cloudcli 起不了服务，服务不跑配不了账号。
    // 顺序错了用户会从最下面开始试，一路撞禁用按钮。
  });

  it("安装动作派发 OPEN_AGENT_UPGRADE_EVENT 带上命令", () => {
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    // 点安装 → detail.command 是 npm install 那条
  });

  it("「交给 Claude」派发的是诊断提示词而非安装命令", () => {
    // 送错的话 claude 会收到一行 shell 命令，没有任何诊断上下文
  });

  it("探测完成后才判断是否需要更新（不在 latest 未知时显示结论）", () => {});
});

describe("批次 1 的卡片不受影响", () => {
  it("ServiceCard 与 AccountCard 的 props 没变", () => {
    // 回归：本批次只往上游插卡片
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-panel.test.tsx`
Expected: 新增的那几条 FAIL，既有的仍 PASS

- [ ] **Step 3: 扩充 `CloudCliPanel`**

探测扩到四路 `Promise.allSettled`：`cloudcli_env_status` / `cloudcli_install_plan` / `cloudcli_service_status` / `cloudcli_auth_status`。各自 `fulfilled` 才覆盖，失败保持降级值。

新增两个动作：
- `onRunCommand(command)` → `dispatchEvent(OPEN_AGENT_UPGRADE_EVENT, { detail: { command } })` + 置 busy + 提示去内嵌终端
- `onAskClaude()` → 同一事件，但 `command` 是诊断提示词。**注意**：提示词是多行文本，而 `ProjectPage` 会在末尾补 `\n` 直接送进 PTY。多行文本送进 shell 会被当成多条命令执行——必须先确认 `ProjectPage` 的处理方式，若不安全则改为「复制到剪贴板 + 提示粘贴给 claude」。这一条在 Step 4 验证后定稿。

**文件行数**：`CloudCliPanel.tsx` 当前 146 行，加两张卡片的编排与两个动作后预计 200 行上下，仍在 400 行限内。超了就把探测与动作抽成 `useCloudCliEnv.ts` hook。

- [ ] **Step 4: 验证多行提示词送进 shell 的实际行为**

读 `ProjectPage.tsx:417-429` 与 `ShellTerminalPanel` 的 `sendCommand`，确认多行文本的处理。**两种结果两种做法**：
- 能安全送（如做了转义或整体粘贴）→ 保留「交给 Claude」的一键派发
- 会被当成多条命令 → 改成「复制提示词」+ 文案指引，并在计划的自审记录里记下这个偏差

无论哪种，都要有一条测试钉住最终选择。

- [ ] **Step 5: 运行全量测试**

Run: `pnpm test && pnpm build && pnpm lint`
Expected: PASS（含批次 1 的 `cloudcli-service-card` / `cloudcli-account-card` / `happy-hidden`）

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli/CloudCliPanel.tsx src/test/cloudcli-panel.test.tsx src-tauri/src/app_settings.rs
git commit -m "feat(settings): wire node and install cards into CloudCLI panel"
```

---

## Task 6: 验收与文档

**Files:**
- Modify: `CHANGELOG.md`、`AGENTS.md`

- [ ] **Step 1: 完整回归**

Run: `pnpm build && pnpm test && pnpm lint && cd src-tauri && cargo +stable test`
Expected: 全绿。Rust 侧另跑 `cargo +stable test cloudcli -- --list` 确认本批次新测试真在二进制里（批次 1 被「编译失败复用旧二进制」骗过一次）

- [ ] **Step 2: 本机能验的（起点即本机现状）**

本机现状：node v22.12.0（nvm，另装 v20.19.0 / v22.23.3 / v22.9.0）· brew 在 `/opt/homebrew/bin` · 无 winget · cloudcli 1.37.5.4 装在 nvm 的 v22.12.0 下。

1. **node 达标 + cloudcli 已装且最新** —— 面板应显示 node 绿勾 22.12.0、cloudcli 1.37.5.4、**无更新按钮**（四段 vs 三段的正确判定）。这条是本批次的核心交付。
2. **查 latest 离线降级** —— 断网打开面板，确认只显示本机版本、不报错、不显示「已是最新」。
3. **「交给 Claude」的提示词内容** —— 复制出来人工检查：有没有真实的 os/node/cloudcli 版本、包管理器、镜像源、`better-sqlite3` 提示（Spec A §8 明确要求人工检查这一项）。
4. **WelcomePage 下点安装的表现** —— 确认 Task 5 Step 4 的结论（有接收方 / 静默）与界面提示一致。

- [ ] **Step 3: 本机无法真机验证的两条路径（必须如实标注）**

**「完全没装 node」与「node 版本不够」在本机都无法真机验证**，因为本机 node 22.12.0 已达标且是 nvm 管的。

| 路径 | 怎么验 | 验到什么程度 |
| --- | --- | --- |
| 没装 node | 纯函数单测（`nodeCardState` 的 `missing` 态 + `node_install_commands` 的各包管理器分支）+ 组件测试渲染 `missing` 态 | 判定与呈现已覆盖；**真实安装未实测** |
| node 版本不够 | 同上（`outdated` 态 + `canAutoInstallNode` 返回 false） | 判定与呈现已覆盖；**真实切版本未实测，且本批次刻意不提供自动切换**，所以没有需要实测的执行路径 |
| 临时 PATH 隔离 | **不做。** 用 `env PATH=/usr/bin:/bin` 起灵妙能造出「没 node」，但那同时废掉 claude / codex / git 的路径，面板之外的功能全坏，观测到的现象不可归因 | — |
| Windows 的 winget / nvm-windows | `node_install_commands(true, ..)` 的分支测试（两平台分支都参与编译） | **命令串已覆盖，真机未实测**，随批次 4 交 |

**这三条必须写进 CHANGELOG，标明是未实测而非已验证。** 「没装 node」这条的真实风险是：安装命令跑完后探测仍走空（`login_shell_path()` 的 `OnceLock`），而这正是 Review Focus 3 与 `cloudcli.node.restartHint` 要兜的——兜底逻辑有测试，但「装完立刻识别到」这个好路径没有真机证据。

- [ ] **Step 4: UI 截图（需用户在桌面会话启动 GUI）**

GUI 必须由用户自己跑（`! pnpm tauri dev`）——后台任务拿不到 macOS 的 WindowServer 连接，二进制会立刻 exit 0。

按 AGENTS.md：暗色 + 亮色各一套，覆盖两张新卡片的 `ok` / `missing` / `outdated` / `probeFailed` / 安装中（busy）态。`missing` 与 `outdated` 在本机造不出真状态，用临时改 `nodeCardState` 返回值或 mock 数据截图，并在 PR 里注明是构造态。

纯前端视觉可用 Vite + agent-browser 读计算样式核对（批次 1 用这招抓到一个按钮层级问题），但那样拿不到图像，间距对齐仍需用户看。

- [ ] **Step 5: 写文档**

`CHANGELOG.md` 顶部追加，中文，写清根因与取舍。必须写到：
1. 为什么安装走内嵌 shell 而不是 Rust spawn（sudo 卡死 + nvm 是 shell function + 实时输出），以及代价（拿不到退出码，所以探测结果就是判据）
2. 四段 vs 三段版本号为什么判「不需要更新」（照上游 `isNewerVersion` 语义），以及朴素比较会错成什么
3. `cloudcli --version` 的 stderr 噪音
4. 为什么「版本不够」不自动切 node（全局包连带消失，难以撤销）
5. `login_shell_path()` 的 `OnceLock` 导致「装完仍显示没装」，兜底是什么
6. §3.5 的第二层为什么从「失败时弹」改成「随时可点」
7. 「没装 node」「版本不够」「Windows 包管理器」三条**未真机实测**，以及为什么不用临时 PATH 隔离硬造
8. 沿用批次 1 的分批偏差声明（Spec A §3.10 要求一次交齐，用户已明确要求分批）

`AGENTS.md` 的 `cloudcli/` 模块表一行补充 `env.rs` 与 `install.rs`，并把「安装走内嵌 shell」与「四段版本号只比前三段」写成不可回退的约束（与现有三条并列）。

- [ ] **Step 6: Commit**

```bash
git add CHANGELOG.md AGENTS.md
git commit -m "docs: record CloudCLI settings panel batch 2"
```

- [ ] **Step 7: 派新 reviewer 审整个分支**

派一个**全新上下文**的 reviewer（不带本会话的结论），审本分支全部改动。重点给它：Spec A §5.1 卡片一/卡片二、§3.5、本计划的 Review Focus 七条、AGENTS.md 的「写 Tauri 命令前」checklist。

报出的问题**逐条核实**——不照单全收也不照单驳回。核实方式是跑命令或读代码，不是再问一个 agent。

---

## 自审记录

**Spec A 覆盖（本批次声明范围内）**：§5.1 卡片一 → Task 1 + Task 3；§5.1 卡片二 → Task 1 + Task 2 + Task 4；§3.5 三层降级 → Task 2（第二层的提示词）+ Task 3（`DegradeActions` 三层并列）；§3.9 的命令分支部分 → Task 2 的 Windows 分支测试（真机实测仍在批次 4）；§4 既有规范约束 → Global Constraints 全量落。

**明确推迟到后续批次**（不是遗漏）：§5.2 右栏入口、§5.3 webview 与 token 注入、§7.1 sample 对照 → 批次 3；§5.4 远程列表、§3.9 Windows 全链路实测 → 批次 4。

**与 Spec A 的三处偏差**：

1. **§3.5 第二层从「失败时弹」改成「随时可点」。** Spec A 的原话是「自动安装失败时生成提示词」，预设灵妙能观测到失败。但安装走内嵌 shell（Global Constraints 第一条）后灵妙拿不到退出码，没有可触发的失败时刻。改为随时可点：用户在 shell 里看到报错后自己点。诊断上下文的完整性不受影响——提示词的内容全部来自探测结果，不依赖报错输出。**代价是提示词里没有"完整报错输出"这一项**（Spec A §3.5 明确列了这一项），用户需要自己把 shell 里的报错贴给 claude。文案要指出这一点。

2. **§5.1 卡片二的「进度反馈 + 后台任务 + 实时日志」不自造。** 内嵌 shell 本身就是实时的，再做一套日志流是重复。Spec A 原文是「建议走后台任务 + 可查看实时日志」，属建议而非硬约束。

3. **§3.10「首次合入即交齐全部证据」继续偏差。** 沿用批次 1 的声明：用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。

**本批次的实测缺口（Task 6 Step 3 已列表，此处点明风险）**：「没装 node → 装 → 立刻识别到」这条好路径没有真机证据。兜底（交互 shell 回退 + 重启提示）有测试，但兜底是否够用未验。这是本批次最大的未知。

**不在本批次范围内但发现的两件事**（记录备查，不顺手做）：
- `OPEN_AGENT_UPGRADE_EVENT` 在 WelcomePage 下无接收方（监听在 `ProjectPage`，与 WelcomePage 互斥渲染）。happy 登录事件有同样问题，是既有缺陷而非本批次引入。
- `useAgentLatestVersion` 的 `UpgradeAgent` 联合类型不含 cloudcli，且 `triggerUpgrade` 有 claude 专属分支。本批次绕开它直接用底层命令与事件，不改其签名。




