# ripgrep（rg）预装初始化步骤 — 设计文档

- 日期：2026-06-15
- 状态：设计已确认，待写实现计划
- 范围：在 nezha 环境初始化流程中新增一个步骤，自动为用户预装 ripgrep（`rg`）命令，目标平台 macOS 与 Windows。

---

## 1. 背景与目标

nezha 的环境初始化面板（`LingmiaoInitPanel`）已编排多个步骤：Git 残留清理、Claude Code 原生安装、npm 全局包、插件市场、agent-browser、RTK、LSP。这些步骤集中在 `src-tauri/src/lingmiao_init.rs`，每步一个 `#[tauri::command]`，前端 `InitStepList.tsx` 的 `INIT_STEPS` 数组负责编排与展示。

许多 agent 工作流依赖 `rg`（ripgrep）做高速代码检索。当前 nezha 不保证用户机器上有 `rg`。目标：新增一个初始化步骤，可靠地把 `rg` 装进**用户 PATH**（任何终端都能调用），覆盖 macOS 与 Windows。

### 非目标

- 不支持 Linux（当前初始化面向 mac/win，与现有步骤保持一致）。
- 不做 rg 的版本升级管理（已装即跳过，不强制升到最新）。
- 不做 npm 封装包方案（见下方调研结论）。

---

## 2. 调研结论（方案选型依据）

1. **npm 封装包方案被排除。** `@vscode/ripgrep` / `@lvce-editor/ripgrep` 本质是 postinstall 时从 GitHub 拉平台二进制塞进 `node_modules`，**不在 PATH 上暴露 `rg` 命令**，只供 Node 项目内部消费，不满足"系统预装 rg 命令"的目标。
   - 来源：<https://www.npmjs.com/package/@vscode%2Fripgrep>、<https://www.npmjs.com/package/@lvce-editor/ripgrep>
2. **包管理器方案最轻但依赖环境。** mac 的 brew 普及率高；Windows 上 winget（App Installer）在 Win10/11 多数自带，但企业机/精简系统未必有，scoop/choco 同理。装完后由包管理器负责 PATH，无需手动改用户配置。
   - 来源：<https://stackoverflow.com/questions/76666894/how-to-install-ripgrep-on-windows>、<https://github.com/BurntSushi/ripgrep/issues/1637>
3. **官方 release 静态二进制是可靠性的根。** ripgrep 官方为 Windows/macOS 提供预编译**静态**二进制（mac: `*-apple-darwin.tar.gz`，win: `*-pc-windows-msvc.zip`），解压即用、零运行时依赖、版本可锁定、不赌任何第三方包管理器。
   - 来源：<https://github.com/BurntSushi/ripgrep>、<https://github.com/BurntSushi/ripgrep/discussions/2477>

### 已确认决策

- **安装策略：包管理器优先 + GitHub release 二进制兜底。** 大多数机器走轻量可靠的包管理器路径（PATH 自动搞定），少数无包管理器的环境回落到下载静态二进制 + 写 PATH。
- **目标可见性：写进用户 PATH（任何终端可用）。**
- **兜底版本：锁定固定版本常量**（不动态查 latest，避免 GitHub API 限流、保证可复现与可测）。
- **PATH 写入失败不致命：** 二进制已下到 bin 目录即算部分成功，PATH 写不进只告警并提示用户手动添加，不让整个步骤报红。

---

## 3. 整体结构与接入点

新增初始化步骤 `rg`，照搬现有步骤的四点接入模式（与 claude/rtk 一致）：

| 接入点 | 改动 |
|--------|------|
| `src-tauri/src/lingmiao_init.rs` | 新增 `#[tauri::command] lingmiao_init_rg`，内部 `tokio::task::spawn_blocking` 包裹（绝不阻塞 Tauri 主线程） |
| `src-tauri/src/lingmiao_init.rs` | 新增纯函数（决策逻辑、无副作用、可两平台单测）：`rg_pkg_install_command`、`rg_release_asset`、`rg_bin_dir` |
| `src-tauri/src/lingmiao_init.rs` | `build_step_detail` 增加 `"rg"` 分支（只读预览，不执行子进程） |
| `src-tauri/src/lib.rs` | `invoke_handler!` 注册 `lingmiao_init_rg` |
| `src/components/app-settings/lingmiao-init/InitStepList.tsx` | `INIT_STEPS` 增加 `{ key: "rg", label: "ripgrep (rg)", command: "lingmiao_init_rg" }` |

### 执行流程（`lingmiao_init_rg` 命令体内）

```
1. detect_path("rg") 非空？
     → 是：已装，emit ok（"已安装，跳过"），结束
2. 否则按平台执行包管理器命令：
     - mac:  brew install ripgrep
     - win:  winget install --id BurntSushi.ripgrep -e
             失败再试 scoop install ripgrep
3. 复验 detect_path("rg")：
     → 命中：emit ok，结束
4. 包管理器路径未能装上 → 二进制兜底（见 §4）
5. 兜底后再复验，决定最终 ok/err
```

> 顺序铁律：Windows 包管理器先 winget 后 scoop。

---

## 4. 二进制兜底与 PATH 写入

仅当包管理器不存在或安装失败时触发。**这是项目中第一处写用户 shell 配置/系统环境变量的代码，侵入性最强、跨平台分支最多，需格外谨慎。**

### 放置目录（`rg_bin_dir`）

- mac: `~/.local/bin/`（二进制为 `~/.local/bin/rg`）
- win: `%USERPROFILE%\.nezha\bin\`（二进制为 `...\rg.exe`）

### 下载源与架构探测（`rg_release_asset`）

版本锁定常量 `RG_VERSION`（初值 `14.1.1`，后续手动升）。由平台 + 架构拼出 GitHub release URL 与解压方式：

| 平台 | 架构 | asset 文件名 | 解压 |
|------|------|--------------|------|
| mac | Apple Silicon | `ripgrep-<ver>-aarch64-apple-darwin.tar.gz` | tar.gz |
| mac | Intel | `ripgrep-<ver>-x86_64-apple-darwin.tar.gz` | tar.gz |
| win | x64 | `ripgrep-<ver>-x86_64-pc-windows-msvc.zip` | zip |

- mac 架构靠 `uname -m`（`arm64` → aarch64，否则 x86_64）区分。
- URL 形如 `https://github.com/BurntSushi/ripgrep/releases/download/<ver>/<asset>`。
- 不支持的架构（如 win arm64）→ emit err，提示手动安装。

### PATH 写入（失败不致命）

- **mac：** 把 `export PATH="$HOME/.local/bin:$PATH"` 幂等追加进主 shell rc。
  - 由 `$SHELL` 推断主 rc：`zsh` → `~/.zshrc`，`bash` → `~/.bashrc`，其它回退 `~/.profile`。
  - 幂等：写入前先检查文件是否已含该行，已有则跳过。
  - 加注释标记 `# added by nezha` 便于回溯。
- **win：** 用 PowerShell `[Environment]::SetEnvironmentVariable("PATH", <new>, "User")` 读改写用户级 PATH（**不用 `setx`**，规避其 1024 字符截断与 PATH 固化问题）。
  - 幂等：拼接前先检查用户 PATH 是否已含该目录。

### 生效提示（必须如实告知用户）

1. 改 shell rc / 用户环境变量后**需重开终端**才在外部终端生效。
2. nezha 当前 session 内 agent 仍可用——nezha spawn 时注入 `get_login_shell_path`，且二进制落在登录 shell PATH 常含的 `~/.local/bin`。

---

## 5. 测试、边界与错误处理

### 纯函数拆分（沿用"决策逻辑无副作用 + 两平台单测"风格）

- `rg_pkg_install_command(is_windows) -> (ShellKind, Vec<String>)` — 包管理器命令序列（mac: 1 条 brew；win: winget + scoop 兜底序列）
- `rg_release_asset(is_windows, arch) -> Option<(String /*url*/, ArchiveKind)>` — 由平台 + 架构算出下载 URL 与解压方式；不支持组合返回 None
- `rg_bin_dir() -> PathBuf` — 目标 bin 目录

副作用（下载、解压、写 PATH、emit）留在命令体，不进单测。

### 单测覆盖

- 包管理器命令两平台分支正确（mac=brew；win=winget 在前、scoop 兜底在后）
- release asset：mac aarch64 / mac x86_64 / win x64 三组合的 URL 与解压方式正确
- 不支持架构（win arm64）返回 None
- `RG_VERSION` 常量被正确拼进 URL

### 边界与错误处理

| 情况 | 行为 |
|------|------|
| rg 已在 PATH | detect_path 命中，emit ok 跳过，不重装 |
| 包管理器成功 | 复验命中 → ok，跳过兜底 |
| 无包管理器 / 装失败 | 回落二进制兜底 |
| 下载失败（网络/限流） | emit err，detail 给出手动安装提示（含官方 release 链接） |
| 解压成功但 PATH 写入失败 | emit ok（失败不致命），detail 提示二进制位置 + 手动加 PATH 方法 |
| 不支持的架构 | emit err，提示手动安装 |

### 只读预览（`build_step_detail("rg")`）

展示"优先包管理器命令（mac brew / win winget+scoop），兜底从官方 release 下载到 `<bin 目录>`"，与实际执行命令保持一致。不执行任何子进程。

---

## 6. 风险与权衡

- **最大风险点：** PATH 写入是全新的侵入性操作，无项目先例。缓解：幂等 + nezha 标记 + 失败不致命 + 不用 setx。
- **包管理器依赖：** 无 brew/winget/scoop 的机器走兜底；兜底再失败则明确提示手动安装，不静默。
- **版本固定：** 需偶尔手动跟进 `RG_VERSION`，换取可复现与不被限流，符合项目"锁定依赖版本"的稳定性原则。
