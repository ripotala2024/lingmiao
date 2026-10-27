# 灵妙 — AGENTS.md

## 项目概述

灵妙是一款面向 AI 编程智能体（Claude Code、Codex、Happy）的桌面任务管理器，提供多项目工作区、实时终端输出、会话自动发现、权限感知执行、Git 集成和用量分析等核心功能。

**技术栈：** React 19 + TypeScript + Vite（前端） · Tauri 2 + Rust（桌面壳） · xterm.js（终端） · Shiki（语法高亮）

---

## 开发命令

```bash
pnpm dev            # 启动 Vite 开发服务器（端口 1420）
pnpm build          # tsc 类型检查 + Vite 打包
pnpm lint           # 运行 ESLint
pnpm test           # 运行 Vitest
pnpm tauri dev      # 启动完整桌面应用（自动启动开发服务器）
pnpm tauri build    # 构建生产环境桌面二进制包

./scripts/build-mac-arm.sh              # 本地打 mac-arm 调试包（删旧产物 → 打包 → 自检）
./scripts/build-mac-arm.sh --app-only   # 只出 .app，跳过 dmg
./scripts/build-mac-arm.sh --check-only # 只对现有产物跑自检
```

Rust 后端位于 `src-tauri/`，修改后需重启 `tauri dev`。

> `build-mac-arm.sh` 固化了四条交付前必检项，别绕过它直接 `pnpm tauri build`：
> ① 先删 `bundle/`（构建中途失败时留下的是上一轮残留，而 `.app` 的 mtime 不会提醒你，
> 于是在没有新改动的包上测半天）；② `RUSTUP_TOOLCHAIN=stable`（默认 nightly 会在
> `pathfinder_simd` 编译失败）；③ `CFBundleIdentifier` 必须仍是 `com.hanshutx.nezha`
> ——改了用户的 `~/.lingmiao` 数据会被当成另一个 App 的；④ `VERIFY_SYMBOLS="<命令名>"`
> 可确认新增的 Tauri 命令真进了二进制：`invoke_handler!` 漏注册**不报编译错**，
> 表现是运行时前端拿到「command not found」，而那要点进对应界面才看得到。

---

## 架构设计

### 前端（`src/`）

| 文件 | 职责 |
|------|------|
| `App.tsx` | 根组件；持有所有状态（projects、tasks、buffers）及 Tauri 事件监听器 |
| `types.ts` | TypeScript 接口的权威定义——修改数据结构时优先编辑此文件 |
| `styles/index.ts` + `styles/*` | 模块化 CSS-in-JS 样式入口；按 layout / panels / task / terminal / dialogs / common 拆分 |
| `App.css` | 仅用于暗色/亮色主题的 CSS 自定义属性 |
| `utils.ts` | UI 工具函数：路径缩短、localStorage 辅助方法 |
| `projectAvatar.ts` | 项目头像外观解析：16 色预设色板 key、自动缩写 / 配色的同屏去重、用户自定义（颜色 / emoji / 缩写）归一化；`hooks/useProjectAppearance.tsx` 在 App 根部按全量 projects 解析一次供各处 `ProjectAvatar` 读取 |

**组件树（简化版）：**
```
ErrorBoundary  (全局兜底)
└── App  (+ Toast 全局提示层)
    ├── WelcomePage              — 项目选择页（含 Timeline 视图入口）
    │   └── TimelineView         — 跨项目任务时间线（今天 / 昨天 / 更早，按项目二级分组）
    └── ProjectPage              (头部含 NotificationBell / UsagePopover)
        ├── ProjectRail          — 左侧导航栏（项目切换器）
        ├── TaskPanel            — 任务列表侧边栏
        │   ├── BranchBar        — Git 分支切换 / 创建
        │   ├── TaskList → TaskListItem
        │   └── SidebarFooterActions → AppSettingsDialog
        ├── NewTaskView          — 任务创建视图
        │   ├── PromptEditor
        │   ├── MentionPopover
        │   ├── ImageAttachments / TextAttachments
        │   └── AgentPermSelector
        ├── TodoTaskView         — Todo 任务编辑 / 启动视图
        ├── RunningView          — 运行中任务头部（恢复、取消、worktree 信息）
        │   └── TerminalView     — xterm.js 封装组件
        ├── SessionView          — 会话消息查看器（JSONL 回放）
        ├── ShellTerminalPanel   — 嵌入式交互 Shell 终端
        ├── SettingsDialog       — 项目级设置（config.toml 编辑器 + 智能体配置）
        ├── RightToolbar         — 右侧面板与 Shell 的开关入口
        │   └── CloudCliLaunchButton  — CloudCLI 入口（开独立窗口，不切右栏面板）
        └── 右侧面板（同时只有一个处于激活状态）：
            ├── FileExplorer → FileViewer → ImagePreviewPane
            ├── GitChanges → GitDiffViewer     — 暂存/未暂存变更、提交 UI
            ├── GitHistory → GitDiffViewer     — 提交日志、提交差异查看器
            └── SkillStorePanel → SkillStoreRow — 技能商店（按项目安装/卸载 skill）
```

> **复用小组件**（被多处引用）：`StatusIcon` / `IconButton` / `ProjectAvatar`。
>
> **已拆出的子目录**（`src/components/<dir>/`）：`app-settings/`（内含 `cloudcli/`）· `task-panel/` · `new-task/` · `file-explorer/` · `file-viewer/` · `git-diff/` · `git-view/` · `skill-hub/` · `project-rail/` · `cloudcli-entry/`——这些目录里是已经从主组件拆出来的子部件，新增功能优先继续往这些子目录加，不要回灌到根目录大文件里。
>
> **CloudCLI 设置面板**（`app-settings/cloudcli/`）：`CloudCliPanel` 编排七卡片 + `NodeCard`（Node 环境四态）+ `InstallCard`（安装/更新）+ `ServiceCard`（服务状态与启停）+ `AccountCard`（账号四动作）+ `NameSyncCard`（把灵妙任务名一键写到对方会话）+ `OpenModeCard`（打开方式开关 + §5.8「这个页面是可写的」说明）+ `RemoteCard`（远程服务器列表 + 增删改 + 探测结果 + 「这些动作对远程不可用」说明）+ `RemoteForm`（单条目表单）+ `DegradeActions`（§3.5 三层降级共用）+ `CredentialForm`（手填与注册共用）+ `types.ts`（纯判定：`nodeCardState` / `canAutoInstallNode` / `installCardState` / `cloudcliUpdateAvailable` / `canStopService` / `accountActionAvailability` / `generateStrongPassword`）+ `remoteState.ts`（纯判定：`remoteFormErrorKey` / `remoteStatusLabelKey` / `canOpenRemote`）+ `nameSync.ts`（纯判定：`describeNameSyncReport` / `nameSyncFailed`——**挑哪些任务该同步的逻辑在 Rust 侧**，见 `names.rs` 与约束⑱）。入口受 `featureFlags.ts::CLOUDCLI_ENABLED` 门控（当前 `true`，门控点有两处：`AppSettingsDialog.tsx::visibleNavItems` 与 `RightToolbar.tsx`）。
>
> **`RemoteForm` 不与 `CredentialForm` 合并**：后者的两个模式（手填 / 注册）共享「同一台机器的同一个账号」这个语境，`baseUrl` 的占位符写着「留空则跟随正在运行的服务」。远程表单多一个必填的名字、`baseUrl` 必填且不允许留空（没有「正在运行的服务」可跟随），提交后还要触发 health 探测。合并会在 `CredentialForm` 里塞进第三个 mode 和两处 `mode === "remote"` 的条件字段，而那个组件正是为了「避免两处各写一遍提交禁用条件」才抽出来的。
>
> **`canOpenRemote` 由卡片与右栏菜单共用，不各自推导**（`launchState.ts` import `remoteState.ts`，这是两个目录之间唯一的跨目录依赖，方向与既有的 `launchState → cloudcli/types` 一致）——两处都要回答「这台机器现在能不能打开」，各写一遍的后果是其中一处漏了 `probing` 态，那时点下去会用一个还没探到的地址去建窗口。「探测中」与「离线」**不许合并成一个灰态**：合并的话用户在慢网络下会看到「离线」然后跳成「在线」，于是不再信这个指示器。
>
> **每张卡片都要有自己的错误行**（`s.hooksPanelErrorRow`，`AccountCard` / `RemoteCard` 同形状）——后端为失败路径专门产出了 i18n key（`webview.rs` 冒泡 `launch_token_for` 的错误，`auth.rs` 分类成 `badCredentials` / `unreachable`），`void invoke(...)` 会把它丢掉，而用户看到的是「点了什么都没发生」，与成功无法区分。右栏入口会 toast 同一个错误，所以同一个失败在一处有说法、在另一处静默，更让人困惑。**保存失败时表单保持打开**（关掉用户就得从头再填）。
>
> **「撤销访问」类的收尾动作不许挂在主操作成功之后**——删远程条目时 `cloudcli_close_window` 必须在 `finally` 里跑，不能 `await delete` 之后才调：删除失败（磁盘满、权限）时 `await` 抛出会让关窗口永不执行，而用户按的是「确认删除」，于是既没看到失败、又留着一个持有 7 天 JWT 的窗口活着。两件事的目标都是「别再让那个页面用着这份凭据」，不该互相依赖（`cloudcli_close_window` 本身幂等）。
>
> **带 `entry` prop 的表单组件必须给 `key`**（`key={editing?.id ?? "new"}`）——`useState(entry?.x)` 只在挂载时播种，换条目时不换 key 会让表单继续显示上一条的值而提交带**新条目的 id**，于是新条目被整体覆盖成旧条目的字段；空密码还会走「沿用原密码」分支，结果是一组用户从没输入过的凭据配对。不报错、不变红，只是列表里两行指向同一台机器。
>
> **列表类命令的返回值要验形状，不只是 catch**（`Array.isArray`）——`cloudcli_list_remotes` 返回非数组时 `.map` 的 TypeError 会被 `ErrorBoundary` 吃成整页空白：卡片那侧炸掉的是 node / 安装 / 服务 / 账号四张卡片，入口那侧炸掉的是整个项目页，而根因只是远程列表读不到。两处各有一条测试钉住。
>
> **右栏入口单独一个目录**（`src/components/cloudcli-entry/`：`CloudCliLaunchButton` + `launchState.ts` 的纯判定）——它挂在右栏、与设置对话框无关（面板可能根本没打开过），两者的渲染时机、可见性条件、测试夹具都不同。入口的判据（服务在不在 + 凭据配没配）与面板卡片的判据（能不能停服务 / 能不能注册）也不是同一组事实，所以**不并进 `app-settings/cloudcli/types.ts`**。
>
> **入口按钮必须有 `visible` 守卫**（`ProjectPage` 透传自己的 `visible`）——`App.tsx` 对 `mountedProjects` 逐个常驻挂载、用 CSS 切显隐，`ProjectPage` 并不卸载，少这道守卫就是 N 个项目各一份探测打同一个本机服务。探测时机是「`visible` 变 true 时探一次 + 监听 `APP_SETTINGS_CHANGED_EVENT`」，**不轮询**：过时状态的代价是点一下得到一个 toast，轮询的代价是 N 份定时器。
>
> **右栏默认平铺（有几台服务器几个按钮），只在超限时才收回菜单**（`shouldShowMenu` 是唯一判据，`shouldInlineTargets` 恒为它的反面）——曾是单个云朵 + 气泡菜单，但那让最频繁的「开本机」从一次点击变成两次。平铺有上限（`MAX_INLINE_TARGETS`）：右栏是 `overflow: hidden` 的 44px 固定宽度条，下面排着搜索与设置按钮，登记十台会把设置按钮**裁掉**（不是挤一点），而设置正是删掉多余远程机的唯一入口——用户会被锁在自己造出来的状态里。**两个判据必须互为反面**，各自漂移的后果是「既不平铺也不弹菜单」，入口整个从右栏消失。
>
> **平铺时本机用 `Laptop`、远程用 `Cloud` + 序号角标**（`LaunchTargetItem.kind` / `ordinal`，本机 `ordinal` 为 null）——并排后全用云朵就只能靠数字区分，而本机不该是「第 0 台远程」。`kind` 不许用 `target === "local"` 现场判断：那个字符串同时是后端的协议值，拿它当渲染分支依据会让「换一个协议值」连带改掉图标。角标 `pointer-events: none`，否则按钮右下角有一块点不动的死区。
>
> **平铺的按钮不 `disabled`，点击时 toast 原因**（`handleOpen` 开头判 `blockedKey`）——44px 宽的工具条放不下可见的原因文案，而禁用按钮的 `title` 多数浏览器不触发（鼠标事件被吞）。禁用 + 无文案就是「点了什么都没发生」，与成功无法区分，与「每张卡片都要有自己的错误行」同一条原则。
>
> **探测态随项带出**（`LaunchTargetItem.probe`，渲染成 `data-probe`），不让组件从 `blockedKey` 反推——后者只有「有/无」两种信息量，反推必然把 `probing` 与 `offline` 合并成一个灰态，那正是上面明令禁止的合并。
>
> **卡片顺序即依赖顺序**（node → 安装 → 服务 → 账号）：没 node 装不了 cloudcli，没 cloudcli 起不了服务，服务不跑配不了账号。顺序错了用户会从最下面开始试、一路撞禁用按钮。**远程卡片不依赖前面任何一张**（既不需要本机 node、也不需要本机服务），放最后是因为它是「另一台机器的事」——混在本机卡片中间会让人以为前面那些对它也适用。
>
> **「没装」「版本不够」「探测失败」是三种状态，不许合并**（`ToolProbe` 的三态：路径空 → 没装；有路径无版本 → 探测失败；有版本但不达标 → 版本不够）。`nodeCardState` 的判定顺序先 `probeFailed` 再 `missing` 再 `nodeSatisfied`，反了会把「读不出版本」吃进「版本不够」。
>
> **「node 版本不够」绝不提供自动切换**（`canAutoInstallNode` 只在 `missing` 态为 true，`DegradeActions` 另有 `copyOnly` prop 把会执行的按钮整组关掉）——nvm 切版本会让当前版本下的全局包（codex / bun / claude-mem worker / cloudcli 自己）集体从 PATH 消失，这是难以撤销的连带伤害，不该由「装 CloudCLI」触发。
>
> **诊断提示词走剪贴板，不送进 shell**：`ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")` 写 PTY 不做转义，多行 markdown 会被逐行当命令执行，其中的反引号还会触发命令替换。安装命令（单行）才走 `OPEN_AGENT_UPGRADE_EVENT`。
>
> **`OPEN_AGENT_UPGRADE_EVENT` / `OPEN_HAPPY_LOGIN_EVENT` 这条通路的两端统一在 `app-settings/shellCommandEvent.ts`**（claude/codex 升级、happy 登录、CloudCLI 安装共用），组件不许自己 `addEventListener` / `dispatchEvent`——`src/test/shell-command-wiring.test.ts` 全量扫源码钉这条。
>
> 曾有两个缺陷，都因为接收方 `ProjectPage` 为**每个**打开过的项目常驻挂载（`App.tsx` 的 `mountedProjects.map`，用 `visible` prop 切 CSS 显隐，并不卸载）：① 冷启动后没打开过任何项目时 `mountedProjectIds` 是空数组，一个接收方都没有，派发出去无人执行、完全静默，而项目选择页自己有设置入口；② 监听器每个实例各挂一个且回调无 `visible` 判断，开多个项目时命令在每个终端各跑一遍（`npm install -g` 抢同一个全局目录）。**不是**「与 `WelcomePage` 互斥渲染」——WelcomePage 只是上层 layer，ProjectPage 并不卸载。
>
> 现在 ① 由接收端注册表解决（`useShellCommandReceiverAvailable`：没有可见接收端时按钮禁用 + `shellCommand.needsOpenProject` 说明原因，而不是派发出去等一个不会来的结果），② 由接收端只在 `enabled: visible` 时监听解决。**注册表要用 `useSyncExternalStore` 读**——消费者（设置面板的按钮）是接收端的后代，子 effect 先跑，自己写的 `useEffect` + `useState` 版本会在那个窗口里读到过期值。**禁用按钮的 `title` 多数浏览器不触发**（鼠标事件被吞），所以原因必须另给一行可见文案。

状态从 `App.tsx` 通过 props 向下传递；异步更新通过 Tauri 通道/事件向上传递：
- **agent 任务输出** — 通过 `tauri::ipc::Channel<String>`（前端 `new Channel<string>()`）由 `run_task` / `resume_task` 的 `onOutput` 参数传入，绕过事件总线的全局广播，直投 `useTerminalManager` 的批量写入流程
- `task-status` — `{ task_id, status }` 任务生命周期状态变更
- `task-session` — `{ task_id, session_id, session_path }` 会话发现
- `shell-output` — `{ shell_id, data }` 嵌入式 Shell 的 PTY 字节流（仍走 emit 事件）

### 后端（`src-tauri/src/`）

`lib.rs` 是精简的入口点，负责注册所有模块和 Tauri 命令处理列表。业务逻辑拆分到各专职模块（下表命令仅为**代表入口**，完整清单以 `lib.rs::invoke_handler!` 为准）：

| 模块 | 职责 |
|--------|---------------|
| `pty.rs` | 任务 / Shell 的 PTY 创建/读写、生命周期（`run_task` / `resume_task` / `cancel_task` / `complete_task` / `hand_off_task` / `send_input` / `resize_pty` / `open_shell` / `kill_shell` / `reset_task_process` / `get_active_task_ids`）。`cancel_task` 与 `hand_off_task` 共用 `release_task_process` + `release_plan(ReleaseKind)`——**终止路径不得先摘 pty reader 再发信号**，见下方「终止信号与 PTY 消费」 |
| `session.rs` | Claude & Codex & Happy 的会话文件监听；终端输出兜底提取；`read_session_messages` / `export_session_markdown` |
| `cloudcli/` | CloudCLI 集成，分九个文件：<br>· `mod.rs` — 会话驱动权切换（`cloudcli_config_status` / `cloudcli_save_config` / `cloudcli_handoff_eligibility` / `cloudcli_hand_off_session` / `cloudcli_hand_back_session`）+ 账号与凭据（`cloudcli_auth_status` / `cloudcli_register` / `cloudcli_verify_and_save_credentials` / `cloudcli_create_api_key` / `cloudcli_reset`）+ **token 缓存按 target 分区**（`token_key` / `TOKEN_CACHE` / `launch_token_for` / `invalidate_token`）+ 配置 schema（`CloudCliConfig.remotes` / `write_config_at` / `load_config_raw` / `config_after_local_reset` / `config_with_local_credentials`）<br>· `auth.rs` — 错误码分类、响应解析、备份路径等纯判定<br>· `service.rs` — 本机服务发现与启停（`cloudcli_service_status` / `cloudcli_start_service` / `cloudcli_stop_service`）<br>· `env.rs` — 环境探测（`cloudcli_env_status`）：node / cloudcli 的路径与版本、是否满足 node 22+、包管理器可用性；含版本串解析与版本比较的纯函数<br>· `install.rs` — 安装决策（`cloudcli_install_plan`）：按平台与包管理器给命令、拼诊断提示词。**全是纯函数，不 spawn**<br>· `jwt.rs` — JWT `exp` 的本地解析与过期判定（`token_expires_at` / `token_usable`）。**全是纯函数，不发请求、不验签**<br>· `remotes.rs` — 远程条目的 CRUD 与 `GET /health` 探测（`cloudcli_list_remotes` / `cloudcli_save_remote` / `cloudcli_delete_remote` / `cloudcli_remote_health`）。地址校验（`normalize_remote_address`）、id 生成（`new_remote_id`）、health 解析（`parse_health`）、条目归并（`upsert_remote`）全是纯函数，命令只做编排<br>· `names.rs` — 把灵妙任务名写到对方会话（`cloudcli_sync_session_names`，`PUT /api/providers/sessions/:id` + `{summary}`）。待同步列表的收集（`collect_from_disk` / `items_from_tasks_json`）、入参归一与去重（`plan_sync` / `truncate_summary`）、状态分类（`classify_rename_status`）全是纯函数<br>· `webview.rs` — webview 入口（`cloudcli_open_window` / `cloudcli_close_window`）：打开目标解析（`parse_target` / `window_label` / `resolve_launch`，同源对的唯一产地）、注入脚本构造（`injection_script`）。判断全在纯函数里，命令只做编排<br><br>**响应有两种形状，不能混**：`/api/providers/*` 包 `{success, data}` 信封，`/api/auth/*` 与 `/api/settings/*` 直出。登录字段名必须是 `username`（填 email 值也认，字段名用 `email` 会失败）。凭据存 `~/.lingmiao/cloudcli.json`（0600），JWT 仅内存缓存。<br>**十八条不可回退的约束**：① `cloudcli_auth_status` / `cloudcli_service_status` / `cloudcli_env_status` 对「服务不可达」「工具没装」返回降级状态而非 `Err`——对账与面板探测都在服务常态不开的前提下跑；② 凭据必须 login 校验成功才写盘（`login_authorizes_persist`），服务不可达同样不授权；③ 只停自己起的服务（`owned_by_us`，判定存 `Child` 句柄而非裸 pid 以排除 pid 复用），且 `running` 要求 marker 里的 pid 活着。启动服务必须注入 `CLAUDE_CLI_PATH`（`spawn_env`），不注入的失败态是「服务起来了但 web 里点不动 claude」；④ **安装动作一律走内嵌 shell，禁止在 Rust 里 spawn**——`npm install -g` 要 sudo 而 Rust spawn 的 stdin 是 `null`（密码提示无处输入，表现为永久卡住而不是报错），nvm 是 shell function 调不到，10 分钟编译需要实时输出。代价是拿不到退出码，判据改为探测结果（装上了版本号就会变）；⑤ **CloudCLI 只从灵妙私有 OSS 装，绝不从 npm registry 装**（`install.rs::CLOUDCLI_OSS_BASE`，安装与更新同一条命令 `npm install -g <OSS>/cloudcli-latest.tgz`）——npm 上的 `@cloudcli-ai/cloudcli` 是上游 siteboon/claudecodeui 的官版，与灵妙分支**同名不同物**，灵妙需要的会话接管能力只在私有分支里。误装官版**不报错**：`cloudcli --version` 照样输出、服务照样起、面板照样显示「已安装」，只有接管功能静默缺失，而它的失败表现是「CloudCLI 上看不到可接管的会话」，极难归因到装错源。私有版产地是 `../claudecodeui`（同名 package.json），发布流程是那边的 `release.sh` + `.release-artifacts/versions.json`。`@latest` 后缀不许加——那只对 registry 包名有意义，跟在 tgz URL 后面会被 npm 当成路径的一部分而 404。`--registry` 同理去掉（镜像源对直接给的 tgz URL 无效）。诊断提示词里也必须带 OSS 地址与「四段版本号」判据，否则 claude 会自己去 npm 装官版；<br>**版本比较比全部四段**（`needs_update` / 前端 `cloudcliUpdateAvailable`）——latest 从 OSS `versions.json` 的 `latest` 字段读（`app_settings::latest_version_source`，注意字段名是 `latest` 不是 npm 那套的 `version`），所以两边都是四段。**曾经只比前三段**（照上游 `isNewerVersion` 的 `partIndex < 3`），那个写法的前提是「latest 来自 npm、是三段而本机四段，第四段无从比较」——前提已随私有源一并消失，继续只比三段会让 `1.37.5.4` → `1.37.5.5` 静默判为无更新，而灵妙分支的日常迭代恰好都落在第四段上，等于更新提示永不出现。`cloudcli` 不在 `agent_npm_package` 里是刻意的：留在那里会让它继续查到官版的三段版本号，那个号永远比本机四段「旧」。两份实现的测试**共用** `src/components/app-settings/cloudcli/version-cases.json`（Rust 走 `include_str!`），各抄一份的话改坏一侧不会被发现。版本解析只取 stdout 并按行挑（`cloudcli --version` 往 stderr 喷 dotenv 的 ENOENT），从行首截数字段以接受 prerelease，但**锚定行首不可去**——否则 `127.0.0.1` 会被当成版本、major 127 过门禁；<br>⑥ **`brew install node@N` 必须跟 `brew link --overwrite --force node@N`**——`node@N` 是 keg-only，不 link 则 node 永远不在 PATH 上，而「node 不达标 → CloudCLI 安装按钮禁用」会把用户锁死；<br>⑦ **环境探测与安装计划必须是同一个命令**（`cloudcli_env_and_plan`）——计划是探测结果的纯函数，分开会让每次刷新探两遍，而「工具没装」时每次 miss 要多付一次交互登录 shell（实测四次 4.3s）。兜底探测用 `which -p` 不用 `command -v`（后者会把 nvm 的 lazy-load shell function 按名字返回，使兜底对它的目标场景失效）。<br>⑧ **注入脚本必须有 origin 守卫**（`injection_script`）——`initialization_script` 不是「只在首次导航跑一次」，macOS 侧 wry 用 `WKUserScript` + `AtDocumentStart`，**每一次顶层文档创建都会跑**。没守卫就是把一个 7 天有效、能读写整机会话历史的 JWT 送给用户在 CloudCLI 页面里点开的任意站点。守卫必须比对**完整 origin**（不是 hostname、不是前缀）且在 `setItem` **之前**；`origin` 与 `token` 一律 `serde_json` 转义后插入；<br>⑨ **打开的 URL 与注入的 origin 必须由同一次解析得出**（`resolve_launch` 返回 `(url, origin)` 对，`url` 从 `Url` 回取而非带出入参）——`localhost` 与 `127.0.0.1` 的 localStorage 不互通，而本机两个来源恰好一个用前者（marker 的 `url`）一个用后者（`DEFAULT_BASE_URL`）。错配的表现**不是报错**，是「点了入口、弹出窗口、停在登录页」，而面板上刚写着「账号已连接」。地址来源须与 `cloudcli_auth_status` 统一走 `resolve_base_url`；<br>⑩ **CloudCLI 窗口在 Rust 侧建，不加 webview capability**——`capabilities/default.json` 的 `windows` 是 `["main"]`，label 为 `cloudcli-local` 使那个远程页面调不到灵妙的任何命令，**这是隔离而非遗漏**。Rust 侧 `WebviewWindowBuilder` 不经 IPC authority，本来就不需要权限；加了反而把隔离打开。建窗命令必须是 `async`（Windows 上同步命令里建窗口会死锁，wry#583），`build()` 的 `Err` 必须重新包装成 i18n key（原错误可能带着注入脚本片段，而脚本里有 token）；<br>⑪ **`on_window_event` 对所有窗口生效**（`lib.rs`）——主窗口的 hide-on-close 分支必须按 `window.label() == "main"` 守卫，否则 CloudCLI 窗口点红灯变成隐藏，进程里留着一个持有 token 的 webview，而托盘「显示灵妙」与 Dock Reopen 都只认 `main`、找不回来。<br>⑫ **`TOKEN_CACHE` 必须按 `(base_url, username)` 分区**（`token_key` 是键的唯一产地，读写两侧都走它）——本机与远程机的 JWT secret 各自生成，两边的 token 都是合法的 7 天 JWT，所以 `token_usable` 对两者都返回 true。单值缓存会把本机 token 注入远程页面，表现**不是报错**而是「远程显示在线、点开停在登录页」，而卡片上刚写着「凭据已校验」。键里必须有 username（同机换账号时 base_url 不变而 token 该作废），且 **username 不许归一化大小写**（CloudCLI 按原串查库）；`base_url` 要去尾斜杠（否则同一台机器算两个 target，每次点击多一次登录往返）。作废只移除那一个键，不清空整表；<br>⑬ **远程条目的 origin 必须是那台机器自己的，且仍只由 `resolve_launch` 产出**——不许自己拼 `scheme://host:port`：`Url::origin().ascii_serialization()` 对 https 默认端口**不输出 443**，而页面里 `window.location.origin` 也不输出，拼进去就使守卫永不匹配、脚本一次也不执行、自动登录静默失效。远程地址由用户手填，比 marker 文件更容易是垃圾，所以 `normalize_remote_address` 在**保存时**就拒绝（无 scheme / 非 http(s) / 空 host / 全角冒号），而不是存下来等点击时才失败。**不要把 `resolve_launch` 搬来复用**——那个函数的职责是产出同源对，这里要的是归一化后存盘的地址串，让保存路径依赖打开路径的返回类型会使改任一边都要动另一边；<br>⑭ **窗口 label 是条目 id 的确定函数，且永不产出 `main`**（`window_label`，远程前缀 `cloudcli-remote-`）——label 决定「已存在则聚焦不重建」的查重，掺进时间戳/随机值就永远查不到自己，用用户填的名字则改名后找不回窗口、重名时两台机器共用一个窗口。撞 label **不报错**，表现是「点第二台只把第一台的窗口拉到前面」。id 由我们生成（`new_remote_id`）而非用户填的名字。`capabilities/default.json` 的 `windows: ["main"]` 是白名单，新 label 自动在外——**隔离对任何新 label 都成立，不需要改配置**。**删条目必须连带 `cloudcli_close_window`**：窗口里是一个持有 token 的 webview 而凭据刚被删掉；<br>⑮ **`pid_alive` 必须真查进程，两个平台都是**——Windows 走 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) + GetExitCodeProcess`（恒 true 会让启动按钮永久 `externalRunning`、清空重置必然 `stopTimeout`，`STILL_ACTIVE`=259 的误判窗口已知且只代价一轮轮询）；unix 侧 `kill(pid, 0)` **必须先挡住非正 pid**（0 = 本进程组，-1 = 所有有权限的进程，`u32::MAX as i32` 恰是 -1，会把不存在的 pid 判成存活），而 marker 的 pid 来自一个我们不写的 json；<br>⑯ **WebView2 丢弃 `for_main_frame_only`**（已核实 wry 0.54.3 的 Windows 侧实现）——`initialization_script` 在 Windows 上实际注入**每个 iframe**，origin 守卫是唯一防线（iframe 的 `window.location.origin` 是它自己的 origin，所以预期仍成立，但这是推理）；`incognito(true)` 在 WebView2 上需要 `ICoreWebView2Environment10`，拿不到就**静默忽略**、token 会落进 UserData 目录；<br>⑰ **远程条目保存不做 login 校验，是对②的有意偏离**——②的前提是「服务就在本机、现在就能校验」，而远程机是「在家填好、到公司再连」的用法，要求校验成功才允许保存等于远程机没开机时填不进去。补偿是保存后探一次 health 并显示结果。远程探测超时取 **4 秒**而非 `REQUEST_TIMEOUT` 的 10 秒（关机的远程机 × N 台 = 用户盯着转圈 10N 秒），且探测**并行**、**永不因不可达而 `Err`**；<br>⑱ **会话名同步只认 `claudeSessionId`，且走 REST 不写对方的库**（`names.rs`）——两边的 sessionId 对得上是因为**磁盘扫出来的 claude 会话 `session_id == provider_session_id`**（实测 24250 条里 24242 条如此），而灵妙的任务全属这一类；只有 CloudCLI 网页新建的会话才分叉，那些灵妙里没有对应任务。codex 任务的 `codexSessionId` 在对方库里是另一个 provider 的行，拿它去 PUT 会把灵妙的名字写到一个无关的会话上而**不报错**。不直接写 `~/.cloudcli/auth.db`：better-sqlite3 并发写有锁风险，且绕过服务不触发它的缓存失效与 WS 广播。<br>**写进去不会被下一轮扫描覆盖**是回填能成立的前提——`claude-session-synchronizer.provider.ts` 在 `custom_name` 非空且 ≠ `'Untitled Claude Session'` 时沿用不再读 transcript；`updateSessionCustomName` 只改 `custom_name` 不动 `updated_at`，所以回填八百条不打乱对方按 `updated_at desc` 的排序。<br>**404 是跳过不是失败**（会话文件已清理，或它的 watcher 6 秒轮询还没跑到），算成失败会让正常回填显示成几十条出错；反过来**服务不可达必须算失败并立刻中止整轮**——静默跳过会显示「同步完成，0 条」，与「全都已一致」无法区分，而继续发剩下的只是让用户多等 N × 10 秒超时。<br>**待同步列表在 Rust 侧扫盘**（`collect_from_disk`），不从前端传 `tasks`：前端的 `tasks` 只含已加载项目的任务，冷启动后是空数组而磁盘上有八百条。扫盘**不复用 `storage::load_project_tasks`**——那个函数对损坏文件会挪到 `tasks.json.corrupt-<ts>`，而同步名字是只读的附带动作，不该因某个项目的文件坏了就动用户数据或中止其余项目。**任务名按字符截断不按字节**（上限 500，CloudCLI 超限返回 400）：中文一字 3 字节，按字节截会切在 UTF-8 序列中间，`&s[..500]` 对那种位置是 panic。<br>注册命令须以 `cloudcli::service::*` / `cloudcli::env::*` / `cloudcli::install::*` / `cloudcli::webview::*` / `cloudcli::remotes::*` 完整路径注册——`#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走 |
| `happy.rs` | happy daemon 本地 HTTP 只读代理（`happy_available`、`happy_daemon_status`、`happy_daemon_ensure`、`happy_list_remote_sessions`、`happy_stop_remote_session`）；登录态查询/登出（`happy_auth_status`、`happy_auth_logout`） |
| `storage.rs` | 基于文件的持久化（`load_projects` / `save_projects` / `load_project_tasks` / `save_project_tasks`） |
| `fs.rs` | 文件系统命令（`read_dir_entries` / `read_file_content` / `read_image_preview` / `write_file_content` / `create_file` / `create_directory` / `delete_path` / `list_project_files` / `search_project_files` / `open_in_system_file_manager`），gitignore 标灰走进程内 `ignore` crate 匹配 |
| `fs_watcher.rs` | 文件树的 fs 事件监听（`watch_dir` / `unwatch_dir`）：按「项目根 + 可见展开目录」挂**非递归** watch，防抖合并后按目录 emit `fs-changed`；watcher 不可用时前端回退固定间隔轮询。**禁止改成对项目根递归 watch**——Linux inotify 会给 node_modules 数万子目录各挂一个 watch 撞 `max_user_watches` 上限 |
| `git.rs` | 完整 Git 集成：状态 / 分支 / 日志 / 差异 / 暂存 / 提交 / 推送 / 拉取 / `generate_commit_message`，以及 worktree 系列（`create_task_worktree` / `merge_task_worktree` / `remove_task_worktree` / `worktree_diff_stats`） |
| `analytics.rs` | 解析会话 JSONL 获取 token / 工具调用指标（`read_session_metrics`，供 RunningView 轮询） |
| `config.rs` | 项目级 `.lingmiao/config.toml` 管理（`init_project_config` / `read_project_config` / `write_project_config` / `read_agent_config_file` / `write_agent_config_file` / `get_agent_config_file_path`） |
| `app_settings.rs` | 应用级智能体路径、版本、UI 偏好（`load_app_settings` / `save_app_settings` / `save_agent_paths` / `save_send_shortcut` / `save_shift_enter_newline` / `save_claude_force_default_tui` / `save_terminal_scrollback` / `save_cloudcli_open_in_webview` / `detect_agent_paths` / `detect_agent_versions_for_settings` / `get_system_fonts`） |
| `hooks.rs` + `lingmiao-hook.mjs` | Claude Code / Codex 的 hook 集成（能力探测、注入、事件回传、`regenerate_claude_settings`） |
| `event_watcher.rs` | 监听 `~/.lingmiao/events/<taskId>/events.jsonl`，把 hook 事件回投到前端 |
| `notification.rs` | 系统通知发送（任务状态 / attention） |
| `agent_assist.rs` | 智能体辅助调用：headless 命令生成任务名、commit message 等 |
| `subprocess.rs` | 子进程通用封装（带超时 / kill_on_drop） |
| `usage.rs` | 用量统计（token / 调用次数聚合） |
| `skills.rs` | Skill 注册表读取（`~/.claude/skills/` 等） |
| `platform/` | 平台相关辅助（macOS 全屏退出、Windows hook 兼容等） |

核心结构体：`TaskManager` 由 Tauri 托管状态持有，内部使用 `parking_lot::Mutex` 管理 PTY 主端、写入器、子进程句柄、会话映射及已认领的会话路径。

**权限模式 → CLI 标志映射：**

| 模式 | Claude Code (`build_claude_cmd`) | Codex (`build_codex_cmd`) |
|------|----------------------------------|---------------------------|
| `ask` | `--permission-mode default` | （默认，无额外标志） |
| `auto_edit` | `--permission-mode acceptEdits` | `--sandbox workspace-write -a on-request` |
| `full_access` | `--dangerously-skip-permissions` | `--dangerously-bypass-approvals-and-sandbox` |

### Happy 类型（第三种 agent）

> **⚠️ 状态：自 2026-10-22 起入口暂时下线。** 开关为 `src/featureFlags.ts` 的 `HAPPY_ENABLED`（当前 `false`），门控三处用户入口：新任务 agent 选择器（`new-task/AgentPermSelector.tsx::visibleAgents`）、设置对话框 Happy 面板导航（`AppSettingsDialog.tsx::visibleNavItems`）、右栏 Happy 会话面板（`RightToolbar.tsx` + `ProjectPage.tsx`）。
>
> 代码、`lib.rs` 注册的全部 happy 命令、`pty.rs` / `session.rs` 的 happy 分支、i18n 文案与测试**全部保留**；存量 happy 任务的 resume / 会话回放 / 浏览器打开照旧可用。
>
> **恢复清单（只有两处）**：① `HAPPY_ENABLED` 改 `true`；② 放回 `src-tauri/src/lingmiao_init.rs::NPM_PACKAGES` 里被注释的 `"happy"`。
>
> 以下技术说明保持有效，供恢复时参考。

happy 包装 claude（透传所有 claude flag）。本地任务直 spawn `happy` PTY，进程自连 backend → web/app 可见。
- 权限映射：ask→`--permission-mode default`，auto_edit→`acceptEdits`，full_access→`--yolo`（happy 自己的 sugar，非 claude 的 `--dangerously-skip-permissions`）。
- 会话发现：解析 `~/.happy/logs/*.log` 的 SessionStart hook 行（不走 hook 注入/`/status`，happy 会拦截两者）。比较 cwd 时两边都做 `canonicalize` 归一化（macOS `/tmp`→`/private/tmp`）。
- resume：`happy resume <happySessionId>`（happy 自己的 cuid，非 hook 行里的 claude session uuid）。会话回放仍用 hook 行的 `transcript_path`（claude 的 `.jsonl`）。
- 远程会话：`happy.rs` 经本机 happy daemon HTTP（`~/.happy/daemon.state.json` 的 `httpPort`，端点全为 POST）提供只读列表 + stop（`HappyRemotePanel`）。
- 设置面板：设置对话框 agents 分区新增 Happy 面板（`HappyPanel`），含四卡片——安装检测、登录态（`happy_auth_status`/登录复用内嵌 shell 跑 `happy auth login`/`happy_auth_logout`）、daemon 状态与启动、`HAPPY_SERVER_URL`/`HAPPY_WEBAPP_URL` 环境变量配置（存于 `AppSettings`，同时影响 happy 子进程与列会话 backend）。

---

## 数据模型

```typescript
// 任务状态（TaskStatus）：
//   todo | pending | running | input_required | awaiting_review | detached
//   | interrupted | handed_off | done | failed | cancelled
// 典型生命周期：todo → pending → running ↔ input_required → done | failed | cancelled
// 例外路径：running → detached（断开但保留 PTY） / running → interrupted（中断挂起）
//          running → handed_off（驱动权转交 CloudCLI）→ running（接回） | interrupted（对方交回/跑完）
//
// ⚠️ handed_off 不在 isActiveTaskStatus 里，且 taskNormalize.ts 开头显式跳过它——
//   它的形状恰是「非活跃 + 无活子进程」，不跳过会在重启时被改写成 interrupted，
//   归属信息（handedOffAt）随之丢失。

interface Task {
  id: string;
  projectId: string;
  name?: string;
  prompt: string;
  agent: "claude" | "codex" | "happy";
  permissionMode: "ask" | "auto_edit" | "full_access";
  status: TaskStatus;
  createdAt: number;
  updatedAt?: number;        // 状态最近变更时间戳；任务列表按此排序，缺省回落 createdAt
  attentionRequestedAt?: number;
  handedOffAt?: number;      // 转交 CloudCLI 的时间戳（epoch ms）。注意 CloudCLI 侧同名字段是 ISO 字符串
  starred?: boolean;
  failureReason?: string;
  claudeSessionId?: string;
  claudeSessionPath?: string;
  codexSessionId?: string;
  codexSessionPath?: string;
  happySessionId?: string;   // happy 自分配的 session id，用于 happy resume <id>
  happyStartingMode?: "local" | "remote";  // happy 启动模式，默认 local
  // Worktree 集成（一任务一分支一 worktree）
  worktreePath?: string;
  worktreeBranch?: string;
  baseBranch?: string;
  worktreeDiscarded?: boolean;
  // Diff 统计（worktree 相对 baseBranch）
  additions?: number;
  deletions?: number;
}
```

**持久化存储（基于文件，非 localStorage）：**
- `~/.lingmiao/projects.json` — Project[]
- `~/.lingmiao/projects/<projectId>/tasks.json` — Task[]（每个项目独立一个文件）
- 主题及 UI 偏好存储于 localStorage

> 修改 Task 数据结构时，**必须同步更新 `types.ts`（TypeScript）和 `storage.rs` 中的 `Task` 结构体（Rust）**——否则新字段在序列化时会被静默丢弃。

---

## 项目配置

每个项目首次打开时会自动创建 `.lingmiao/config.toml`（由 `init_project_config` 触发）：

```toml
[agent]
default = "claude"                 # 新任务的默认智能体
default_permission_mode = "ask"    # 新任务的默认权限模式
prompt_prefix = ""                 # 拼接到每个任务提示词前面的文本

[git]
commit_prompt = "..."              # generate_commit_message 使用的提示词
commit_message_timeout_secs = 60   # 生成 commit message 的超时秒数（headless 调用上限）
```

> 智能体版本号（Claude Code / Codex）统一由应用级 `app_settings`（`~/.lingmiao/settings.json` + 带缓存的全局探测）管理，**不再存于项目 config.toml**；hook 能力判断（`hooks::usable_for`）一律走全局探测。

附加到任务的图片会保存至 `.lingmiao/attachments/<taskId>/`，其路径会被追加到提示词末尾，以便智能体通过文件工具读取。任务完成后附件会被自动清理。

---

## 开发规范

### 样式

- 所有样式统一放在 `src/styles/` 目录下，并通过 `src/styles/index.ts` 聚合导出。新样式优先按已有模块（`layout` / `panels` / `task` / `terminal` / `dialogs` / `common` / `git-diff` / `skill-hub` / `timeline` / `font` / `rail-drag`）归档，不要创建独立的业务 `.css` 文件。
- **新增 / 修改组件时禁止使用 `style={{}}` 行内样式**。动态条件（disabled / hover / active）用 `className` + `data-*` 属性 + CSS 选择器表达，不要 fallback 成 inline。存量 inline style（如 `GitChanges.tsx`、`FileExplorer.tsx`）属于已知技术债，**修该文件时也要一并迁出**，不要复制现有 inline 风格。
- 主题变量（颜色、间距）是 `App.css` / `themes.css` 中的 CSS 自定义属性，在 `styles/*` 中通过 `var(--name)` 引用，不要 hardcode 颜色值。

### 状态管理

- 不引入外部状态库。跨项目/跨面板的核心状态主要存活在 `App.tsx` 中并通过 props 向下传递；组件内部的短生命周期 UI 状态保留在各自组件内。
- Tauri 事件（`listen()`）驱动异步状态更新——后端的状态变更通过此机制到达前端。
- 任何数据变更后，立即通过 Tauri 的 `save_projects` / `save_project_tasks` 命令持久化到磁盘。

### Rust

- Tauri 命令按模块文件组织（`pty.rs`、`git.rs` 等）。新增命令须在 `lib.rs` 的 `invoke_handler!` 列表中注册。
- `TaskManager` 由 Tauri 托管，内部主要使用 `parking_lot::Mutex`——保持锁的作用域尽可能短，避免阻塞异步运行时。
- 优先使用 `tauri::Emitter` 向前端推送事件，而非从命令中返回大体积数据。
- 所有重型/阻塞操作必须使用 `tokio::task::spawn_blocking` 或 `tokio::spawn`——绝不阻塞 Tauri 主线程。

---

## 已知技术债务与防劣化规则

> 以下规则来源于 2026-04 全项目审计中发现的已有问题，新增代码**必须遵守**，存量代码逐步修复。

### 前端性能

- **组件必须控制渲染范围**——列表行组件已经开始使用 memo 化（如 `TaskListItem`），但 `ProjectPage` 等接收大量 props 且可能不可见的组件仍应继续收敛渲染范围。
- **高频事件回调中避免 `setState`**——`useTerminalManager` 已使用 buffer/ref + RAF 批量写入降低 PTY 输出带来的重渲染；agent 输出走 `tauri::ipc::Channel`（绕开事件总线全局广播）直投 hook 内的批量管道。新增类似通路时继续沿用 Channel + RAF 批量的策略，不要在每条输出回调中直接触发全局状态更新。
- **`persistProjectTasks` 必须防抖**——当前每次状态变更都立即调用 `invoke("save_project_tasks")`，高频场景下造成冗余磁盘 I/O。应对同一 projectId 的连续写入做 300-500ms 防抖。
- **长列表必须虚拟化**——SessionView（会话消息）、GitChanges（文件列表）在数据量大时（5000+ 消息、1000+ 文件变更）会因 DOM 节点过多导致滚动卡顿。新增类似列表时必须考虑虚拟滚动。
- **`marked()` 禁止同步调用大文本**——SessionView 中 `marked(text, { async: false })` 会阻塞主线程。对单条消息超过 10KB 的文本应使用异步渲染或 memoize 结果。
- **@提及搜索必须防抖**——NewTaskView 中的文件搜索（`mentionItems` useMemo）在万级文件项目中每次按键都全量过滤，应加 200ms 防抖或使用 `startTransition`。
- **CodeMirror / Shiki 语言包应按需加载**——当前所有语言包静态导入，导致构建主包 ~2MB。新增语言支持时必须使用动态 `import()`。

### 后端性能

- **Tauri async 命令内禁止直接调用阻塞操作**——当前 `git.rs` 中所有命令（`git_status`、`git_log`、`git_push` 等）和 `fs.rs` 中的 `read_dir_entries`、`list_project_files` 虽标记为 `async fn`，但内部直接调用 `std::process::Command::output()` 等同步阻塞操作而未使用 `spawn_blocking`，会阻塞 Tokio 异步运行时。**新增 Tauri 命令凡涉及文件 I/O、进程启动、网络请求，必须包裹 `tokio::task::spawn_blocking`。**
- **持锁期间禁止执行 I/O**——`send_input`（pty.rs）在持有 `pty_writers` 锁期间执行 `write_all` + `flush`；`resize_pty` 在持有 `pty_masters` 锁期间执行 ioctl。应先 clone/取出资源再释放锁，或缩短临界区。
- **`read_session_messages` 禁止全文件一次性加载**——当前实现对整个 JSONL 文件调用 `fs::read_to_string`，长会话文件可达数百 MB。应改为流式逐行读取或支持分页。
- **`list_project_files` 应合并 git 命令**——当前执行两次 `git ls-files`（tracked + untracked），可合并为 `git ls-files -c -o --exclude-standard` 一次完成。

### 安全

- **所有接受路径参数的 Tauri 命令必须验证路径合法性**——当前 `fs.rs` 已校验目标路径必须位于项目目录内，`git.rs` 已校验 `project_path` 为合法绝对路径；新增命令继续保持同等级别的路径约束，避免目录遍历。
- **Mutex 获取禁止裸 `.unwrap()`**——`TaskManager` 主体已迁移到 `parking_lot::Mutex`，但 `pty.rs` 中子进程句柄仍使用 `std::sync::Mutex` 并存在 `lock().unwrap()`；后续应继续收敛这类中毒风险点。

### 组件规模

- **单个组件文件不应超过 400 行**——新增功能优先往已有子目录（`app-settings/` / `project-rail/` / `new-task/` / `file-explorer/` / `file-viewer/` / `git-diff/` / `git-view/`）下沉，不要继续往已经偏大的根文件里塞。

---

## 终端性能红线（最高优先级，禁止破坏）

> 终端选区 / 输入 / 写入卡顿是 2026-03 ~ 2026-05 间反复调研、`sample` 实证、A/B 验证后才稳定下来的。下列配置全部是**已经付出过代价**的真因防线，任何改动**必须先验证不破坏它们**，否则会复发数月调研。

### 写入链路（前端 `useTerminalManager.ts` + 后端 `pty.rs`）

- **PTY 输出必须走 `tauri::ipc::Channel<String>`**——`run_task` / `resume_task` 的 `onOutput` 通过 Channel 直投 hook 的批量管道。**绝不**回退到 `emit("agent-output", ...)` 全局事件广播（会触发所有 `listen` 监听，导致每条输出 N 次 setState 重渲染）。
- **`useTerminalManager` 内的 buffer/ref + RAF 批量写入是关键**——onOutput 回调必须只 push 进 ref buffer，不能在回调里 setState。
- **`term.write()` 单次切片上限 64KB**——历史上删除过该切片改"一次性 flush"，结果切换任务 / handleTerminalReady flush 时 `term.write(N_MB)` 触发明显卡顿（[[terminal_raf_optimization]]）。保留 chunk 循环。
- **PTY 读取缓冲区 32-64KB**——`spawn_pty_reader` 缓冲区不要再小（4KB 会让 npm install 这种产生 25000+ 次事件发送）。

### 终止信号与 PTY 消费（后端 `pty.rs::release_task_process`）

> 2026-10-25 A/B 实测（claude CLI 2.1.310）。这条是 CloudCLI 会话接管的地基，但对所有发信号终止 agent 的路径都成立。

**发 SIGTERM 后必须继续消费 PTY 输出，否则 CLI 跑不完 cleanup。**

| SIGTERM 后 | `~/.claude/sessions/<pid>.json` | 进程 |
|---|---|---|
| 持续 `read(fd)`（drain） | 0.46s 消失 | 已退出 |
| 停止读（stall） | 25s 仍在，`status: "busy"` 残留 | 仍存活 |

真因：cleanup 阶段 CLI 仍要往 pty 写（删 registry 就在 cleanup 里），读端不消费 → buffer 满 → `write` 阻塞 → cleanup 跑不完。

- **`cancel_task` / `hand_off_task` 只发信号，由 exit monitor 善后**，`ReleasePlan::detach_pty_before_signal` 恒为 `false`。
- **连带约束**：正因为不摘 pty，`child_handles` 在 cleanup 窗口内仍有句柄，`event_watcher::emit_active_status` 的守卫仍为真。所以**凡是「终止后状态不该再被活跃态事件覆盖」的状态，都必须在 `taskNormalize.ts::shouldIgnoreTaskStatusTransition` 里挡一道**（目前是 `detached` 与 `handed_off`）。少挡一个的后果是状态跳回 `running` 且该状态专属字段被擦掉。
- **放手的原因要带着走**：`TaskManager::cancelled_tasks` 是 `HashMap<String, ReleaseKind>` 而非 `HashSet`。`finalize_task_exit` 靠它区分「取消」（删附件）与「转交」（留附件）。新增放手原因时，`release_plan` 与 `should_cleanup_attachments_on_exit` 两处都要覆盖——只改前者会被退出路径静默绕过。
- **不要照 `reset_task_process` 的顺序**（先 `remove_pty_handles` 再 kill）去写新的终止路径——那是「丢弃并重建」语义，不是「优雅终止」。
- 后果具体而难归因：registry 残留 → CloudCLI 的 `isTakeoverSafe` 因 status 不在白名单而拒绝接管 → 会话困到 60 分钟信任窗口过期，表现为「CloudCLI 上看不到可接管」。
- 回归测试 `pty.rs::terminate_tests::draining_pty_lets_term_trap_finish_writing` 把真因本身固化了（TERM trap 里写 256KB：读端消费则退 42，不消费则卡死）。**别当成多余的谨慎删掉。**

### IME / 选区路径（前端 `TerminalView.tsx` + `terminalShared.ts`）

> 锚点 commit：**`66f2bd0` (#195 "clean up terminal selection code")** —— 该 PR 已经做了 449 删 / 237 增（净删 212 行）的死代码清理，**整段 `attachMacWebKitTerminalGuard` 的当前形态不允许回退**。代码注释里已写完整演进史（inert → blur → disabled 的删改原因），改动前先读。

- **textarea 必须保留全套抑制属性**：`spellcheck=off / autocomplete=off / autocorrect=off / autocapitalize=off / inputmode="none"`。这套组合是 2026-05 sample 实证把 IME 主线程占用从 99.7% 压到 <5% 的**真因**（[[lag_investigation_2026_05_root_cause]]、[[lag_ime_2026_05_28_acceptable_baseline]]）。`inputmode="none"` 不可省——它截的是 `EditorState::stringForCandidateRequest` → `wordRangeFromPosition` → ICU 簇分析路径，是 spellcheck 三件套覆盖不到的独立入口。
- **拖选期 `textarea.disabled = true` 必须保留**，且**只在 `pointerSelecting=true` 期间**激活——扩大到 hover / 选区残留会破坏 IME 第一字符 / focus race。
- **禁止把 `disabled` 回退成 `textarea.blur()`**——blur 后 textarea 仍 focusable，RAF / xterm 内部回调会把焦点夺回，IME 又能查；`disabled` 才是硬性禁用。社区先例：xterm.js Discussion #5227。
- **WebGL renderer 加载必须保留 dev console log**——`loadAddon(webglAddon)` silent catch 曾把"WebGL 是否启用"变成黑箱，导致 V1/V2 IME 修复整段成为死代码。任何关键依赖的 silent catch 都必须配 dev-only log。
- **document 级 pointer/key handler 调用 `term.textarea.focus()` 前必须有 `pointerSelecting` / `terminalHasSelection` 守卫**（[[feedback_terminal_refocus_must_guard]]）——否则会从分支栏 popover、新任务输入框抢走焦点。

### 容器尺寸防御（前端 `terminalShared.ts::safeFit` + 后端 `pty.rs::resize_pty`）

- **`safeFit(fitAddon, term, container)` 的三道防御不可省**：
  1. `container.getBoundingClientRect()` 宽高任一为 0 → 跳过（容器在 `display:none` 子树里，多项目挂载日常状态）
  2. `fitAddon.proposeDimensions()` 返回非有限值 → 跳过
  3. `cols < 2 || rows < 2` → 跳过
- **Why**：`FitAddon` 在 0 尺寸容器上**不返回 NaN**，而是退化到 `Math.max(MINIMUM_COLS=2, Math.floor(0/cell)) = 2`。放过 → `resize_pty` → `SIGWINCH` → Claude Code / Codex 等全屏 TUI 按 `cols=2` 重排，buffer **永久打散成一字一行不可恢复**。
- **后端 `resize_pty` 必须保留畸形尺寸兜底**——前端三层防御漏掉的话也得在这里挡住，防御纵深不允许只剩前端一层。

### 禁止方向 / 禁止复活的死代码

- **不要 native swizzle** WKWebView 的 `NSTextInputClient` 协议方法（`characterIndexForPoint:` / `firstRectForCharacterRange:` 等）——用户已实测过、明确拒绝（[[feedback_no_native_ime_swizzle]]）。
- **不要 reintroduce 以下已在 `66f2bd0` 删除的死防线**（sample 实证全部无效）：
  - `inert` 终端外 sibling 子树（`macWebKitInertCounts` / `acquireInert` / `inertTerminalBranchSiblings`）——inert 只改交互语义，不改 RenderText 在 layout tree 的存在，hit-test 照样遍历
  - `.xterm-macos-ime-guard` class + `.xterm-rows { pointer-events: none }` CSS——WebGL 模式下 `.xterm-rows` 根本不存在
  - `MutationObserver` 拦截 `.xterm-rows` 子树
  - `TERMINAL_SELECTION_ACTIVE_EVENT` 广播 + `useTerminalSelectionActive` hook + `terminalSelection.ts`——`disabled` 升级后旁支防御不再需要，删了别加回
  - `user-select: none` 抑制 + `window.getSelection().removeAllRanges()` 联动
- **不要因"对症洁癖"剥离用户已实测有效的 mitigation**（[[feedback_respect_user_tested_mitigations]]）——CSS hint / HTML attribute / DOM flag 等 cheap defense-in-depth 即便理论上不命中当前瓶颈，已有实证就保留。

### 终端相关改动的验证流程（必须遵守顺序）

1. **30 秒 A/B 砍假设空间**：能否让用户切输入法 / 切显示器 / 切某个 toggle 来二分锁定路径？能做就先做。
2. **`sample <WebContent-pid> 8 -file /tmp/x.sample` 抓现场栈**——卡顿时现场抓，不要事后追忆。
3. **才轮到读源码推理 / 写理论调用链**。
4. 任何"理论上拦截了 X 路径"的修复，**必须有修复前后的 sample 数据对照**才算证实；只看"体感好了"会被同 commit 里别的真生效改动抢功。

> 跳过前两步直接进第三步，历史上已经导致 2 个月跑偏（[[feedback_diagnose_lag_priority]]）。

---

## 提交与 PR 规范

### 提交前流程（issue-first，硬性要求）

**在动手写代码 / 开 PR 之前，先在 GitHub 开 issue 作为提案，等 maintainer 明确批复（label `accepted` 或评论确认）后再开 PR。** 这是上游 nezha 的硬性流程，不是建议——绕过流程直接开 PR 的会被关掉，无论代码质量如何。

提案 issue 必须写清楚（请用 issue 模板）：

- **What — 你的想法**：要改成什么样。涉及 UI / 交互的，附草图、低保真 mockup、或对当前界面的标注截图。
- **Why — 动机和原因**：为什么要这样改、痛点是什么、触发场景。**涉及前端 / 产品交互的改动这一条尤其严格**——不能只写"我觉得 X 更好看 / 更好用"，要写清「当前体验在哪个场景下有什么问题」「期望的行为是怎样」「为什么这个改法优于其他备选」。
- **Scope — 影响面**：会动到哪些模块 / 文件，会不会破坏现有功能，是否触及[终端性能红线](#终端性能红线最高优先级禁止破坏)。

> 提案目的是让 maintainer 在你写代码前确认「这事值得做 + 这个改法是对的」，避免 PR 写完才发现方向不对、被整段推翻。也防止多人撞车做同一件事。

**可跳过 issue 直接 PR 的例外**（仅限以下）：
- typo / 文档错别字 / 注释纠正
- 1–2 行的明显小 bug 修复（PR 描述里说明清楚为什么不需要 issue）
- maintainer 本人的 PR

### PR 截图 / 录屏要求（前端 / 产品改动必须）

任何涉及 UI、视觉、交互变化的 PR，**正文必须附前端截图**，缺图的 PR 不予 review。要求：

- **改前 vs 改后对照**：上下或并排放置，标注差异。
- **多状态覆盖**：默认 / hover / focus / 选中 / 禁用 / 加载中 / 空态 / 错误态——凡是改动会影响到的状态都要给一张。
- **暗色 + 亮色主题各一张**（灵妙支持 `dark` / `midnight` / `light` / `eyecare` 四种主题，至少覆盖暗色和亮色各一）。
- **动效 / 交互**：用 GIF 或短屏幕录制（≤10s），静态截图无法表达过渡 / hover / 拖拽行为。
- **响应式**：如果改动涉及面板可缩放区域，附窄 / 宽两种尺寸的截图。
- **截图里如出现私有项目名、token、邮箱等敏感信息，请打码再贴**。

纯后端 / 纯重构 / 纯测试 / 纯文档改动可跳过截图，但 PR 描述里说明「无 UI 改动」一句话。

### 提交信息

遵循 [Conventional Commits](https://www.conventionalcommits.org/)：`<type>(<scope>): <subject>`

- 常用 type：`feat` / `fix` / `chore` / `style` / `refactor` / `docs` / `perf`
- 常用 scope（参考历史 commit）：`agent` / `git` / `terminal` / `settings` / `notification` / `codex` / `rail` / `hooks` / `window` / `theme` / `shortcuts` / `markdown` / `project`
- subject 用祈使句、小写开头、不加句号

示例（来自历史）：`fix(git): unstage before first commit and auto-collapse dirs once`、`feat(notification): poll for new notifications every 6h`、`fix(terminal): allow native selection while agent runs`。

### 一个 PR 只解决一件事（单一职责）

- **不要在一个 PR 里同时混杂**：bug 修复 + 新功能 + 重构 + 样式调整。各自开 PR。
- 顺手发现的小问题**开新 PR**，不要塞进当前分支——除非该修复是当前 PR 的必要前置，且需在描述里说明。
- 改动跨子系统（前端 + 后端 + hook）时，看一下能否按"feature vertical slice"拆分：能拆就拆。
- 例外：纯机械的命名 / 移动 / 类型整理可以合并进相关功能 PR，但要在 body 里指出。

### PR 标题与正文

- 标题与 commit message 同风格（一行 Conventional Commits，<70 字符）。
- 正文写**为什么**（动机 / 取舍 / 上下文），不写**做了什么**——diff 已经说明。
- 涉及终端 / IME / 选区 / 性能时，正文必须给出验证证据（A/B 结果、sample 截取、profiler 数据），不能只写"测试通过"。

---

## 开发流程 Checklist（写代码前过一遍）

**写前端组件前：**
- [ ] 不写 `style={{}}`，样式进 `src/styles/` 模块
- [ ] UI 原语用 Radix / `lucide-react`，不用原生 `<select>` / `<dialog>` / 自实现
- [ ] 高频回调（PTY 输出、滚动）不直接 setState，用 ref + RAF 批量
- [ ] 长列表（>1000 条）考虑虚拟滚动
- [ ] 改动涉及 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts` → **先过终端性能红线章节**

**写 Tauri 命令前：**
- [ ] 路径参数 → canonicalize + starts_with 校验
- [ ] 文件 I/O / 进程 / 网络 → `tokio::task::spawn_blocking` + `kill_on_drop(true)` + `timeout`
- [ ] 读大文件 → 流式，禁止 `fs::read_to_string` 全量加载；`read_file_content` 硬限 2 MB
- [ ] 持锁期间不做 I/O，先 clone / drop guard
- [ ] Mutex 用 `parking_lot::Mutex`，不裸 `.unwrap()`
- [ ] 新命令在 `lib.rs::invoke_handler!` 注册；用 `invoke<ReturnType>()` 类型化

**改数据 schema 前：**
- [ ] `types.ts` 和 `storage.rs` Task 结构体同步更新，否则新字段静默丢失
- [ ] 字段重命名写迁移——`~/.lingmiao/` 是用户数据，不能静默损坏

---

## 会话自动发现

后端监听智能体创建的新会话文件：
- **Claude Code**：`~/.claude/projects/<encoded-path>/*.jsonl`
- **Codex**：`<project-path>/.codex/sessions/*.jsonl`

会话通过项目路径、提示词文本和创建时间戳与任务进行匹配。兜底方案是从智能体退出时打印的终端输出中提取会话 ID。这是 UI 在无需直接 API 集成的情况下，将已启动进程与其会话日志关联起来的实现方式。
