# 会话查看/切换性能优化 — 设计文档

- 日期：2026-07-12
- 状态：待实现（brainstorm 已批准）
- 范围：全链路（前后端都治）

## 背景与问题

某任务的会话文件达 4.6MB。修复 `claudeSessionPath` 指向真实文件后，该会话「能打开」，但表现为：

1. 打开会话慢（首屏加载卡）
2. 切换到其他会话/任务时非常卡
3. 任务运行时持续卡（后台）

代码审计（`analytics.rs` / `session.rs` / `SessionView.tsx` / `RunningView.tsx` / `ProjectPage.tsx`）确认卡顿来自 4.6MB 文件走了三条未优化路径，且这些点全部是 AGENTS.md「已知技术债务与防劣化规则」点名项：

### 真凶地图

| 编号 | 位置 | 问题 | 影响 |
|------|------|------|------|
| A（最严重） | `analytics.rs:181` `parse_session_metrics_from_path` | `read_to_string` 全量读 + 逐行 parse，`RunningView.tsx:299` 对 active 任务**每 3 秒轮询一次** | 运行时持续后台卡；切换时叠加 |
| B | `session.rs:702` `read_session_messages` | `read_to_string` 全量读 + 一次性返回 Vec | 打开会话慢 |
| C | `SessionView.tsx:300` `marked(text, { async: false })` | 每条消息 markdown 同步渲染，无 memoize；切换时几千条一次性重算 | 切换卡（核心） |
| D | `ProjectPage.tsx:584` | 所有任务 RunningView 常驻（`key={task.id}`，靠 `visible`/`display` 切显隐，为保活终端），SessionView 随之常驻，几千 DOM 节点后台存在 | 切换时 DOM 压力 + 后台 marked |

关键认知：A、B 是两条**独立的全量读取路径**，读同一个 4.6MB 文件各 parse 一遍。只修 B（打开）不修 A（3 秒轮询）无法消除运行时持续卡。metrics（A）实际只需「最后状态 + tool_calls 累加」，无须全量读全文。

## 方案总览

三段推进，按收益排序，每段独立验证：

1. 后端两条读取路径优化（A metrics 增量 + B messages 分页）
2. 前端 SessionView 改造（C memoize marked + 分页加载 + D 不可见不挂载）
3. 验证策略（sample 实证 + 正确性回归 + 单测）

虚拟滚动**暂不做**：先做后端两条 + memoize + 不可见不挂载，用 sample 实测；若切换卡已消除则不引入虚拟滚动库；仍卡再评估 `@tanstack/react-virtual`。符合 AGENTS.md 终端红线「验证优先、最小改动」原则（项目当前无任何虚拟滚动依赖）。

## 第一段：后端读取优化

改动文件：`src-tauri/src/analytics.rs`、`src-tauri/src/session.rs`

### 1.1 metrics 增量读 + 重写回退（A）

新增进程内缓存（独立 `Mutex<HashMap<PathBuf, MetricsCache>>` 或挂 TaskManager）：

```rust
struct MetricsCache {
    last_size: u64,          // 上次读到的文件字节数
    last_offset: u64,        // 上次读到的偏移
    tool_calls: u64,         // 累计工具调用数
    first_ts: Option<f64>,   // 首行时间戳（全量读时确定，用于重写检测）
    last_token_info: Option<Value>, // codex 最新 token info
    last_context: Option<f64>,       // claude 最新 context
    last_ts: Option<f64>,    // 最新时间戳（算 duration）
}
```

每次调用逻辑：
- `metadata().len()` 取当前总尺寸 `current_size`
- `current_size == last_size`：直接返回缓存结果，**零读盘**
- `current_size > last_size`：`seek(last_offset)` 只读新增字节，逐行 parse，`tool_calls` 累加、token/context/`last_ts` 覆盖，更新 `last_offset`/`last_size`
- `current_size < last_size` **或** 重新读到的首行时间戳与缓存 `first_ts` 不一致（compact/resume 重写）：判定重写 → 清缓存 → 全量读一次重建

效果：稳态几乎零读盘；有新增时只读几 KB。

### 1.2 messages 分页/流式（B）

`read_session_messages` 改造为分页：

```rust
read_session_messages(session_path, offset: usize, limit: usize)
  -> { messages: Vec<SessionMessage>, total: usize, has_more: bool }
```

- `BufReader::lines()` 流式逐行读，跳过 offset 前的行、只 parse limit 条
- 首次需扫一遍行数得 `total`（或流式计数）
- 前端首屏拉最后 N 条，向上滚动补拉更早

### 通用约束

- 两处都用 `tokio::task::spawn_blocking` 包裹（metrics 已是；messages 补上）——AGENTS.md 硬性要求
- 保留 `SESSION_FILE_MISSING` 哨兵、codex/claude 格式分支、空会话兜底

## 第二段：前端 SessionView 改造

改动文件：`src/components/SessionView.tsx`、`src/components/RunningView.tsx`、`src/components/ProjectPage.tsx`

### 2.1 memoize marked（C，治切换卡核心）

- 抽 `useMarked(text)` hook 或模块级 `Map<string, string>` 缓存，同一 text 只 `marked` 一次
- `MessageBlock` 用 `React.memo` 包裹，message 不变不重渲染
- 配合分页：首屏只 marked N 次而非几千次

### 2.2 分页加载 + 向上滚动补拉（配合 1.2）

- 首次 mount：拉最后 N 条（如 50），同时拿 `total`/`has_more`
- 滚动到顶部附近：补拉更早一页，prepend 后保持滚动位置（记录 prepend 前 `scrollHeight`，补拉后按差值回补 `scrollTop`）
- 保留 loading/error/empty 三态

### 2.3 不可见任务不挂载 SessionView（D）

- ProjectPage 所有任务 RunningView 常驻**不动**（保活终端，属终端红线）
- RunningView 内给 SessionView 加可见性门控：`visible === false` 时不渲染 SessionView 子树；切回再 mount
- **TerminalView 的 key/保活/display 切换一行不改**——不碰终端性能红线

## 第三段：验证策略

遵循 AGENTS.md 终端红线验证流程（sample 优先，数据对照）。

### 3.1 改前基线

- `sample <WebContent-pid> 8 -file /tmp/before.sample` 抓切换现场栈，确认主卡点分布
- 记录：打开耗时、切换掉帧、运行时后台 CPU（metrics 3 秒轮询）

### 3.2 分阶段验证（按收益顺序，每步独立测）

- 先只上 1.1 metrics 增量 → 测运行时后台 CPU 是否降下来（应独立消除运行时持续卡）
- 再上 1.2 分页 + 2.1 memoize marked → 测打开耗时、切换掉帧
- 每步都 sample 对照 before，确认是本步生效（避免同 commit 别的改动抢功）

### 3.3 正确性回归

- compact/resume 重写场景：文件变短/首行时间戳变 → 确认增量读判定重写并回退全量，tool_calls/token 不算错
- 分页 prepend 后滚动位置不跳
- 空会话、`SESSION_FILE_MISSING`、codex 格式三条兜底不回归

### 3.4 后端单测

- analytics 增量：给定「全量→追加→重写」三段序列，断言 tool_calls 累加正确、重写后重置正确
- session 分页：断言 offset/limit 区间正确、total/has_more 正确

### 3.5 构建 + 类型检查

- `pnpm build`（tsc + vite）
- `cargo +stable build`（nezha 须用 +stable，否则 pathfinder_simd 报错）
- `pnpm test`

## 数据结构变更提示

- `read_session_messages` 返回类型从 `Vec<SessionMessage>` 变为分页对象 → 前端 SessionView 调用处同步改
- 无 Task schema 变更，`types.ts` / `storage.rs` 不受影响

## 不做 / 边界

- 不做虚拟滚动（先实测，卡再评估）
- 不改 TerminalView / useTerminalManager / terminalShared（终端性能红线）
- 不改 ProjectPage 的 RunningView 常驻策略（保活终端）
- 不做无关重构
