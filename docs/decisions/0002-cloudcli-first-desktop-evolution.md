# ADR-0002：灵妙 APP 下一代架构演进（CloudCLI 化与本机运行环境管理）

- 决策日期：2026-11-27
- 决策状态：D01–D06、D07.1 已确认；其余专题待讨论
- 实施状态：未实施；目前仅记录决策，尚未修改业务代码
- 实施分支：`feat/lingmiao-next`；长期 Draft PR，目标 main
- 基线：`be3eacdf1874bcfc4bd1c774c42d0700a5101184`
- 关联：[APP ADR-0001](0001-thin-client-and-cloudcli.md)、[Harness ADR-0010](https://github.com/ripotala2024/lingmiao-marketplace/blob/main/docs/decisions/0010-thin-app-and-cloudcli-boundaries.md)、[CloudCLI ADR-0001](https://github.com/ripotala2024/cloud-cli/blob/main/docs/decisions/0001-retire-lingmiao-handoff-customization.md)

## 1. 已确认决策

| ID | 决策 | 已确认范围 |
| --- | --- | --- |
| D01 | 一站式 AI 研发桌面工作台 | 用户从灵妙 APP 完成基础环境准备、连接及使用；桌面层保留多项目导航、文件、Git、Worktree、用户偏好等现有价值，不重复实现研发流程。 |
| D02 | Agent 会话完全 CloudCLI 化（A） | 日常 Claude Code / Codex 会话的创建、运行、Chat / Shell、状态和恢复以 CloudCLI 为准；最终退出 APP 独立 Agent 会话执行器和定制双向交接。安装引导不依赖旧项目任务或已可运行的 Agent 会话；必要的安装日志/原生登录引导不构成第二套日常会话运行器。 |
| D03 | APP 统一管理本机基础运行环境 | 在统一界面检测、安装、验证、显示版本和支持更新 Node.js、Python、Claude Code、Codex、CloudCLI 等基础组件；管理本机 CloudCLI 的安装、启停及更新。仅管理本机，不把连接远端等同于远端维护授权。Harness / Doctor 负责技能、Hooks、项目环境及研发专用组件；具体组件清单和首次加载职责仍需设计。 |
| D04 | 优先复用 + 私有运行环境（B） | 优先使用用户已有且兼容的组件；缺失或不兼容时可补齐 APP 私有环境，不默认覆盖用户的系统工具、项目环境及宿主配置。具体目录、版本范围、安装器、路径注入、来源校验和回退策略待 D07。 |
| D05 | CloudCLI 独立后台服务（B） | APP 管理本机 CloudCLI，但其生命周期与桌面窗口及 APP 进程解耦；退出 APP 不应主动终止服务及活跃任务。登录系统后的自动启动可由用户选择；服务状态、启动、停止、重启及日志需有清晰入口。实际跨平台服务管理方式、重试与停止确认细节待设计验证。 |
| D06 | 单一长期演进分支与 Draft PR | 从最新 main 建立 `feat/lingmiao-next`，在同一 APP PR 中逐项讨论、记录、分阶段实施及验证；不直接修改 main，不提前合并。完整功能验收、CI 通过并获得用户批准后才考虑合并。旧 PR #20 不重新开启，审查并按需复用。 |

本文件在本候选分支内修订 ADR-0001 的目标职责：此前“APP 仅安装和更新 Claude Code / Codex、CloudCLI 与其基础运行时由 Doctor 安装”的限制，改为 D03/D04；此前保留独立原生 Agent 执行路径的待定选项，改为 D02。运行中的 Agent 使用 Doctor 管理研发专用组件和项目初始化的原则继续有效。不恢复旧一条龙安装全部插件或静默覆盖宿主设置的行为。

跨仓主决策 Harness ADR-0010 及 CloudCLI 本仓 ADR 尚未同步修订；在后续跨仓设计中明确引用本决策、协调发布与兼容窗口。不能将本候选分支的文档记录视为其他仓库或当前发行版已实现。

## 2. 未改变的保护边界

- 会话权威为 CloudCLI；APP 不直接读其内部数据库、不创建镜像 tasks.json 权威状态、不做标题回填或定开 handoff / handback 对账。保留 CloudCLI 官方 Chat / Shell、PTY、provider ID、resume、watcher / synchronizer 及官方交接能力；Harness 的 `/aib:handoff` 和恢复不受影响。
- 参数保存与生效分离；在 D08 确认接口前，APP 参数同步不得覆盖宿主 settings/config/auth。官方宿主的原生登录与认证保持可用。凭据不得进入 Git、普通日志或脱敏状态报告。
- 保全真实用户数据，包括项目登记、待办、原始 prompt、收藏、配置、附件、Worktree、原生会话日志及 CloudCLI 数据库；不整删历史任务文件或目录。迁移必须可回退，不将服务失联视为删除。
- 只退役经来源核实的 APP 专属定开链，先消除新 APP 依赖并处理旧客户端兼容，再由 CloudCLI 退役服务端接口；410/409 不等价于阻止旧 APP 本地恢复。跨仓改动需在相应仓库单独提交并协调，不把多个仓库写入同一个 APP PR。
- 已退休的 claude-mem、agent-browser 等不作为新基础环境依赖复活；旧安装、规则及 Hook 路径按真实调用和归属拆分，不按目录名盲删。

## 3. 接续讨论与实施台账

| ID | 专题 | 设计状态 | 实施状态 |
| --- | --- | --- | --- |
| D07 | 组件安装、更新、版本兼容与制品分发；支持平台、源、镜像、依赖图、私有目录、日志及恢复 | 部分确认（D07.1）；D07.2 下一项 | 未实施 |
| D08 | 模型与 Provider 配置、凭据和启动时序、本机/远端参数边界 | 待讨论 | 未实施 |
| D09 | Harness 首次安装、Doctor 入口、升级及双方职责清单 | 待讨论 | 未实施 |
| D10 | 主工作区 UI、多项目、CloudCLI 嵌入、Chat/Shell 与运行目标 | 待讨论 | 未实施 |
| D11 | 旧会话、独有任务数据、附件、配置及数据迁移 | 待讨论 | 未实施 |
| D12 | Harness 研发过程可视化（Spec、DAG、进度、证据）；只读消费而非第二工作流 | 待讨论 | 未实施 |
| D13 | 发布、跨仓版本兼容、灰度回退与端到端验收 | 待讨论 | 未实施 |

建议每项专题先核对分支 HEAD、相关源码和既有决策；讨论确认后更新 ADR 或专题文档，单独标记实施和验证状态，再按已批准范围提交。相互依赖的事项应先明确契约再实施；不能以表中编号作为未经确认的具体实施授权。每次提交保持可审查、可测试，不重复开 APP 主演进 PR。

### D07.1 制品分发策略（B：混合分发，2026-11-27 用户确认）

**已确认方向：** 第三方基础组件优先采用官方发行渠道或可信镜像，CloudCLI 由灵妙发布流水线构建完整生产运行制品并通过现有 OSS 渠道分发；继承 D04 的优先复用与私有运行环境原则。用户补充询问预编译是否包含依赖、是否即开即用，明确将以下作为目标验收要求：

- CloudCLI 制品包含构建完成的前端/静态资源、后端、CLI、锁定的完整生产依赖及其必要资源，包含 `better-sqlite3`、`node-pty` 等匹配目标运行环境的预编译原生模块及辅助程序。正常安装不需要用户执行 npm install、现场编译或安装 Python/C++ 编译工具链来补齐 CloudCLI 依赖。
- 以操作系统、CPU 架构、实际 Node ABI/兼容范围为制品选择和测试依据；现有 Electron ABI 制品不能直接当作普通 Node 制品。下载、校验、解压、通过兼容 Node 启动并通过健康检查，是即开即用的验收口径，不等于无需首次认证、模型配置或项目初始化。
- Node 运行时、Python、Git、Claude Code、Codex 作为独立组件管理，默认不打入每个 CloudCLI 服务端包；Node 的精确兼容选择、独立分发与运行路径在 D07.2–D07.4 中细化。其他工具缺失不应迫使已具备完整依赖的 CloudCLI 在用户机器现场编译。
- 复用 CloudCLI 现有 OSS 版本化发布和 server:bundle 基础，新增适配普通 Node 的构建目标。现有 npm tgz 兼容渠道先保留，不作为新 APP 的默认完整制品安装路径；不静默退回公共 npm 或现场编译。发布须绑定源码版本、目标平台、运行时兼容信息、制品校验及真实启动验证；签名/索引格式、Runner 分工、平台矩阵、失败回退与兼容窗口仍待设计验证。

**证据：** CloudCLI 主干 `829dbe919ceac6fa2e34a7840de00a480c9be86b` 的 [OSS 发布技能](https://github.com/ripotala2024/cloud-cli/blob/829dbe919ceac6fa2e34a7840de00a480c9be86b/.claude/skills/run-cloudcli-release/SKILL.md) 与 [server bundle 脚本](https://github.com/ripotala2024/cloud-cli/blob/829dbe919ceac6fa2e34a7840de00a480c9be86b/scripts/release/build-server-bundle.js)；当前 tgz 安装仍需 npm 依赖解析，server bundle 存在 Electron native rebuild。此处只确认目标，不代表已生成、发布或验证普通 Node 制品。

### D07 后续子决策

| ID | 专题 | 设计状态 | 实施状态 |
| --- | --- | --- | --- |
| D07.1 | 混合分发与 CloudCLI 完整依赖制品 | 已确认方向；具体兼容与制品验收待落实 | 未实施 |
| D07.2 | 基础组件清单、必需/按需分层与依赖关系 | 待讨论（下一项） | 未实施 |
| D07.3 | 版本与兼容性策略 | 待讨论 | 未实施 |
| D07.4 | 私有目录与环境隔离 | 待讨论 | 未实施 |
| D07.5 | 国内网络与镜像加速 | 待讨论 | 未实施 |
| D07.6 | 安装执行、异常修复与回退 | 待讨论 | 未实施 |
| D07.7 | 环境管理中心交互设计 | 待讨论 | 未实施 |

## 4. 当前证据与基线风险

- 当前 APP 版本 0.5.0-4。最新 main 的两次文档提交不代表业务改造完成。
- [旧 PR #20](https://github.com/ripotala2024/lingmiao/pull/20) 已关闭未合并，旧分支已删除；最后提交 `ef24824c7053fd8c87681a7b4fc118cc45304387`，21 文件、3 提交。其 claude-mem 清退 diff 是参考，尚未审查复用或 cherry-pick。
- 当前 APP 已存在 CloudCLI Node 探测、私有 OSS 安装来源、服务启停、远端连接及宿主路径/版本管理，可作为复用基础。旧安装依赖当前项目终端以及服务随 APP 退出的做法须改造，而非当作目标已完成。
- CloudCLI 主干 1.37.8.2 存在 server:bundle 制品脚本，但现有脚本包含 Electron native 模块重建，普通 Node ABI、各平台制品及发行渠道尚未验证。优先评估可复用的官方能力和适配普通 Node 的制品方案，具体分发属于 D07。
- [APP 最新 main CI](https://github.com/ripotala2024/lingmiao/actions/runs/45017368133) 在 cargo audit 失败，日志报告 quinn-udp（RUSTSEC-2026-0538）和 url（RUSTSEC-2026-0592）两项漏洞，后续测试/构建跳过。先恢复安全与测试基线，再开展大规模业务重构；不通过禁用审计假装通过。

## 5. 验收原则（目标，不代表已通过）

- 从干净或已有工具的 macOS / Windows 环境验证发现、复用、安装、验证、更新和失败恢复；其他平台支持范围在 D07 决定。
- 基础组件安装无需项目终端或可运行的模型；安装后分别验证可执行、认证、模型访问、Harness 加载及 Doctor 就绪。
- 退出 APP 后后台 CloudCLI 及活跃会话不中断；外部服务不擅自停止、远端不擅自维护；更新和停止显式处理活跃会话及数据安全。
- APP 日常会话以 CloudCLI 为准，无第二套执行器、无私有 DB 读取或镜像状态；官方恢复和原生会话保留。
- 参数不静默覆写宿主、数据迁移可恢复、版本与来源可追溯；前端/Rust/安全审计/CI 与真机端到端分别记录。

截至本次更新仅记录 D01–D06、D07.1，不实施代码、不恢复旧分支、不改其他仓库、不部署或发布。
