# APP–CloudCLI 工作区集成计划

- 状态（2026-11-30，PR #36 latest `11475bc`，基线切片 `bcdb5d9`）：Phase 1–6 的主要源码切片已连续落在 PR 分支；本轮补齐了与 CloudCLI 服务端 ID 正则一致的会话/项目 ID 校验，修正 IPv6 loopback 本机项目自动匹配，保留未关联项目活动的未解析计数，并统一拒绝带 userinfo/query/fragment 的 CloudCLI 地址，同时保留反向代理 path 前缀；PR #35/#36 仍开放，`main` 尚未接收这些改动。
- 已实现（源码级）：CloudCLI 项目/会话快照关联、会话预览与精确原生窗口、实验性 macOS 主区 child WebView、CloudCLI 会话创建与分页、文件/Git/Shell 工具入口路由、远程实例范围、跨项目只读总览、已关联项目的旧本地任务入口治理、环境/Host Adapter 证据查看，以及 D07/R1 候选暂存、准备、macOS opt-in smoke、Stable/Preview 选择槽位。
- 未完成（不能宣称生产就绪）：Rust/TypeScript/Vitest/Cargo/Pnpm 实际构建与测试、真实 Tauri/桌面/移动端验收、CloudCLI 实际消息发送/Agent Shell/文件编辑/Git/Worktree 联调、跨平台 child WebView、Harness 实机观察、可信制品签名与正式 service launcher、SQLite 数据边界、正式激活与可逆回滚。
- 当前基线：后续实现必须继续在 `feat/app-cloudcli-workspace-adapter` / PR #36 上进行；不得修改 `main`，不得把 `selected-only` 槽位解释为正在运行的版本。
- 依据：ADR-0002 的 D10.1–D10.5、D12.2–D12.4
- 原则：APP 保留桌面工作区组织和操作习惯，CloudCLI 负责真实项目、Agent 会话和研发工具

## 接入方式约束

- 优先调用 CloudCLI 已有的认证 API，APP 不读取 CloudCLI 数据库，也不复制项目、会话、文件或 Git 状态。
- 需要完整交互时，按实例和账号复用 CloudCLI 原生页面或局部页面，并保留独立窗口、外部浏览器作为降级入口。
- APP 继续保留项目栏、工作区切换、偏好设置和普通本机终端等使用习惯，CloudCLI 负责 Agent 会话及研发工具的真实状态。
- 桌面端与移动端共享 CloudCLI 项目、会话和只读状态契约。移动端优先走 API，适合时再采用受控页面嵌入。
- 每项 APP 旧功能只有在 CloudCLI 等价能力完成真实验收后才清退，避免出现“界面删除了但操作链路还没接通”的断档。

## Phase 1：只读工作区纵向切片

已实现：

- APP 通过已认证 CloudCLI API 读取项目和会话快照
- 按本机 APP 项目路径尝试关联 CloudCLI 项目
- 在 APP 主显示区提供 CloudCLI 工作区入口
- 继续保留 CloudCLI 独立窗口入口
- 无关联时显示可用 CloudCLI 项目，可明确选择并把 CloudCLI 项目 ID 保存在 APP 工作区记录中
- 不读取 CloudCLI 数据库，不复制远程文件、凭据或会话数据

本阶段只读取项目和会话，不能替代 CloudCLI 的 Chat、Shell、文件、Git 和 Worktree 操作。

### 当前权责状态

| 能力 | 当前接入状态 | 下一阶段 |
| --- | --- | --- |
| 项目 | APP 项目栏关联 CloudCLI 项目 ID，并通过 API 读取项目快照 | 实例、账号、项目三元关联 |
| 任务 / Agent 会话 | APP 主区显示 CloudCLI 会话摘要，APP 本地任务仍保留 | CloudCLI 新建、运行、恢复与审批 |
| 终端 | APP 现有 Agent PTY 仍在使用，普通终端继续保留 | CloudCLI Agent Shell，APP 只保留本机维护终端 |
| 文件 | APP 本地文件树、查看和搜索仍在使用 | CloudCLI 文件树、编辑和搜索页面/API |
| Git / Worktree | APP 本地 Git Changes、History、Diff 和 Worktree 仍在使用 | CloudCLI Git 与 Worktree 页面/API |
| 移动端 | 已确定共享 CloudCLI 契约，当前切片未改移动端 | API 优先，按需受控页面嵌入 |

## Phase 2：实例和项目关联

已开始：本机工作区可显式保存 CloudCLI 项目 ID，并优先使用该关联读取会话。

待继续：

- 持久化 APP 工作区到 CloudCLI 实例、账号、项目 ID 的完整关联
- 区分本机和远程实例，禁止同名项目或相同路径误关联
- 显示当前实例、账号、连接状态和关联失效原因
- 关联失效时允许用户重新选择 CloudCLI 项目

## Phase 3：主区页面复用

- 按实例和账号按需复用 CloudCLI 页面视图
- 优先使用 CloudCLI 原生路由和页面能力
- 保留独立窗口和外部浏览器作为辅助入口与安全降级路径
- 验证导航、重定向、认证注入、同源多账号和视图回收

## Phase 4：Agent 会话统一

- 新建、运行、恢复、审批和 Agent Shell 统一传递到 CloudCLI
- APP 不再创建日常 Agent PTY 和任务镜像
- APP 底部普通终端只保留本机手动维护用途
- 旧任务和会话数据原位保留，不做批量迁移

## Phase 5：通用研发工具统一

- 文件浏览、编辑、预览和搜索复用 CloudCLI
- Git Changes、Diff、History、分支和 Worktree 复用 CloudCLI
- APP 只保留桌面工作区组织、本机环境管理和必要的本机终端
- 每项能力完成真实等价验收后再清退 APP 重复实现

## Phase 6：跨项目总览

- APP 通过 CloudCLI 快照、事件和按需补偿查询构建跨项目总览
- CloudCLI 仍是会话和运行状态权威
- 断线状态标记为最后已知或过期，不伪造实时状态
- 不建设第二套任务库、事件总线或远端状态数据库

## Phase 2 增量：本机实例与账号关联安全

- APP 保存独立的非秘密关联字段 `cloudCliAssociation`（target/baseUrl/accountUsername/projectId），旧 `cloudCliProjectId` 仍可读取但必须人工确认，不自动回退到路径匹配。旧版 APP 可忽略新字段，项目记录无需破坏性迁移。
- 当前仅支持原有本机配置目标，远程实例的目标选择和账号隔离仍待实施；非 loopback 地址不允许自动按本机路径匹配。多个路径匹配时必须明确选择。
- 主区可查看关联实例与账号、明确关联及重选项目；不再截断可选项目列表。隐藏项目不挂载快照面板，设置变更刷新，旧异步请求结果不得覆盖新账号快照。
- 已增加 Rust 匹配回归、UI 关联/跨账号/过期请求回归，以及真实工具栏按钮回调覆盖。当前仅提交源码和测试，完整构建、Tauri 用户入口、真实 CloudCLI 和移动端操作验收尚未运行。不可据此清退旧 Agent/Git/文件功能。

## Phase 3 增量：原生会话契约纵向切片

- 已核对 CloudCLI 现有 `GET /api/providers/sessions/:id`、`GET /api/providers/sessions/:id/messages`（success/data 信封）与 `/session/:id` BrowserRouter 路由。CloudCLI 没有独立项目级页面路由。
- APP 主区从已确认关联的会话条目按需读取最近 20 条事件，显示用户与助手文本（单条最多 4000 字符）；不保存消息，不复制 Agent 执行、工具协议或审批功能。Rust 先验证当前实例/账号，再核实服务端会话归属，拒绝重定向、跨项目和失效关联；完成后再次校验凭据。切换项目、刷新或账号配置变化时卸载预览，丢弃迟到响应。
- 提供准确的 CloudCLI 原生会话浏览器入口，不传 JWT；浏览器需独立登录相同账号。原有独立 WebView 入口不变。主窗口局部 WebView 尚未实现：需先验证 Tauri capability、WebView 生命周期、同源存储隔离和跨平台构建，不通过扩大 main 权限或 CSP 来绕开。未验收前不清退原生 APP 任务或文件/Git 功能。
- 新增用户按钮、过期响应、路由前缀、会话归属和文本投影测试。当前仅提交源码，真实运行验收待执行。

## Phase 3 增量：精确原生会话独立窗口

- 复用稳定的 Tauri WebviewWindowBuilder，从主区会话预览进入指定 CloudCLI 原生页面。Rust 重新登录、核对实例/账号及服务端项目归属，URL 由固定路由构建，不接收前端 URL/token。窗口使用 incognito、同源导航限制及既有 origin 守卫注入机制；不扩大 main capability/CSP。每次显式打开创建独立窗口，不强制关闭正常使用的其他会话。
- 本机账号保存、注册、验证保存、重置与本机窗口创建共享互斥门禁。账号变更前强制关闭本机及本机精确会话窗口；关闭失败拒绝修改。远程窗口不受本机操作影响。即使凭据验证失败，窗口也可能先关闭，用户可重新打开。手工编辑配置文件仍不受此门禁保护。
- 主区局部 child WebView 依赖 Tauri unstable multiwebview 特性，本仓尚未启用。需要独立编译与实机验证 capability、数据存储隔离、尺寸/遮挡、平台差异后才引入；本次不声称完成主区嵌入。浏览器入口仍为独立认证的降级路径。
- 验收：选择项目→选择会话→打开 APP 窗口→检查指定会话、发送消息、Web/移动端查看同一会话；切换账号时旧窗口应回收，跨项目或无效会话不得打开，远程窗口应不受影响。新增源码级回归测试；实机验收尚未运行。

## Phase 3 实验性主显示区子 WebView

- Tauri 锁定 2.10.3；采用独立 Cargo feature `embedded-cloudcli`（转发 tauri/unstable），且仅 macOS、环境变量 `LINGMIAO_EXPERIMENTAL_EMBED=1` 同时满足时开放入口；默认构建不创建子 WebView。CloudCLI 原生页面不修改，仍复用已认证的 /session/:id。
- 主 WebView capability 从 window label 缩小到 webview label，所有 APP 自定义 IPC 另做主视图 label 守卫。实验视图只允许同源顶层导航，拒绝弹新窗口，incognito，不传 token 到 APP 前端。与原生独立窗口共用本机账号变更门禁；关闭失败阻止凭据修改。
- 主显示区保留 APP 原导航和退出栏，子视图按主区实际 DOM 矩形同步尺寸；先以 1px 创建并隐藏，收到有效布局后显示。前端将生命周期操作串行，切换项目/刷新/退出时回收；遮挡/不可见/尺寸异常时隐藏，正常 resize 不重建。已调整 Dock 唤回对 multiwebview 的主窗口获取。独立窗口仍是降级路径。原生子视图会覆盖 DOM，遮挡检测和 macOS 坐标换算必须实机验收，不能宣称生产可用。
- 验证构建：macOS 上执行 `LINGMIAO_EXPERIMENTAL_EMBED=1 pnpm tauri dev --features embedded-cloudcli`；同时执行 `cargo check --manifest-path src-tauri/Cargo.toml --features embedded-cloudcli`、默认构建与前端测试。通过项目栏→CloudCLI→会话→主区打开，验收点击、发送消息、文件/Git、缩放、窗口隐藏/唤回、设置弹窗、切项目、快速反复打开关闭、账号变更与恶意页面 IPC 拒绝。未完成真实验收前不默认启用、不清退旧功能。Windows/Linux 内嵌待独立验证。

## Phase 4 增量：原任务侧栏复用 CloudCLI 会话

- 原 TaskPanel 增加明确的 CloudCLI 任务 / 本地任务历史切换。CloudCLI 模式中以同一个工作区快照驱动侧栏，不再复制为 APP Task 记录，隐藏本地新建、批量删除、分支切换等操作入口；本地历史模式仍保留。侧栏选择会话直接进入现有主区原生嵌入（实验）或预览/独立窗口入口。
- 新建 Claude Code / Codex 会话使用 CloudCLI 已有 POST /api/providers/sessions：后端重新验证账号与项目，使用服务端项目路径，仅创建空会话，实际发送消息仍由 CloudCLI 原生 composer 执行。请求失败或结果不明时不自动重试；先刷新核对。APP 不新建 PTY 或本地任务镜像。新建响应的服务端 ID 可直接打开，无需等待下次项目列表刷新。
- 当前侧栏使用现有最近 20 条快照，完整历史仍走原生 CloudCLI，后续需接入已存在的项目 sessions 分页 API。没有替换本地历史任务的执行、Shell、文件/Git 或跨项目总览；需真实验收后再切流。默认依旧保留本地历史入口，CloudCLI 模式显式切换。
- 新增 Rust 服务端路径归属测试、实际侧栏选择及创建按钮回归；未执行真实编译或实机验收。

- 创建后或结果不明时，当前工作区先刷新才能再次创建；这不是服务端幂等保证。旧版 APP 的自动会话发现/导入尚未清退，可能仍为历史兼容生成旧记录；需后续关闭该路径并验收。

## Phase 4/5 增量：原工具栏复用 CloudCLI 文件、Git、Shell

- 核对 CloudCLI 的 WorkspaceMain、WorkspaceTabs、useProjectsState、FileTree、GitPanel、StandaloneShell：现有 /session/:id 页面包含 files/git/shell；启动时读取本地 UI 偏好 activeTab。Git History/Worktree 仅为 Git 内部 React 状态，不存在外部子路由。采用 origin 守卫、allowlist、每视图一次的 activeTab 初始化兼容适配，不构造虚假 URL、不模拟 DOM 点击、不修改 CloudCLI。
- CloudCLI 任务模式的右侧文件/搜索、Git、Agent Shell 按钮路由到已明确选中的服务端会话，后端复用实例、账号、项目归属校验；缺少会话时明确提示，不自动新建或退回本机。Git 合并为一个入口，History/Worktree 由 CloudCLI 内部选择。APP 本机维护终端仍独立保留；CloudCLI 模式阻止本机终端路径链接误切本地文件工作区。
- 默认独立原生窗口；可用且尚无子视图时采用实验内嵌初始标签。已有子视图时另开对应工具窗口，不销毁当前原生会话，避免丢草稿、编辑状态或 Shell 连接。原生工具窗口具有与现有会话窗口相同的认证和回收门禁。activeTab 是版本敏感 UI 偏好，不是官方外部切换 API；不保证跨版本兼容，需验证真实同源存储和平台行为。
- 新增 Rust 标签 allowlist/一次初始化脚本测试、实际右工具栏和会话联动回归测试。未运行真实编译、桌面/移动端操作验收；旧本地模式不清退。

## Phase 2 增量：远程实例范围

- 主区可加载已登记远程实例、选择目标，再明确关联服务端项目。只登记远程凭据也可使用；远程绝不按本机路径自动匹配。保存 target ID / baseUrl / accountUsername / projectId；旧本机记录兼容。快照、历史、创建、原生会话及工具窗口均从保存配置解析目标，不接受调用方 URL；请求前后核对凭据，禁止重定向。远程仅独立原生窗口，实验 child WebView 仍限本机配置。
- 远程配置修改/删除、原生窗口打开与会话创建共用凭据写入门禁；按目标 ID 哈希区分远程会话窗口，回收指定目标，不关闭其他目标。RemoteCard 保存/删除结束触发工作区刷新。外部手工修改文件仍不受门禁约束；窗口存储隔离待实机验收。
- 修复上一轮 Rust 会话创建的非法 const current 声明。新增远程凭据解析、窗口标识与实例选择回归。会话分页、跨项目总览仍待推进。本轮未执行真实构建或测试。

- 工作区认证改用不回写旧 token 缓存的登录函数，避免远程账号编辑后迟到的 API 登录响应重新填充旧凭据缓存。当前独立 WebView 的跨账号同源数据隔离仍需实际测试，不把 incognito 配置等同于验收通过。

## Phase 4 增量：服务端会话分页

- 使用 CloudCLI 已有 GET /api/projects/:projectId/sessions?limit=20&offset=N（直接 projectId/sessions/sessionMeta 结构），服务端项目 ID 与当前实例/账号关联一致后请求；按目标重新认证，不读数据库。拒绝错误项目 ID、异常页、失效凭据。
- 左侧任务栏与主区共用按需加载，按服务端原始行数推进 offset，按 session ID 去重；刷新、重新关联、切换实例清空分页，迟到的页不进入新工作区。当前搜索仅覆盖已加载会话，offset 分页期间若服务器重排可能漏项，刷新重新对齐，不宣称强一致全量检索。新增分页路由及实际按钮测试；尚未编译或运行。

## Phase 6 增量：跨项目只读运行总览

- 首页新增 CloudCLI 运行总览，按已关联 target/baseUrl/accountUsername 分组，每组独立查询现有 GET /api/providers/sessions/running 与 skipSynchronization=1 项目快照。按服务端 session ID 去重，近期快照找不到归属时走现有会话详情接口（最多 40 次、12 秒总预算），无法归属的会话计入未解析数量，不猜测归属。只返回已关联项目的活动数据。多个 APP 项目关联同一服务端项目时归为一组。
- 仅将 running 列表视为活动观察，不推断任务完成、审批等待、退出码或可接管性。后台活动单独标明；项目不存在、失败或不完整时显示未知/部分观测，60 秒后标记过期。按需刷新、设置变化刷新，非可见页面不轮询。原生会话入口复用已有权限检查。未关联项目单独计数，不假设无活动。
- 当前仅 REST 观察，WebSocket chat.subscribe/lastSeq 的独立事件观察与权限状态验证仍待实现；旧自动发现/导入暂保留，后续单独收口。新增运行归属与界面回归源码，未完成编译或真实联调。

## Phase 4/6 收口：已关联项目停止旧任务执行与镜像

- 持久化的 scoped association 是明确切流标志。已关联项目首次打开默认 CloudCLI 工作区，保留本地历史切换。旧任务新建、待办启动、恢复、派生、重连、旧 handoff/handback 禁用；App 的统一动作入口和延迟 PTY 启动入口均检查当前项目，不能因服务离线自动回退。普通维护终端及历史任务查看、停止和遗留 Worktree 处理保留。旧本机 handoff 对账不再检查已关联项目。
- 关联/变更前要求先完成或停止本地运行中、pending 或 detached 任务，避免切流时双驱动。未关联项目保持兼容。后端旧 sqlite 自动导入 plan_import 和写入前检查排除已关联路径及本机路径别名；不删除原始记录，未关联项目仍按旧机制导入。该检查非跨进程原子事务；后续验收关注并发关联/导入。
- 以上为 APP 用户入口层治理，不是对外部 CLI 或所有底层 IPC 的全局执行锁。历史任务中没有明确服务端 ID 的会话不自动转交/推断映射。新增回归源码，等待用户集中编译和实机验收。

## D07/D09 收口：环境管理和首次安装引导

- 复用既有 component_registry::probe_component_registry（Node/npm/Python/Git/Claude Code/Codex/CloudCLI），设置及首页共用一个环境面板；无项目首次进入首页优先展示可跳过的安装引导。展示实际 PATH、版本、来源、未知/缺失及兼容性证据状态。版本命令增加 8 秒超时、login PATH、空 stdin、kill_on_drop，不执行安装。检测到程序不代表可用或兼容；远程环境不纳入本机检查。
- 安装引导采用现有职责：APP 展示与原生 Agent 设置入口、外部 provisioning 安装依赖和 CloudCLI、宿主原生插件安装和升级 Harness，Doctor 负责诊断、组件治理及恢复。使用 Harness main bd00c65 的 README / host-adapters.md 已有命令及说明，复制而不执行；Claude /aib:doctor --read-only，Codex 通过真实安装路径 node scripts/doctor.mjs --host=codex --diagnose --read-only --json。未验证的 host-adapter 实机加载/事件/MCP 显示 NOT_RUN；不运行猜测路径，不伪造兼容性或自动回退能力。没有恢复 #35 已清退的安装/维护卡片。
- 这是只读环境管理 + 手动安装引导，尚非 D07 全自动私有运行时安装器；版本清单、分组件升级/回滚和真正宿主观察接入需要后续实现/验收。前端与 registry 回归待集中运行。

## D09/D13 增量：Host Adapter 与升级规划证据查看

- APP 消费 Harness `aib/host-adapter/v1` JSON，沿用既有 Rust parser，补齐 revision 校验、CURRENT/AVAILABLE 更新状态、NOT_RUN 回退状态、重复事件及原始 canonical digest 检验。通过显式导入将作用域、来源 revision、当前/可用版本、加载及事件证据、升级归属、重启要求、回退状态展示为报告值；可选绑定预期完整 SHA。摘要一致不等于签名验证，fixture 不等于实机，导入不落盘、不执行命令。
- CloudCLI main d15733e3 的 update-and-rollback-contract 与 release-index.ts 已定义只读 dry-run 规划，但尚无 staged activation/rollback。APP 仅消费其 JSON，明确匹配用户选择的 stable/preview 和 package/server，显示候选、元数据完整性及运行时要求；不自动执行未知旧版 CLI 的 update 参数、不下载/激活、不给出虚假回退入口。计划与证据均不能作为执行授权。
- D07 私有 Node ABI bundle 的制品、可信分发索引、依赖与激活事务仍是实际前置工作，不能把现有 fixture/旧 versions.json 当作可安装制品。当前为证据消费与版本规划界面，未完成自动化安装/回退或真实 Host Adapter 采集。集中验收前保留禁用执行状态。

## D07/R1 增量：本地 Node Server Bundle 可信输入暂存

- 复用 CloudCLI d15733e3 的实际 tar.gz 制品格式。环境管理中心允许选择本地归档，并显式输入来自独立可信发布源的预期 SHA-256、版本、完整来源 revision 和 Stable/Preview 通道；通道是用户声明，manifest 不证明通道。不得把旁边未认证的 .sha256 自动当信任锚。压缩包先流式复制并校验摘要，再通过系统 tar 的 stdout-only `-xOf` 读取固定成员，不做磁盘解包或执行候选代码。校验 schema/kind/runtime/version/platform/arch/sourceCommit/nodeAbi、固定入口/healthPath、原生模块声明、.installed.json 与 package-lock.json 摘要。拒绝异常大小、非普通文件、错误摘要、无 revision、错误平台/架构及成员读取超时。没有新增 Cargo 依赖。
- 每个候选使用 `~/.lingmiao/runtime-staging/<uuid>/` 独立目录，包含 bundle.tar.gz 与 receipt.json；临时 .partial-<uuid> 校验完再 rename 发布，失败清理该临时目录，不覆盖其他候选或当前服务。所有导入串行，单归档上限 1 GiB，总暂存预算 4 GiB，最多 64 个候选；记录以 staged-only 显示，列表不等于再次校验归档。Unix 目录限制为 0700。无自动清理/激活/回退；APP 关闭且确认不再需要时，可人工删除该目录中的指定 UUID 候选（或中断遗留 .partial- 目录），不触及 ~/.cloudcli、原有 runtime、账号、会话或用户 PATH。
- 此切片不是完整安装器。实际归档安全解包（含合法 node_modules symlink）、私有 Node ABI/native addon、隔离 smoke 与 protected API、可信发布签名、进程及 SQLite 安全切换和 rollback receipt 仍必须实现/实测。没有实际制品时不伪造验证通过；新增候选校验、摘要及 UI 入口回归源码待集中测试。

- 另核对 gzip 文件头及固定服务入口成员可读性；新增按生产方 tar -czf 格式构造最小 fixture 的暂存测试。预算门禁仅限单 APP 进程；跨进程/外部文件修改不受锁控制，后续激活必须重新计算归档摘要并重验。列表仅为本地 receipt 读取，不是再次验签或健康验证。

## D07/R1 增量：候选安全解包与现有 Node ABI 观察

- 新增显式准备操作，依据 staged receipt 与前端选中摘要重新复制、SHA-256 核验归档，在候选 UUID 下新建 .prepare-*，使用 tar 0.4.46（关闭默认 xattr；registry 校验和来自 crates.io-index）读取成员，自行写普通文件和目录，不调用 unpack；禁止绝对/越界/Windows 设备名/ADS/重复路径、硬链接、特殊条目；内部符号链接延迟到普通文件完成后，目标必须实际存在且在根内，禁止链接链。Windows 缺少创建链接权限时拒绝该制品，不静默改写。单候选 3 GiB、准备空间收据预算 8 GiB、25 万条目，另限制解压流大小。保守拒绝部分合法但未支持的归档（如硬链接/链接链），需真实生产制品验证。
- 重验解包后的固定 manifest/marker/lockfile/entrypoint；仅运行本机检测到的 Node 固定 -p 表达式，清理继承环境、限时/限输出，展示 ABI/平台匹配或未知/不匹配。匹配不等于原生模块通过。prepared 目录与 preparation.json 原子发布；失败清理本次临时目录，不改 active/service/数据库/PATH。候选依旧不可激活；无私有 Node 下载、native addon 执行、隔离 smoke、签名验证或安全回退。总预算以本地 receipt 为准，不是跨进程磁盘配额，需验收前复核。
- 测试源码覆盖路径拒绝、生产方格式最小归档准备、候选入口与 ABI 显示，Cargo.lock 按 registry 元数据补齐，仍需实际 cargo --locked 检查及测试。按用户集中人工验收安排，本轮未编译/运行。

- 链接仅支持指向真实普通文件的相对内部链接（npm .bin 常见形态）；拒绝目录链接、链式链接以及先下钻再 `..` 的歧义目标。固定入口及清单路径禁止符号链接父目录。新增 Unix 实际内部链接及越界负例源码。此保守范围可能拒绝带目录链接的实际制品，需人工验收；非同账号恶意并发写入的系统级隔离不是该提取器的保证。

## D07/R1 增量：显式 opt-in 候选 smoke（macOS 实验）

- 复用 CloudCLI d15733e3 的 smoke-server-bundle.mjs、server/load-env.ts、server/index.ts：原生模块 require、独立 HOME/USERPROFILE/DATABASE_PATH、回环 HOST/SERVER_PORT/VITE_PORT、health schema/version/runtime/ABI/platform/arch 和未认证 running API 的 401。发现 Linux 启动会全 PID namespace 扫描并回收遗留 OpenCode turn servers，不能仅靠 HOME 隔离；Linux 需独立 PID namespace/容器或生产方明确禁用开关。Windows 完整进程治理待验证。故本轮仅 macOS 且 LINGMIAO_EXPERIMENTAL_SMOKE=1 时提供按钮，逐候选明确授权。默认不执行候选代码。
- 每次测试从原归档重新哈希并解包到独立 .smoke-*，不使用可变 prepared 树；拒绝候选根 .env/.git，清空继承环境、使用独立空 HOME、XDG、TMP、数据库，固定 PATH、回环端口，不传真实凭据。重新检测本机 Node ABI；运行固定原生模块加载，再启动固定服务入口，检查新 HOME 中 marker 的 PID/host/port/appRoot 与持有子进程一致，检查精确 health 与 401。限制加载、启动、响应大小和结束等待；先 TERM 后必要时 kill 直属子进程，并检查端口释放。失败/清理异常不报告通过；遗留 .smoke-* 阻止重试，APP 关闭后人工检查。测试不做登录、Agent 执行、真实 DB 迁移、正式服务切换。
- 收据 smoke.json 绑定候选 UUID、归档摘要、source SHA、观测时间和各检查结果；PASS 仅代表该次 smoke 观察，不等同签名、OS sandbox、完整子进程树清理或发布授权。候选代码以当前用户身份运行，环境隔离不能防恶意制品；只允许已独立确认可信的候选。暂不执行正式激活/回退。修复 list_staged 的 root 移动后借用问题。新增 health/marker/收据及 UI 授权测试源码；没有实际运行，集中人工验收时验证真实制品与进程边界。

- 发现遗留 .smoke-* 目录时即使旧收据存在也降级为 BLOCKED，先失效旧收据再创建临时目录；新增对应测试源码，并同步环境页测试的 capability 查询。

## D13/R1 增量：独立候选槽位与回退选择（非正式激活）

- Stable/Preview 各自保存 selection-{channel}.json 的当前/上一候选、UUID、SHA-256、来源 revision、版本、smoke 观察时间、操作 ID 和动作。状态固定 selected-only；不将记录解释为实际运行版本。选中候选必须严格同通道、更高版本（四段数值比较）；回退只接受记录中的上一候选及精确摘要/版本/revision，回退后保留原选择作为上一槽位。两个通道永不自动互相降级。前端明确确认后使用 expectedOperationId 比较并交换，过期操作拒绝。
- 每次选择/回退重新从原始归档执行显式授权的 macOS smoke；任一检查失败、清理失败、候选或记录变化都不改选择指针。选择记录用既有 atomic_write 原子替换；.mutation-lock 目录将暂存、准备、smoke 与选择操作在合作 APP 进程间互斥，崩溃留下锁时 fail closed，不自动猜测持锁进程已退出。APP 全部关闭且确认没有候选进程/操作后，人工检查并删除空锁目录；不要删候选或正式数据。不是针对同用户任意外部写入的安全边界。
- 正式 service.rs 仍从 PATH 启动 cloudcli，启动 marker/ownership lease 与真实 ~/.cloudcli 数据目录绑定；没有已验收的 Node bundle launcher、数据迁移兼容策略、数据库快照/恢复收据及进程树隔离，因此本轮**不改变**正式服务启动器、账号、PATH、数据库或当前服务进程。selected-only 不是 active-generation；不提供正式激活/生产回退按钮，不将 smoke 当作 D13.4 发布授权。下一步需在明确兼容策略与真实候选验收基础上做 launcher 接管及可逆数据边界。新增槽位、CAS、版本排序、锁和界面回归源码，待集中编译/测试。
