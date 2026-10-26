# CloudCLI 在 Windows 上的全链路实测 · 记录

> **状态：待实测。** 本文档的骨架、操作指令与上游源码核实由 agent 完成；标 `⬜ 待填`
> 的格子需要一台能跑 `pnpm tauri dev` 的 Windows 真机，agent 跑不了（本机是
> macOS/aarch64，连 `cargo check --target x86_64-pc-windows-msvc` 都撞在
> `aws-lc-sys` 的 build script 上——它要 MSVC 工具链）。
>
> **在这些格子填上实际观测值之前，批次 4 不算交付完成**（Spec A §3.9 把 Windows
> 列为首发平台，§7.2 的四条未验证项是本批次点名要清掉的账）。

关联：`docs/superpowers/plans/2026-10-28-cloudcli-settings-batch4.md` Task 7 ·
Spec A §3.9 / §7.2 / §8 · `AGENTS.md` cloudcli 约束④⑥⑧⑨⑩⑪

---

## 前置状态

| 项 | 实际值 |
| --- | --- |
| Windows 版本 | ⬜ 待填（`winver` 或 `[System.Environment]::OSVersion`） |
| 架构 | ⬜ 待填（x64 / arm64——arm64 上 node-gyp 的工具链不同） |
| node | ⬜ 待填（`node -v`，灵妙要求 22+） |
| cloudcli | ⬜ 待填（`cloudcli --version`，或「未安装」） |
| VS Build Tools | ⬜ 待填（装没装 + 版本。决定 A/B 两组怎么跑） |
| 灵妙 | 本分支 `feat/cloudcli-settings-batch4` 的 `pnpm tauri dev` |

---

## Step 1 · winget / nvm-windows / scoop 的探测与调用

```powershell
where.exe winget; winget --version
where.exe nvm;    nvm version
where.exe scoop;  scoop --version
```

然后在灵妙里打开 设置 › CloudCLI，看卡片一（Node 环境）显示的「探测到的包管理器」。

**预期**：`detect_package_managers`（`env.rs:287`）在 `cfg!(windows)` 下只探
winget / scoop / nvm（nvm-windows），三者都走 `detect_path`，而 `detect_path` 在
Windows 上会按 `PATHEXT` 补扩展名（`platform/windows.rs:83-93`，已核实源码）。

| 工具 | `where.exe` 结果 | `--version` 结果 | 灵妙卡片上显示 | 执行一次安装命令的结果 |
| --- | --- | --- | --- | --- |
| winget | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 |
| nvm | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 |
| scoop | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 | ⬜ 待填 |

**预先想到的两处可能不符**（填表时特别留意）：

1. **`winget` 是 App Execution Alias**——`WindowsApps` 下的一个零字节 stub。
   `detect_path` 用 `candidate.exists()` 判定，stub 文件确实存在，所以**应该能探到**。
   但**执行它**需要那个目录在 PATH 里且 alias 已启用。
   **若探到了却跑不起来**：判据要从「文件存在」改成「`--version` 能返回」，
   即走 `probe_tool` 那条路而不是 `detect_path`。
2. **`nvm`（nvm-windows）的 `nvm install 22` 之后需要 `nvm use 22`**，而 `nvm use` 在
   Windows 上**要管理员权限**（它改的是一个 symlink）。
   **若实测确认**：`node_install_commands` 的 Windows nvm 分支要在命令里说明这一点，
   或把 winget 的优先级钉死（现在已经是 winget 优先，`install.rs:104`）。

⬜ 待填：上面两条各自是否成立

---

## Step 2 · 全局 npm 安装的 node-gyp + MSVC 工具链

这是 Spec A §3.9 点名的「安装失败头号来源」（`better-sqlite3` 要编译原生模块）。
**两组都要跑**，B 组是 §8「失败路径」明文要求的。

```powershell
# A 组：工具链就绪（装了 VS Build Tools）
npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli

# B 组：故意不装 MSVC（干净机器，或先卸掉 Build Tools）
# 同一条命令，观察它怎么失败、灵妙怎么降级
```

**判据是探测结果，不是退出码**（AGENTS.md 约束④：安装一律走内嵌 shell，灵妙拿不到
退出码；代价是判据改为「装上了版本号就会变」）：

| 组 | 命令耗时 | 装完点刷新后卡片二显示 | 第二层降级（诊断提示词）里有没有 Windows + 工具链缺失的上下文 |
| --- | --- | --- | --- |
| A（工具链就绪） | ⬜ 待填 | ⬜ 待填（预期：版本号） | —— |
| B（无 MSVC） | ⬜ 待填 | ⬜ 待填（预期：仍「未安装」） | ⬜ 待填（**贴提示词原文截取**） |

**诊断提示词要人工检查**（§8 明文）：`install.rs::diagnostic_prompt` 已经写了
「Windows 需要 node-gyp + MSVC 工具链」这句（`install.rs:230`），但它是**无条件**
写进去的——不是从实际报错里读出来的。实测时确认这句对 B 组的用户确实有用。

⬜ 待填：提示词里有没有带上 Windows 的实际版本号（`os_version` 来自 `plan_from_env`
的参数）。缺了就是个真缺口，要补。

---

## Step 3 · `~/.cloudcli/` 在 Windows 上的实际位置

```powershell
echo $env:USERPROFILE
dir "$env:USERPROFILE\.cloudcli"
type "$env:USERPROFILE\.cloudcli\local-server.json"
```

**预期**：`cloudcli_home()`（`service.rs:50`）用 `crate::platform::home_dir()`，
Windows 实现是 `USERPROFILE` → `HOMEDRIVE+HOMEPATH` 回退
（`platform/windows.rs:9-20`，已核实源码），所以应落在 `C:\Users\<name>\.cloudcli\`。

**要确认的是 CloudCLI 自己往哪写**——它是 node 程序，用的大概是 `os.homedir()`，
在 Windows 上同样返回 `USERPROFILE`。两边一致则无事；**不一致就是「服务起来了但面板
读不到 marker」**，表现为启动后一直转圈到 20 秒超时（`cloudcli_start_service:303`
的 deadline）。

| 项 | 实际值 |
| --- | --- |
| `$env:USERPROFILE` | ⬜ 待填 |
| `.cloudcli` 的实际路径 | ⬜ 待填 |
| `local-server.json` **完整内容** | ⬜ 待填 |
| 两边是否一致 | ⬜ 待填 |

marker 的字段里特别看 **`host` 是不是 `0.0.0.0`**——`binds_all_interfaces` 与局域网
地址都靠它（`service.rs`），Windows 上若是 `127.0.0.1` 则局域网访问那条功能不成立。

---

## Step 4 · WebView2 的 localStorage 注入时机（§7.2 最要紧的一条）

**这条直接决定批次 3 的自动登录在 Windows 上是否成立。**

已核实上游源码（`wry 0.54.3`）：

| 平台 | 实现 | `for_main_frame_only` |
| --- | --- | --- |
| macOS | `WKUserScript` + `AtDocumentStart`（`wkwebview/mod.rs:777-787`） | **支持**，作为参数传给 `initWithSource_injectionTime_forMainFrameOnly` |
| Windows | `ICoreWebView2::AddScriptToExecuteOnDocumentCreated`（`webview2/mod.rs:488-490, 1301-1310`） | **被丢弃**——wry 在 Windows 侧的 `add_script_to_execute_on_document_created` 根本不接收这个参数，循环里只传 `init_script.script` |

也就是说：**我们用的 `initialization_script`（`for_main_frame_only = true`）在 Windows
上实际等于 `initialization_script_for_all_frames`**，脚本会在**每个 iframe** 的文档
创建时也跑一遍。

**对 origin 守卫意味着什么——预期是守卫仍然成立**：守卫比的是
`window.location.origin`，而在 iframe 里 `window` 是那个 iframe 自己的 window，
`location.origin` 是 iframe 的 origin。第三方 iframe 的 origin 不等于 CloudCLI 的
origin，守卫不匹配，不注入。**同源 iframe** 会被注入——但同源 iframe 本来就能读父页面
的 localStorage，没有新增暴露。

**所以预期结论是「守卫在 Windows 上同样够用」，但这是推理，必须实测。**

| # | 步骤 | 观察什么 | 结果 |
| --- | --- | --- | --- |
| 1 | 点右栏入口打开 CloudCLI 窗口 | 是否**直接进主界面而不是登录页** | ⬜ 待填 |
| 2 | 按 F12 开 devtools | `localStorage.getItem('auth-token')` 是否有值 | ⬜ 待填 |
| 3 | 在页面里点一个外链导航到第三方站点 | devtools 里 `localStorage.getItem('auth-token')` **必须是 null** | ⬜ 待填 |
| 4 | **Windows 特有** | 在一个指向第三方地址的 iframe 上下文里查 `localStorage.getItem('auth-token')` —— **必须是 null** | ⬜ 待填 |

第 4 条的做法：找一个 CloudCLI 页面里带 iframe 的位置，或在 devtools 里临时
`document.body.appendChild(Object.assign(document.createElement('iframe'), {src:'https://example.com'}))`，
然后在 devtools 的 frame 选择器里切到那个 iframe 再查。

> **第 4 条有值就是真漏洞，立刻停下。** 补救方向（**不要直接实现，先报告**）：把守卫
> 从 `window.location.origin` 改成 `window.top === window && window.location.origin === ...`
> ——只在顶层文档注入。但那会让「同源 iframe 也拿不到」，而 CloudCLI 自己可能有同源
> iframe 依赖 token，所以要先确认它有没有。

### Windows 侧另外两条

| 项 | 已核实的源码事实 | 怎么验 | 结果 |
| --- | --- | --- | --- |
| `incognito(true)` 是否真生效 | WebView2 上走 `SetIsInPrivateModeEnabled`（`webview2/mod.rs:407`），但它**需要 `ICoreWebView2Environment10`**；拿不到那个接口时 wry 走 `else` 分支 `CreateCoreWebView2Controller`（`:409`）——**静默忽略 incognito** | 我们每次都注入，所以不能用「重开还登录着」当判据。改为：关掉灵妙 → 找到 WebView2 的 UserData 目录 → 看 Local Storage 的 leveldb 里有没有 `auth-token` | ⬜ 待填 |
| `WebviewWindowBuilder` 在 `async` 命令里（wry#583 的死锁） | 本来就按上游约束写了（`cloudcli_open_window` / `cloudcli_close_window` 都是 `async`） | Windows 真机是它第一次被真正验证。点入口不死锁即通过 | ⬜ 待填 |

---

## Step 5 · 批次 4 新增的部分在 Windows 上

本批次的多目标与 `pid_alive` 修复都要在这里过一遍。

| # | 步骤 | 观察什么 | 结果 |
| --- | --- | --- | --- |
| 1 | `cd src-tauri; cargo +stable test cloudcli::service` | Task 6 的三条（`a_pid_that_cannot_exist_is_not_alive` / `our_own_process_is_alive` / `a_marker_with_a_dead_pid_is_not_running`）**必须全绿**。这是它们唯一能在原生 Windows 上跑的地方 | ⬜ 待填 |
| 2 | 起服务 → 任务管理器里直接结束那个进程 → 回面板点刷新 | 是否显示「未运行」（旧实现会永久显示运行中并给一个停不掉的停止按钮） | ⬜ 待填 |
| 3 | 接上一条，点「启动服务」 | 是否真能起来（旧实现会因残留 marker 返回 `externalRunning`，**启动按钮永久失效**） | ⬜ 待填 |
| 4 | 走一遍「清空重置」 | 是否完成（旧实现 `wait_service_gone` 恒 false → **必然 `stopTimeout`**） | ⬜ 待填 |
| 5 | 登记一台远程机，先点本机入口再点远程入口 | 远程窗口是否直接进主界面（token 按 target 分区） | ⬜ 待填 |
| 6 | 同一条远程条目点两次入口 | 第二次是否聚焦已有窗口（label 是 id 的确定函数） | ⬜ 待填 |
| 7 | CloudCLI 窗口（本机或远程）点右上角 X | 是否**真关闭**而不是隐藏到托盘。`on_window_event` 的 Windows 分支按 `label == "main"` 守卫，非 main 走默认关闭 | ⬜ 待填 |
| 8 | 删掉一个正开着窗口的远程条目 | 那个窗口是否被关掉 | ⬜ 待填 |

第 2-4 条是 Task 6 的端到端验证：那三条在 macOS 上也绿（agent 修的 unix 分支缺陷），
但**它们覆盖的四个调用点的真实行为只有 Windows 能证**。

---

## Step 6 · §8 要求的其余真机项

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | 外部启动的服务（自己在终端 `cloudcli start`）在面板上是只读展示，停止按钮禁用且说明原因 | ⬜ 待填 |
| 2 | 手机在同一 Wi-Fi 下打开面板给出的局域网地址，能看到灵妙启动的任务 | ⬜ 待填 |
| 3 | `CLAUDE_CLI_PATH` 注入生效（由灵妙启动服务后，web 里能点动 claude） | ⬜ 待填 |

第 3 条的失败态很具体：不注入 `CLAUDE_CLI_PATH`（`service.rs::spawn_env`）时
「服务起来了但 web 里点不动 claude」——不报错，只是按钮没反应。

---

## 结论

⬜ 待填：

1. Windows 上哪些成立
2. 哪些不成立
3. 为此改了什么（**每个修复各自一个 commit**，提交信息指向本文档的对应小节；
   不要把修复混进本文档的 commit）
