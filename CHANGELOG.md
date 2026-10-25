# Changelog

- feat(agent): 新增「会话驱动权切换」——一条 Claude 会话可以在灵妙的本地 PTY 和 CloudCLI 之间来回交接，人离开电脑后能在手机上接着盯进度、答决策，回来再接回本地终端。新增 `handed_off` 任务状态，运行中的 claude 任务头部多一个「切到 WEB 会话」入口（二次确认写明「会终止本地进程」「当前这一轮会丢」「建议看一眼 git diff」），转走后会话界面变成只读占位 + 外部浏览器链接 + 「接管回来」。

  **`handed_off` 刻意不进 `isActiveTaskStatus`，且 `taskNormalize.ts` 开头显式跳过它。** 它的形状恰恰是「非活跃 + 无活子进程」，而启动归一化会把这个形状一律改写成 `interrupted`——不跳过的话重启一次归属信息（`handedOffAt`）就没了。两道防线都要在：不进活跃态是当下正确，显式跳过是防将来有人把它加进去。

  **对账谓词只看归属，不看进程。** CloudCLI 的 `handOffSession()` 只写一条 DB 标记再广播，**不动任何进程**——所以「它抢走了会话」和「本地进程还活着」可以同时为真，这个链路现在就通、不需要任何新代码。原先想当然的谓词「registry 文件不存在且 handedOffAt 非空」在这种情况下永不成立，而双写窗口已经开了：两个活写者指向同一条转录，CloudCLI 的 `dropSupersededPromptBranches` 会静默丢弃其中一支。现在的判据只有一条——对方说它持有、而我这边还当成自己的，就立即 SIGTERM 自己的子进程并置 `handed_off`，**不询问**（接管是用户自己在手机上点的，灵妙这边没有需要保护的用户意图；而双写每多开一秒都有丢对话的风险），但会 toast 告知。查询时机是窗口重新获得焦点，不是常驻轮询——人不在的时候查没有意义。

  **发 SIGTERM 后必须继续消费 PTY 输出**，否则 CLI 跑不完 cleanup。A/B 实测：同一个 `busy` 态进程，读端持续消费时 registry 文件 0.46s 消失、进程干净退出；读端一停就是 25 秒后进程仍活、`~/.claude/sessions/<pid>.json` 残留着 `status:"busy"`。真因是 cleanup 阶段 CLI 还要往 pty 写（删 registry 就在 cleanup 里），读端不消费 → buffer 满 → `write` 阻塞。所以 `hand_off_task` 只发信号、由 exit monitor 善后，绝不照 `reset_task_process` 的顺序先摘 pty。这条写进了 AGENTS.md 的红线章节，并有回归测试 `draining_pty_lets_term_trap_finish_writing` 固化真因本身。顺带修正了首轮探测的误判——最初测出「busy 下 SIGTERM 被忽略」，其实是探测脚本自己发完信号就不读 fd 了；单次实验不足以下结论，A/B 才锁住真因。

  **`POST /handoff` 失败不回滚。** 进程已经没了，退不回去，所以状态仍置 `handed_off` 并提示用户去 CloudCLI 上手动接管——不尝试「重启本地进程」那种假回滚。

  **`handed_off` 要能抵抗迟到的状态事件。** 转走后子进程还要跑约 0.5s cleanup，而我们**刻意不摘 pty**（摘了 cleanup 会写阻塞），于是 `event_watcher::emit_active_status` 的 `child_handles` 守卫在这段窗口里仍为真——一个迟到的 hook 事件就能把状态覆盖回 `running`，并让 `updateTaskStatus` 把 `handedOffAt` 擦成 `undefined`。卡在决策点切走时尤其会踩：最后状态是 `input_required`，一个 `Stop` 事件就能穿过去重。现在 `shouldIgnoreTaskStatusTransition`（移到 `taskNormalize.ts` 以便单测）对 `handed_off` 挡掉一切活跃态 next，但放过三个合法出口。

  **附件的保留在两处执行点都要生效。** `release_plan` 说转走不删附件，但真正执行删除的是 `finalize_task_exit`，它只看「有没有放手标记」——而放手必须打这个标记（否则状态会被覆盖成 done/failed），于是表被静默绕过。根因是 `cancelled_tasks` 当初是 `HashSet<String>`，设计前提是「放手只有一种原因」。现改为 `HashMap<String, ReleaseKind>`，放手的原因从此有唯一真相，退出路径据此决定删不删。

  **未配置凭据时不杀进程。** 没有配置 UI，所以默认安装下凭据必然缺失。此前照常走流程的结果是「进程被杀 + 状态置 handed_off + CloudCLI 从未被标记」，用户的工作停在半空且不可逆。「失败不回滚」是针对「试过而失败」的取舍，不是明知不可能还去杀——现在在动进程之前先查一次 `cloudcli_config_status`，未配置就拒绝并提示去哪配。

  **本次没有配置 UI**（设置面板归 Spec A）。要启用接管，手写 `~/.lingmiao/cloudcli.json` 并 `chmod 600`：

  ```json
  { "baseUrl": "", "username": "<你的 CloudCLI 账号>", "password": "<密码>" }
  ```

  `baseUrl` 留空即走三级回退（配置 > `~/.cloudcli/local-server.json` 的 `url` > `http://127.0.0.1:3001`）。不配这个文件时「切到 WEB 会话」会报错、对账静默跳过，应用其余功能不受影响。

  **CloudCLI 端点的两处实测修正**：真实路径带 `/api/providers` 前缀，且三个接管端点全部走 `authenticateToken`（JWT Bearer，7 天过期）。漏掉前缀不会得到 404——SPA fallback 会返回 200 + 一整篇 HTML，然后在 JSON 解析处炸掉，归因成本比 404 高得多，所以前缀有测试锁着。Spec A（CloudCLI 设置面板）尚未落地，本次自带最小凭据存储：`~/.lingmiao/cloudcli.json`（权限 0600，含明文密码所以不进 `settings.json`），JWT 只在进程内缓存、401 时用凭据静默重登一次。

  **WEB 展示本次是占位而非内嵌 webview**：内嵌 webview 依赖 Spec A 的 token 获取与存储、webview 能力与服务地址配置，核查确认 Spec A 一行未落地。等它落地后把占位换成 webview 是一次独立的小改动。`cloudcli_handoff_eligibility` 对「未配置凭据 / 服务不可达 / 404 未索引 / `SESSION_NOT_FOUND`」一律返回「本轮无结论」而不报错——对账在每次窗口获焦时跑，而服务常态是不开的，每次刷一个错误会让 APP 不可用；404 尤其不能当成「会话已删除」，更常见的原因是 CloudCLI 的 watcher 还没索引到（6 秒轮询）。

- fix(markdown): 修复 markdown 预览里图片一律空白（只剩 alt 文字与边框）的问题。**根因有两层**：① 预览 HTML 直接 `dangerouslySetInnerHTML` 进主文档，`<img src="docs/images/logo.png">` 这种相对路径会按 webview origin（dev 下 `http://localhost:1420`、打包后 `tauri://localhost`）解析，自然 404——HTML 预览走 iframe + `toAssetPreviewUrl` 所以一直是好的，markdown 这条路缺了同样的转换；② `tauri.conf.json` 的 CSP `img-src 'self' data: blob:` 既不含 `asset:` 也不含 `https:`，即使改对了 URL 也会被拦，远程 badge 图（shields.io / Product Hunt）同样被这条挡住。现新增 `file-viewer/markdownAssets.ts`，在 DOMPurify 之后把本地 `<img>` 按「markdown 文件所在目录」解析成绝对路径再转 `asset://`（顺序不能反——DOMPurify 默认 URI 允许表没有 `asset:` 协议，先转会被整条剥掉），并把 `img-src` 放开到 `asset: http://asset.localhost https:`。相对路径支持 `./` / `../` 折叠、`%20` 单次解码、查询串与 fragment 剥离；绝对路径按**文件系统路径**而非 GitHub 式仓库根相对解析（本地预览没有仓库根概念）；remote / `data:` / 协议相对 / 锚点引用原样放过；一并清掉相对 `srcset`，否则它会盖掉刚修好的 `src`。

- fix(hooks): 修复 hook 目录与应用数据目录**分居**的问题。2026-06 改名漏改了 `hooks_dir()` / `events_root()`：hooks 与自有 claude-settings 落在 `~/.nezha/hooks`，而 `app_settings` 等模块走 `~/.lingmiao`。实测用户机器上 `~/.lingmiao/hooks` 里是 6 月的陈旧副本，真正生效的是旧目录。现统一复用 `storage::lingmiao_dir()`。两个目录里的文件都是瞬态的（脚本与 settings 每次启动 `atomic_write` 覆写、events 根目录启动时清空重建），故无需迁移；**旧目录保留不删**——老用户的 `~/.codex/config.toml` 里 marker 块可能仍指向旧路径，而 node 缺失时 `ensure_installed` 早退不会重写该块，此时删旧目录会让 hook 彻底失效且无任何报错。

- fix(terminal): 修复在设置里改「插入换行组合键」后，运行中的终端不生效、必须重启应用的问题。`TerminalView` 用裸字面量 `"nezha:app-settings-changed"` 注册监听，而所有 dispatch 侧发的是常量 `APP_SETTINGS_CHANGED_EVENT`（`"lingmiao:app-settings-changed"`），事件名不匹配。现统一走常量导入。

- refactor: 清理 2026-06 改名遗留的 nezha 命名——内部函数名与常量、`nezha-hook.mjs` → `lingmiao-hook.mjs`、CSS class 前缀、DnD MIME、window 自定义事件名、localStorage key、用户可见文案与文档。localStorage 的 6 个 key 带旧值回落（新 key 优先，缺失时读旧 key 并就地搬迁），其中 `rail-projects-ordered` 是一次性迁移哨兵，丢了会让 rail 排序迁移重跑、打乱用户手排顺序；`rg_rc_needs_line` 同时识别 rc 里的旧 `# added by nezha` 标记，避免每次兜底安装都追加一行 export。

  **刻意保留的 nezha 字样**（改了会破坏兼容或变成假信息，各处均有就地注释）：`tauri.conf.json` 的 `identifier`（改了等于用户数据与通知权限全部换位置）、`NEZHA_TASK_ID` / `NEZHA_EVENT_DIR` / `NEZHA_AGENT` 环境变量与 `_nezha_managed` / Codex 块标记（已注入用户全局配置的契约，改名会让应用认不出自己注入的 hook、或让存量 hook 收不到 task id）、`config.rs` 的项目级 `.nezha` legacy 迁移路径与 `storage.rs` 的 `~/.nezha` → `~/.lingmiao` 全局迁移（删了老用户配置与项目列表读不到）、`notification.rs` 的 `nezha.hanshutx.com`（真实外部服务端点）、README badge 与致谢里指向上游 `hanshuaikang/nezha` 的链接（事实陈述）。

- fix(new-task): 快捷技能标签的 slash 名补上 `aib:` 插件前缀（`/aib:superpowers-brainstorming`）。此前缺前缀的 `/superpowers-brainstorming` 匹配不到任何技能，点了没反应——slash 命令实际格式是 `/{plugin}:{name}`，与 `AUTO_ROUTE_SLASH`（`/aib:go`）同源。顺带收紧 `stripAutoRoutePrefix` 的边界判定：技能头与路由头同以 `/aib:` 开头，裸 `startsWith` 会把将来的 `/aib:go-deep` 腰斩成 `-deep`。

- feat(agent): 新建任务可按**单个任务**指定模型、思考深度与 1M 上下文，全部以 CLI 参数传入（`--model` / `--effort`），不写 `~/.claude/settings.json`，与设置面板里那套「三档模型 + 1M 开关」的全局默认互不干扰（命令行优先级更高）。候选模型为**代码内固定表**（`src/config/claudeModels.ts`，15 条：Claude opus/sonnet/haiku 四档 + grok / gpt / deepseek / glm 各线路），不走网关 `/v1/models`——该端点是 OpenAI 兼容接口，既不含 Claude 模型也漏掉 deepseek / glm。**默认即 `claude-opus-5-5`**，取消「智能体默认」这一档，未选等于显式传 opus-5-5。1M 按 Claude 的 `<model>[1m]` 后缀约定编码（非独立 flag），除 haiku 两档外全部支持；因此不新增 Task 字段、随 `task.model` 一起持久化，resume / fork 自动沿用，切到 haiku 时自动去掉后缀。Codex 的任务模型配置（手填 + 本地 RPC 一次性初始化）保持不变。

- feat(new-task): 快捷技能标签改为「点一下直接填」——不再弹二次参数框，点击后技能头与字段模板直接写入下方编辑区，光标落在首个待填字段，用户就地改。悬停标签弹出填法气泡（逐字段说明含义、必填标记、候选值），用不上的行直接删。原弹窗里的「优化提示词」独立成编辑区下方按钮，只改正文、保住 slash 头不被模型改写。移除 `QuickSkillDialog` 与仅供它使用的 `ComboBox`。

- chore(agent): 暂时隐藏 Happy agent 的全部用户入口（新任务 agent 选择器、设置对话框 Happy 面板、右栏 Happy 会话面板），一键初始化不再预装 happy-coder。代码、后端命令、i18n 文案与测试全部保留；存量 happy 任务的恢复、会话回放、「在浏览器中打开会话」照旧可用。开关为 `src/featureFlags.ts` 的 `HAPPY_ENABLED`，改回 `true` 并放回 `lingmiao_init.rs::NPM_PACKAGES` 的 `"happy"` 即完整恢复。

- feat(happy): 删除任务时同步**永久删除**对应 happy 服务端会话（`DELETE /v1/sessions/{cuid}`），web/app 同步消失、不可逆。新增 `happy_delete_session` command（对 404 幂等视为成功——会话已不存在即达成目的；仅 401 及其它非 2xx 算失败）；`deleteTasks` 对 `agent==="happy"` 且有 `happySessionId` 的任务发起删除。删除失败仅告警不阻断本地任务删除（会话可能已在别处删除）。与 archive（软隐藏、可 resume 解归档）区分：delete 后无法恢复。

- fix(happy): 修复 happy 任务恢复后与原会话「完全脱节」（每次 resume 都开全新会话）的问题。**根因**：happy CLI 主入口按 `args[0]` 精确匹配 subcommand（`resume`/`auth`/…）。此前 resume 复用了 run 的 `build_happy_cmd`，会在命令最前塞包装 flag（`--yolo` 或 `--permission-mode <x>`），拼成 `happy --yolo resume <cuid>`——`args[0]` 变成 flag、匹配不上任何 subcommand，happy 遂落入默认「包装 claude」模式起一个全新会话，`<cuid>` 被丢弃。现新增专用 `build_happy_resume_cmd`，构造纯粹的 `happy resume <cuid>`（resume 紧跟 program、无任何前置 flag）；权限模式对 resume 无意义（重连既有会话，权限沿用原会话 metadata）。验证：`happy resume <cuid>` 本就走完整重连（`buildResumeLaunch` + `buildReconnectEnv` 注入 `HAPPY_RECONNECT_*`），问题纯在 nezha 传参顺序。
- feat(happy): 「标记完成」重新映射到 happy 会话归档（等价 web/mobile 的 Archive）：先打服务端 `POST /v1/sessions/{cuid}/archive` 把会话移入「已归档」，再 `complete_task` 以 **SIGTERM** 优雅终止子进程清 running 僵尸态。归档与 resume 不冲突——`happy resume <cuid>` 走 `buildReconnectEnv`，reconnect 分支自动置 `lifecycleState=running`、清 `archivedBy`，且 `resolveLocalReconnectableSession` 只按 cuid 匹配不过滤 archived，故归档后仍可 resume 并自动解归档。archive 失败仅警告、不阻断完成。（修正上一版：上一版误判 archive 是 resume 脱节根因而将其删除，实为命令行参数问题，archive 无辜，现恢复。）
- fix(happy): 修复 happy 任务会话发现抓到「废弃 claude session」导致回放打不开的问题——happy 启动早期可能先报一个从不落盘的临时 session，约 1-2 分钟后才切到真正落盘的 session。此前 watcher 抓首个 hook 即认领，踩中换 id 场景就存了不存在的 transcript 路径。现改为采信 `Claude session ID changed` 链的最新目标、且只认 transcript 已落盘的 hook，发现窗口 30s→120s。
- fix(happy): happy 任务进入终态（done/failed/cancelled）且已发现 claude transcript 时，自动把 agent 降级为 claude——修复此前完成后仍以 happy 身份显示、被 UI 各处 claude/codex 二分判断误当 Codex（图标、标题、会话回放分支全错）的问题。未发现 claudeSessionId 的 happy 任务保持不变。存量已完成 happy 任务一并迁移。
- feat(session): 会话回放中超长文本块（如加载的技能文件、长正文/用户消息）默认折叠到约 3 行并带底部渐隐遮罩，附「展开/收起」开关——仅当内容明显很长（约 10 行以上）才触发，中短回复照常完整显示；thinking/tool_use 既有折叠不受影响。
- fix(task-name): 会话标题生成统一改用 Claude haiku 模型（不再分 agent 类型走 codex 子进程兜底），且强制输出简体中文（提示词模板新增中文约束，英文/混合输入也译为中文标题）；放开 happy 任务命名（此前报 Unsupported agent）；任务启动时若无标题，基于 prompt 静默自动生成一个（失败不打扰，用户仍可手动重生成）。无 `ANTHROPIC_API_KEY` 时手动命名直接报错提示配置（不再兜底 codex），自动命名静默跳过。清理 codex 子进程命名链路 dead code。
- feat(happy): happy 设置面板完善——修复 daemon 关闭态启动失败（spawn 补 PATH 注入，解决 nvm 安装的 happy 找不到 node）；daemon 控制补全启动/关闭/重启三态；环境变量默认值改为 nexus（server=happy-api.nexus.lingmiaoai.com、webapp=happy.nexus.lingmiaoai.com）并对未配机器主动补配（happy 子进程与 daemon 均注入 resolve 后的值）；两个 URL 输入框 placeholder 显示实际生效地址。
- feat(new-task): 新建任务界面顶部新增快捷技能标签（头脑风暴/写计划/系统调试/TDD/绘图/画技术图/深度搜索/代码评审）——点击弹窗收集结构化参数，自动拼装含技能引用的提示词填入输入框；下拉项均支持自由输入，基础分支动态探测；可选用 haiku 一键优化提示词。
- refactor: 移除「代码索引」按钮及 acemcp 后端服务整套（含 acemcp-node npm 包与专属辅助函数下线）；「记忆」功能保留不受影响。
- feat(init): 清退 UIUX Pro Max 市场与插件（已并入 AIB 体系），初始化同步时自动卸载（卸载插件 + 移除市场 + 清插件缓存，幂等）。
- feat(market): 插件市场支持按单个市场 / 单个插件「更新」(安全) 与「硬重置」(删缓存重拉)；修复旧「重新添加」无谓卸载插件的问题。
- feat(global-rules): 启动时后台自动同步全局 AI 工具规则——从 aib 插件 `aib-base-rules/SKILL.md` 读正文（剥 frontmatter），全量覆盖写 `~/.claude/CLAUDE.md`、`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md`，并删废弃目录 `~/.claude/rules/`；同时维护 `~/.claude/.gitignore`（追加 `.git-credentials`）。
- feat(gitignore): 打开/切换项目时自动维护项目根 `.gitignore`（增量追加 12 组规则 + `git rm --cached` 移出误追踪文件，幂等）；`.lingmiao/` 仅忽略 attachments 与日志，保留 config.toml 可提交。
- fix(resume): happy 任务完成后的恢复（resume/reconnect）改为以 claude 身份续接（`claude --resume`），修复此前 `happy resume` 重开新会话、完成后回放显示不出内容的问题；happy 未发现 claude 会话时恢复按钮置灰。
- feat(config-upload): 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），复用 common_config 加密逻辑（随机 IV），替代 dev-helper TS 脚本。
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）。
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。
