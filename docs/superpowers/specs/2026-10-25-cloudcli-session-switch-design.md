# 灵妙 ↔ CloudCLI 会话驱动权切换

> **局部取代说明（2026-11-22）**：APP 退出定开双向同步与驱动权交接的目标已由 [ADR-0001](../../decisions/0001-thin-client-and-cloudcli.md) 确认，尚未实施。本文保留为旧实现的设计证据，不再作为继续扩展该交接链的目标；在旧代码完成退役前，进程退出、附件保护等现有约束仍适用。CloudCLI 官方原有能力保留，不能按 handoff 关键词一并删除。

> 2026-10-25 · 对应需求：会话界面「终端会话 / WEB 会话」切换 + 双向接管

## 一句话

让一条 Claude 会话的驱动权在灵妙的本地 PTY 和 CloudCLI 之间来回交接，这样人离开电脑后能在手机上接着盯进度、做决策，回到电脑前又能接回本地终端。

## 动机

灵妙里跑着的 claude 任务，人一离开电脑就断了。转录文件还在写，但没人能看、更没人能答——遇到 `AskUserQuestion` 这类决策点，任务就卡在那里直到人回来。

CloudCLI 已经能在 web/手机上渲染本机的 claude 会话（两边读同一个磁盘文件），但**只能看不能答**：决策面板的唯一来源是 CloudCLI 自己驱动 run 时 `canUseTool` 回调产生的 `permission_request` 帧，外部 CLI 的决策点活在它自己的进程里。

所以缺的不是「展示」，是「驱动权」。

## 边界：切换 vs 交接

**本设计只做本机的「切换」。**

切换之所以成立，全靠三个前提：两边读同一个工程目录、同一条转录文件、同一个 git 工作区。驱动权换手时没有任何东西需要搬动，会话状态全在磁盘上。

远程机器上这三个前提都不成立——目录可能不存在、代码可能没检出、上下文是另一台机器的。那不叫切换，叫**交接**：需要通知远程确认工程目录是否存在、必要时先检出、然后接手提示词往下跑，反向同理。

交接是另一个需求（偏 remote-control 性质），**不在本设计范围内**。本文档里出现的「远程」一词仅指 CloudCLI 服务跑在远端，而非会话跨机器迁移。

## 交付范围（已决定）

**本次只做灵妙侧，且不做内嵌 webview。**

| 项 | 本次 | 理由 |
| --- | --- | --- |
| 灵妙里切走（SIGTERM + `handed_off`） | ✅ 做 | 不依赖任何未落地的前置 |
| focus 对账 + 自动放手 | ✅ 做 | 同上，且这是双写漏洞的防线 |
| 接管回来（resume） | ✅ 做 | 复用已有 `resume_task` |
| WEB 展示 | ⚠️ 降级 | 不做内嵌 webview，改为会话界面给「已转 CloudCLI」占位 + 外部浏览器链接（`opener` 插件已在 `Cargo.toml`） |
| CloudCLI 侧「强行接管」 | ❌ 不做 | 需求文档写到 `claudecodeui/.lingmiao/prompts/`，由那边实现 |

**为什么 WEB 展示降级**：内嵌 webview 依赖 `2026-10-24-cloudcli-settings-design.md`（Spec A）的 token 获取与存储、webview 能力、服务地址配置。核查确认 Spec A 一行都没落地——`src-tauri/src/cloudcli.rs` 不存在、`src/` 与 `src-tauri/src/` 全局 grep `cloudcli` 命中 0、`Cargo.toml` 只有 `opener`/`dialog`/`single-instance` 无 webview 能力、`~/.lingmiao/cloudcli.json` 不存在。等 Spec A 落地后再把占位换成内嵌 webview，那是一次独立的小改动。

**为什么 CloudCLI 侧不在本次**：跨应用终止进程是整个设计里唯一越界的动作，两个仓库同时改会让改动难以回滚。注意方向 B 的**对账逻辑本次照做**——它与「自动放手」是同一条代码路径，不依赖 CloudCLI 的新能力。

## 目标

- 人在电脑前：在灵妙的会话界面上一键把驱动权交给 CloudCLI，或接回来
- 驱动权被 CloudCLI 抢走时（无论是否杀了本地进程），灵妙能发现并自动放手，不留双写窗口
- 回到电脑前：灵妙能发现任务已被转走，并提供接回入口
- 切走后灵妙侧的会话仍可查看（只读）

## 非目标

- 不做跨机器的会话交接（见上节「边界」）
- 不做内嵌 webview（见「交付范围」）
- 不做 WEB 模式下的输入。灵妙侧 WEB 会话是只读的
- 不抢救已经提出未回答的决策。resume 时模型会重新决定要不要问、怎么问（实测会原样重问，见「已验证的地基」第 4 条）
- 不改 CloudCLI 的 `handed_off_at` 锁语义。它是协作标记而非强制锁，上游已明确这是有意取舍
- 不自动化「用户自己在终端里开的会话」的接管。那种情况没有程序能代表用户放手

## 反目标（即使技术上跑通了也算失败）

- **静默丢对话。** 两个活进程同时写一条转录会让父子链分叉，CloudCLI 的 `dropSupersededPromptBranches` 会静默丢弃其中一支。任何时候都必须保证只有一方在驱动
- **任务显示成「已取消」。** 转走不是取消。用户看到 cancelled 会以为工作没了
- **不可逆操作没有提示。** 切走会终止本地进程、丢掉当前这一轮，这件事必须在点之前说清楚
- **逆向 CLI 的内部协议。** 见「被否决的方案」第 2 条

## 已验证的地基

2026-10-25 在 claude CLI 2.1.310 上实测（起真 PTY 跑到权限决策点 → SIGTERM → resume）。这四条是整个设计的承重墙：

**1. 决策点的 registry status 是 `waiting`，不是 `busy` 也不是 `idle`。**

```json
{ "status": "waiting", "waitingFor": "permission prompt" }
```

CloudCLI 的 `claude-cli-liveness.service.ts` 这两个字段都没读，白名单只认 `idle`。所以**卡在决策点的**会话在 CloudCLI 眼里是「未知状态，拒绝接管」——行为是安全的，但语义上 `waiting` 恰恰最该可接管（进程活着，什么都没干，就等人答）。

> ⚠️ **这条只覆盖「卡在决策点」一种状态，不能推广成「CloudCLI 抢不走灵妙的会话」。** 灵妙任务跑完一轮停在提示符上时 status 是 `idle`，而 `idle` 在白名单里——见下面「双写漏洞」一节。

**2. SIGTERM 后 registry 文件被 CLI 自己删掉。**

进程 3 秒内干净退出，转录不截断反而补了 `cost-state` / `last-prompt` 元数据（59 行 → 62 行），说明 cleanup 跑完了。

这条是最关键的发现：**它意味着「持有方放手」这个动作本身就让会话变成 CloudCLI 眼里 `isTakeoverSafe(undefined) === true` 的合法候选**。灵妙切走时不需要 CloudCLI 提供任何新接口。

**3. resume 会给悬空的 tool_use 自动补合成 tool_result。**

卡在决策点时，转录末尾是一个没有 `tool_result` 的悬空 `tool_use`。resume 时 CLI 自己补上：

```
[Tool call interrupted: the session ended before this call's result was
recorded, so its outcome is unknown. Check whether it took effect before
relying on it or running it again.]
```

所以消息序列合法，resume 不报错。实测 52k 词元、51k 缓存命中，上下文完整带回。

**4. resume 后决策原样重新出现。**

同样的 Write、同样的内容、同样的 Yes/No 三选项。

> 第 3、4 条合起来印证了需求提出时的假设：「丢选项、resume 重新跑出来」不只是可接受，它就是 CLI 的实际行为。

**附带结论**：CLI 收到 SIGTERM 后会跑 cleanup，但那条合成 tool_result 自己也警告了「这次调用是否生效未知」。所以切走后第一件该做的事是看 git diff——如果 agent 正在写文件的中途被终止，文件可能半完成。

**5. `busy` 态补测（2026-10-25 实测，补齐「必须实测」第 1 项）：registry 消失的前提是 SIGTERM 后继续消费 PTY 输出。**

A/B 两分支各跑一次，唯一变量是 SIGTERM 后读不读 `fd`：

| SIGTERM 后 | registry | 进程 |
| --- | --- | --- |
| 持续 `read(fd)`（drain） | **0.46s 消失** | 已退出 |
| 停止读（stall） | **25s 仍在**，`status: "busy"` 残留 | 仍存活 |

真因：cleanup 阶段 CLI 仍要往 pty 写，读端不消费 → buffer 满 → `write` 阻塞 → cleanup 跑不完，而删 registry 就在 cleanup 里。

> ⚠️ **这是对实现的硬性约束**：`hand_off_task` 必须保持 pty reader 与 master 存活，只发信号、由 exit monitor 善后——**不得**照 `reset_task_process`（`pty.rs:1364`）的顺序先 `remove_pty_handles` 再 kill。灵妙的 `spawn_pty_reader` 常驻，生产路径天然落在 drain 分支；但顺序写错就会复现 stall，表现为「CloudCLI 上看不到可接管」，且会话困到 60 分钟信任窗口过期，极难归因。
>
> 顺带修正首次探测的误判：最初测出「busy 下 SIGTERM 被忽略」，是因为探测脚本 SIGTERM 后停止读 fd。单次实验不足以下结论，A/B 才锁住真因。

## 双写漏洞：CloudCLI 不杀进程也能抢走

**这是本设计必须解决的核心问题，不是未来风险。** 链路现在就通，不需要任何新代码。

事实链（全部已核实）：

| 环节 | 事实 | 位置 |
| --- | --- | --- |
| 白名单放行 `idle` | `HANDOFF_SAFE_STATUSES = new Set(['idle'])` | `session-handoff.service.ts` |
| 灵妙不注入 entrypoint | `src-tauri/src/` 全局 grep `CLAUDE_CODE_ENTRYPOINT` 命中 **0**，CLI 落默认值 `cli` | — |
| 灵妙的会话确实是 `cli`/`idle` | 本机实时抓到 `pid=40319 ep=cli status=idle kind=interactive` | `~/.claude/sessions/` |
| 接管不动进程 | `handOffSession()` 只做 `markSessionHandedOff()` + 广播 | `session-handoff.service.ts` |
| 前端 5s 轮询即可点 | `canHandOff` 为真就渲染接管按钮 | `useSessionHandoff.ts` |

合起来：**CloudCLI 可以标记自己拥有灵妙正在持有的会话，而灵妙的 PTY 还活着、writer 还在、用户随时能继续输入。** 两个活写者指向同一条转录，正是 `dropSupersededPromptBranches` 静默丢一支的前提——本设计反目标的第一条。

### 决定：自动放手

灵妙对账时若发现「CloudCLI 报 `handedOffAt` 非空」而「自己仍持有该任务的活子进程」，**立即 SIGTERM 自己的子进程并置 `handed_off`**，不询问。

理由：接管是用户自己在手机上点的，灵妙这边没有需要保护的用户意图；而双写窗口每多开一秒都有丢对话的风险。

代价要如实承认：用户可能正坐在电脑前对着那个终端打字，然后进程突然终止。这个代价是可接受的，因为触发条件是用户自己在另一端点了接管。

### 对账谓词（修正）

原先写的谓词是错的：

```
❌ registry 文件不存在 且 handedOffAt 非空
```

这个条件在「不杀进程就抢」的情况下永不成立——registry 文件好好地在。正确的谓词是**只看归属，不看进程**：

```
✅ handedOffAt 非空 且 任务状态仍是活跃态
   → 若自己还持有活子进程：SIGTERM，然后置 handed_off
   → 若已无活子进程：直接置 handed_off
```

两个分支都走到 `handed_off`，区别只在要不要先杀进程。这也是为什么方向 B 的对账逻辑本次就能做完——它和方向 A 共用这条路径。

## 两个方向，互不对称

场景不对称，所以机制不对称。这是设计的核心取舍。

### 方向 A：人在电脑前 → 在灵妙里切

人就在电脑前，在 APP 里来回切是最自然的。

```
会话界面点「切到 WEB 会话」
      ↓
二次确认（说明：会终止本地进程，当前这一轮会丢）
      ↓
灵妙 SIGTERM 自己的 claude 子进程
      ↓
CLI 自己删掉 registry 文件（实测 3s 内）
      ↓
任务状态置 handed_off
      ↓
调 CloudCLI POST /sessions/:id/handoff 标记归属
      ↓
会话界面切到 WEB 模式（内嵌 webview + 注入 token 免登录）
```

**这个方向 CloudCLI 零改动。** 靠的是地基第 2 条：registry 文件消失后会话自动成为合法候选。

### 方向 B：人不在电脑前 → 在 CloudCLI 上强行接管

人不在电脑前，所以**不做请求-响应，不等确认**。那些环节在人不在时都是空转。

CloudCLI 对「有活进程持有、当前只能只读」的会话显示「强行接管」，点下去直接终止那个 pid 并接管。

这是整个设计里唯一一处跨应用终止进程，所以有硬性约束：

- 按钮文案必须写明后果（会终止本机正在跑的进程、当前这一轮会丢），**二次确认在 CloudCLI 这边做**——点的人就在现场，确认是有意义的
- 只能终止 `entrypoint === 'cli'` 的进程。CloudCLI 自己 Shell 视图起的进程不在此列（它已经在注入 `CLAUDE_CODE_ENTRYPOINT=cloudcli-shell`）
- 终止后必须**等 registry 文件消失再标记接管**，不要抢跑
- 没有「灵妙没响应就强来」的兜底分支——方向 B 本身就是强来，不需要降级路径

> CloudCLI 侧的具体改动写在单独的需求文档里（`claudecodeui/.lingmiao/prompts/`），本文档只定义灵妙这边依赖它的哪些行为。

### 回到电脑前：对账与接回

人回到电脑前，灵妙需要发现「这个任务已经不在我手上了」。

**查询时机是窗口重新获得焦点**（`getCurrentWindow` 在 `App.tsx:5` 已引入），不是常驻轮询——人不在的时候查没有意义。

对账谓词与自动放手见上文「双写漏洞」一节。到达 `handed_off` 后，会话界面显示「已转 CloudCLI」占位 + 外部浏览器链接，并给出「接管回来」按钮。

**接管回来遇到对方正在跑一轮**：等，不抢。CloudCLI 的 `handback` 在有 run 在跑时返回 `409 RUN_IN_PROGRESS`，灵妙据此显示「CloudCLI 正在执行，稍后可接回」。

理由：CloudCLI 那边是用户自己在手机上操作的，不存在抢的必要，等几十秒就行。而 CloudCLI 的 run 是进程内的，强行打断比终止一个外部进程麻烦得多。

**接回的执行方式**：灵妙直接帮用户 `resume`，不像 CloudCLI web 端那样给一行命令让用户自己复制。灵妙是桌面应用，本来就有 `resume_task`，没理由让用户手动贴命令。

## WEB 会话模式

### 只读是结构性保证，不是约定

`SessionView` 只接收一个 `sessionPath` prop，**没有任何输入通路**——不像 `RunningView` 那样持有 PTY 写入器。所以 WEB 模式下不可能发生双写。

挂载点有**两处**（`RunningView.tsx:779` 和 `:812`），改渲染分支时都要照顾到。

### 两个模式的分工

容易混淆的一点：**纯「看」不需要切 WEB。** 灵妙的解析器能完整渲染 CloudCLI 写的 jsonl（两边读同一个文件，已实测）。

WEB 模式的真正价值是**能操作决策面板**。那个面板只在 CloudCLI 驱动会话时出现（靠 `canUseTool` 回调），灵妙渲染 jsonl 渲染不出可点的面板。

| 模式 | 看什么 | 能做什么 |
| --- | --- | --- |
| 终端会话 | 本地 PTY 的实时输出 | 输入、回答决策 |
| WEB 会话 | CloudCLI 的会话页 | 在手机上做决策（灵妙内只读） |

### 显示方式

内嵌 webview 指向 CloudCLI 对应会话页，注入 token 免登录。

> 这里与 `2026-10-24-cloudcli-settings-design.md`（Spec A）有依赖：token 的获取与存储（`~/.lingmiao/cloudcli.json`）、webview 的打开方式、服务地址配置，都归 Spec A。本设计假定那些已就位。

## 数据模型改动

### 新增 TaskStatus 值 `handed_off`

`cancel_task` 现在 emit `cancelled`，显示成「已取消」是错的——转走不是取消，工作还在继续，只是换了地方。

需要同步改的地方（前三处是硬要求，漏一处就出 bug）：

| 位置 | 改什么 | 后果 |
| --- | --- | --- |
| `src/types.ts:141` | `TaskStatus` 加 `"handed_off"`（现有 10 个值，含文档表格外的 `awaiting_review`） | — |
| `src/types.ts:211` | `STATUS_LABEL` 加对应文案 | 这是 `Record<TaskStatus, string>`，不加编译不过 |
| `src/types.ts:224` | `isActiveTaskStatus` **不含** `handed_off` | 见下节，含了会被 `normalizeTasks` 吃掉 |
| `src/App.tsx:190` | `normalizeTasks` 显式跳过 `handed_off` | 不跳会被改写成 `interrupted` |
| `src-tauri/src/storage.rs:62` | `status` 是 `String`，无需改类型 | 但要确认序列化/反序列化路径不做白名单校验 |

> AGENTS.md 明确要求 `types.ts` 和 `storage.rs` 的 Task 结构必须同步更新，否则新字段序列化时静默丢弃。这里 `status` 是 `String` 所以不涉及字段增减，但**存量任务的状态值迁移**要考虑：`~/.lingmiao/` 是用户数据，不能静默损坏。

### `handed_off` 不进 `isActiveTaskStatus`（并须在 normalizeTasks 里显式跳过）

`App.tsx:190` 的 `normalizeTasks` 会把「活跃状态 + 无活子进程」的任务**一律改写成 `interrupted`**（`:200` 的早退条件 + `:219`）。而转走后的任务恰好就是这个形状——`handed_off` 一旦进 `isActiveTaskStatus`，重启后会被静默吃掉变成 `interrupted`，归属信息丢失。

所以两件事都要做：

1. `isActiveTaskStatus` **不含** `handed_off`
2. `normalizeTasks` 开头显式跳过 `handed_off`（防止将来有人把它加进活跃态时踩坑）

> 这一条推翻了本文档初稿的倾向（原写「我的倾向是算活跃」）。核实 `normalizeTasks` 的改写逻辑后改正。

### 状态机的出口

`handed_off` 有两个入口（主动切走、对账发现被抢）和三个出口：

| 触发 | 去向 | 说明 |
| --- | --- | --- |
| 灵妙点「接管回来」 | `running`（走 resume） | 正常路径 |
| CloudCLI 报 `handedOffAt` 变回 `null` | **`interrupted`** | 用户在手机上点了 CloudCLI 自己的「交回」。此时本地既无进程也无人驱动，语义正是「没人在驱动，等你接」——与现有 `interrupted` 一致，用户点 resume 即接回 |
| CloudCLI 上任务跑完 | **`interrupted`** | 同上。灵妙无法区分「跑完了」和「交回了」，两者都表现为 `handedOffAt` 变 null 或会话不再被驱动，收敛到同一个出口 |

**不新增 `handed_back` 状态。** 复用 `interrupted` 的语义已经准确，而每多一个 `TaskStatus` 值就要同步 `STATUS_LABEL`、`isActiveTaskStatus`、排序、徽章、通知多处，收益不足。

### 记录转走时间

需要一个字段记录何时转走的，用于 UI 显示和对账。沿用 CloudCLI 的命名 `handedOffAt`。

**注意时间格式**：CloudCLI 的 `handedOffAt` 经 `normalizeSessionRow` 归一化后是标准 ISO（带 `Z`），可直接 `Date.parse`。这是上游在第二轮修复里改好的——早期版本是 SQLite 裸格式，`Date.parse` 会偏一个时区。

## 依赖的 CloudCLI 契约

已实测确认（`@cloudcli-ai/cloudcli@1.37.5.3`）：

| 端点 | 用途 | 实测成本 |
| --- | --- | --- |
| `GET /sessions/:sessionId/handoff-eligibility` | 单会话查「能否接管/交回」 | 1.60ms / 216 B |
| `POST /sessions/:sessionId/handoff` | 标记归属给 CloudCLI | — |
| `POST /sessions/:sessionId/handback` | 交回，返回 `resumeCommand` + `cwd` | — |
| `GET /sessions/:sessionId` | 会话详情，含 `handedOffAt` | 6ms / 0.4 KB |

`handoff-eligibility` 的响应：

```json
{ "sessionId": "...", "canHandOff": true, "canHandBack": false,
  "handedOffAt": null,
  "live": { "pid": 40319, "status": "idle", "statusUpdatedAt": 1792896213559 },
  "reason": "OK" }
```

`reason` 取值：`OK` / `SESSION_BUSY` / `RUN_IN_PROGRESS` / `SESSION_NOT_FOUND`。不含 `ALREADY_HANDED_OFF` / `NOT_HANDED_OFF`——那两个描述的是反方向，由两个布尔值表达。

**不要用 `GET /sessions/handoff-candidates`**：实测本机返回 24194 条 / 6.39 MB（上游已截断到 200 条 / 56.7 KB，但语义上它回答的是「有什么可接管」，不是「这一个能不能接管」）。灵妙知道自己每个 task 对应哪个 sessionId，该用单查。

**id 映射**：灵妙 Task 的 `claudeSessionId`（`types.ts:173`）就是 jsonl 文件名，等于 CloudCLI 的 `providerSessionId`。已实测两者相同——CloudCLI 的 `createSession()` 对外部发现的会话把 `session_id` 和 `provider_session_id` 两列都写成 provider 原生 id。

> ⚠️ **但接管三个端点不做 providerSessionId 回退。** `getHandoffEligibility()` 和 `requireHandoffSession()` 都只走 `getSessionById()`，而 `GET /sessions/:id` 反而有 `getSessionByProviderSessionId` 回退。一旦两个 id 分叉（理论上 CloudCLI 自己发起的会话会先给 app id、再在 run 中途收到 provider id），接管端点会直接 404。灵妙传的是 provider 原生 id，所以对「灵妙起的会话」这条路是通的；但 404 的处理不能当成「会话已删除」——更常见的原因是 watcher 还没索引到（6 秒轮询），应当重试。

**WS 帧的判别字段是 `kind` 不是 `type`**（`kind` goes down, `type` goes up，见 CloudCLI 的 `docs/architecture/01-websocket-transport.md:36`）。灵妙目前没有 WS 客户端（前端从未用过 `WebSocket`，Rust 侧只有 `reqwest` 无 WS 依赖），如果实现者选择监听 `session_upserted` 而非 focus 时查询，需要新引依赖——不推荐，focus 时查已经够了。

## 约束

- **不引入外部状态库**，状态存活在 `App.tsx` 通过 props 下传（AGENTS.md）
- **不写 `style={{}}` 行内样式**，进 `src/styles/` 模块（AGENTS.md）
- **新增 Tauri 命令必须在 `lib.rs::invoke_handler!` 注册**，涉及网络/进程/文件 I/O 必须包 `spawn_blocking`（AGENTS.md）
- **不碰终端性能红线**。本设计不触及 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts` 的任何写入或 IME 路径
- **HTTP 复用 `reqwest`**，`happy.rs:233` 已有本地服务调用的先例可参照
- **CSP 不要改**。独立 webview 窗口加载远程 URL 不受主窗口 CSP 约束（这一点在 Spec A 里踩过，不要重复）

## 留给实现者的判断

- 切换器的具体视觉形态（Tab / Segmented Control / 开关），以及放在会话界面的哪个位置
- 对账的具体触发策略：只在 focus 时查，还是 focus + 打开会话时各查一次
- 存量任务迁移：是否需要，以及放在哪一层做
- `handed_off` 任务的 worktree 处理：转走后 worktree 还在，diff 统计还要不要继续算
- 二次确认对话框的文案（但必须包含「会终止本地进程」和「当前这一轮会丢」两点）
- 「已转 CloudCLI」占位的视觉形态，以及外部链接的 URL 拼法（服务地址暂时可硬编码 `127.0.0.1:3001` 或读一个简单配置，等 Spec A 落地后换成正式配置）
- 切走失败时的回滚：SIGTERM 成功但 `POST /handoff` 失败怎么办。**我的判断是不回滚**——进程已经没了，退不回去；状态仍置 `handed_off` 并提示用户手动在 CloudCLI 上接管。实现者若有更好的方案可替换，但不要尝试「重启本地进程」那种假回滚

## 必须实测、不要推理的风险点

| 项 | 为什么必须测 |
| --- | --- |
| SIGTERM 后 registry 文件在**所有情况下**都消失 | 整个方向 A 的地基。本次只测了「卡在权限提示」一种状态，`busy`（agent 正在跑）时未测。如果某种状态下 CLI 没来得及清理，会话会被困在「有活进程」直到 60 分钟信任窗口过期 |
| agent 正在写文件时被 SIGTERM，文件是否半完成 | CLI 自己的合成 tool_result 警告了这一点。需要知道最坏情况，决定要不要在 UI 上提示用户检查 git diff |
| 灵妙的 `SessionView` 在 CloudCLI 追加同一个 jsonl 时是否自动刷新 | 两个进程写一个文件。如果不刷新，WEB 模式切回终端模式后用户看到的是旧内容 |
| webview 注入 token 后 CloudCLI 的会话页能否直达指定会话 | 需要确认 URL 形式，以及未登录态下会不会先跳登录页再跳回 |
| `handed_off` 状态下 resume 回来后，`claudeSessionId` 是否仍然对得上 | resume 是新进程新 pid，但 session id 应该不变。要确认，否则对账会错 |

## 验收

功能路径（每条都要有真实操作的证据，不接受「代码看起来对」）：

1. 本地跑一个任务 → 切到 WEB 会话 → 确认本地进程已退出、registry 文件已消失、CloudCLI 上该会话 `handedOffAt` 非空
2. 在 CloudCLI 上给该会话发一条消息 → 确认决策面板正常出现并可点
3. 切回终端会话 → 确认灵妙起了新 claude 进程、上下文完整（对话历史能看到切走前的内容）
4. 卡在决策点时切走 → 确认 resume 后决策重新出现
5. CloudCLI 正在跑一轮时点「接管回来」→ 确认显示「稍后可接回」而不是报错或静默失败
6. **双写漏洞的防线**：本地任务跑完一轮停在 `idle` → 在 CloudCLI 的接管横幅上点接管（**不杀进程**，现在就能复现）→ 回到灵妙 → 确认 focus 后灵妙自动 SIGTERM 了自己的子进程并置 `handed_off`。这条是本次最关键的验收项
7. 在 CloudCLI 上点「交回」→ 回到灵妙 → 确认状态变成 `interrupted` 而不是卡在 `handed_off`
8. `handed_off` 任务重启 APP 后状态不变（验证没被 `normalizeTasks` 改写成 `interrupted`）
9. 任务列表里 `handed_off` 任务的显示文案不是「已取消」

回归：

- `pnpm build`（tsc 类型检查会抓出 `STATUS_LABEL` 等穷举处的遗漏）
- `pnpm test`
- `pnpm lint`
- 存量任务打开后状态显示正常（迁移没损坏数据）
