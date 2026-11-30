# APP–CloudCLI 工作区集成计划

- 状态（2026-12-01，PR #35/#36 已合并到 `main`，最新合并提交 `5c64085`，基线切片 `bcdb5d9`）：Phase 1–6 的主要源码切片已经进入主干；本轮补齐了与 CloudCLI 服务端 ID 正则一致的会话/项目 ID 校验，修正 IPv6 loopback 本机项目自动匹配，保留未关联项目活动的未解析计数，并统一拒绝带 userinfo/query/fragment 的 CloudCLI 地址，同时保留反向代理 path 前缀。
- 已实现（源码级）：CloudCLI 项目/会话快照关联、会话预览与精确原生窗口、实验性 macOS 主区 child WebView、CloudCLI 会话创建与分页、文件/Git/Shell 工具入口路由、远程实例范围、跨项目只读总览、已关联项目的旧本地任务入口治理、环境/Host Adapter 证据查看，以及 D07/R1 候选暂存、准备、macOS opt-in smoke、Stable/Preview 选择槽位。
- 未完成（不能宣称生产就绪）：Rust/TypeScript/Vitest/Cargo/Pnpm 实际构建与测试、真实 Tauri/桌面/移动端验收、CloudCLI 实际消息发送/Agent Shell/文件编辑/Git/Worktree 联调、跨平台 child WebView、Harness 实机观察、可信制品签名与正式 service launcher、SQLite 数据边界、正式激活与可逆回滚。
- 当前基线：后续实现基于 `main` 继续；不得把 `selected-only` 槽位解释为正在运行的版本。
- 依据：ADR-0002 的 D10.1–D10.5、D12.2–D12.4
- 原则：APP 保留桌面工作区组织和操作习惯，CloudCLI 负责真实项目、Agent 会话和研发工具

## 接入方式约束

- 接入方式约束

- 优先调用 CloudCLI 已有的认证 API，APP 不读取 CloudCLI 数据库，也不复制项目、会话、文件或 Git 状态。