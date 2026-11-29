# APP–CloudCLI 工作区集成计划

- 状态：Phase 1 已实施，Phase 2 的本机项目关联已开始，后续阶段待继续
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
