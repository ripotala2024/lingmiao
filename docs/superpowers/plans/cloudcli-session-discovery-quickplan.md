# CloudCLI 会话反向发现 — 实施记录

> **方向更新（2026-11-22）**：[ADR-0001](../../decisions/0001-thin-client-and-cloudcli.md) 已决定会话以 CloudCLI 为准，APP 将退出把网页会话导入为持久任务的镜像机制。清退尚未实施，本文保留当时的数据判据与实现证据。历史 tasks.json 中的待办、原始提示词等用户数据须先保全，不能随发现代码一起删除。

2026-10-27 · Tier 2 小改动 · A 路径（内置计划模式）

## 做什么

灵妙自动把「CloudCLI 网页新建」的 claude 会话导入成本地任务。

反方向本来就成立：灵妙起的任务是真 claude 会话，CloudCLI 扫盘能看见。缺的是对方建的
——灵妙从没见过那个进程，任务列表里就是没有，用户只能切回 web 端找。

## 判据（实测得出）

CloudCLI `sessions` 表里 `session_id ≠ provider_session_id` = 网页新建；两列同值 =
它从磁盘扫来的（含用户在终端直接跑 claude 的）。

磁盘 JSONL **没有**可靠判据：CloudCLI 建的首行恰好是 `queue-operation`、灵妙建的是
`last-prompt`，但那只是两边当下的写入顺序，不是承诺的格式。

当前数据：候选 122 条里只有 6 条是网页新建，另 116 条是终端直接跑的（按用户决定不导）。

## 数据源：直读 DB，不走 REST

`GET /sessions/handoff-candidates` 字段齐全，但 `MAX_CANDIDATES = 200` 是对方源码里的
硬截断，**实测 6 条候选里漏掉 2 条**。`/sessions/recent` 能翻页但不返回 `project_path`
和 `providerSessionId`，判别和建任务所需的两个字段都缺。REST 还要求服务正在跑 + 凭据
已配，而本功能该在服务常态不开时照样工作。

只读打开（`mode=ro`），不写——约束⑱禁的是写（并发锁 + 绕过缓存失效），只读两条都不触碰。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `src-tauri/src/cloudcli/discover.rs` | 新增。读 DB + `plan_import` 纯判定 + `cloudcli_discover_sessions` 命令 |
| `src-tauri/src/storage.rs` | Task 加 `cloudcli_session_id`；新增 `read_project_tasks_strict` |
| `src-tauri/src/cloudcli/mod.rs` · `lib.rs` | 注册模块与命令 |
| `src/types.ts` | Task 加 `cloudcliSessionId`（与 Rust 同步，否则字段静默丢弃） |
| `src/hooks/useCloudCliDiscovery.ts` | 新增。启动 + 切项目各扫一次，不轮询 |
| `src/components/running-view/handoffActions.ts` | 新增 `cloudCliSessionIdFor` |
| `src/App.tsx` · `useHandoffReconciliation.ts` · `HandedOffPane.tsx` | 5 处对 CloudCLI 说话的调用改走新函数 |

## 两个 id 不能混（实测，这是本次最容易踩的坑）

接管三端点全走 `getSessionById`（只查 `session_id` 列），而磁盘 jsonl 文件名和本地
resume 只认 `provider_session_id`。分叉会话上两者不同值：

```
GET /sessions/fb47d0e1…/handoff-eligibility  → 200 reason=OK
GET /sessions/29d6f9b5…/handoff-eligibility  → 200 reason=SESSION_NOT_FOUND
```

所以 Task 两个都要存。`cloudCliSessionIdFor` 是唯一产地——各处现场写 `??` 的后果是
其中一处漏掉，而那条路径**不报错**，只是永远接不回来。

## 导入后被对账改写，这是预期的

导入时写 `handed_off`。`useHandoffReconciliation` 随后查 CloudCLI 的 `handedOffAt`：
为 `null`（那边没在驱动它，只是存着一条会话）时收敛到 `interrupted`，即「没人在驱动，
等你接」。实测两种都存在。两个 hook 的分工：发现负责「让它存在」，对账负责「它现在归谁」。

## 时间戳两种格式，同一行内就混

实测 `created_at = "2026-10-27 11:53:28"` 配 `updated_at = "2026-10-27T12:43:52.333Z"`。
前者是 SQLite `CURRENT_TIMESTAMP`（**UTC**），后者是服务用 JS 写的。空格式按本地时区
解析会让任务排错 8 小时，而任务列表正是按时间戳排序的。

## 数据安全

读已知 id 用宽松解析（损坏 `tasks.json` 贡献不了 id），但写盘走
`read_project_tasks_strict`——解析失败就完全不碰那个项目。不挡的话正好走到最坏路径：
拿几条新任务覆盖一个解析不了的文件 = 把用户的历史任务换掉。

## 验证

- `cargo +stable test --lib` → **411 passed, 0 failed**（含 discover 12 条）。并行连跑
  5 次全 0、串行 1 次 0。`clippy` exit 0，`discover.rs` 零 warning
- 真写盘的集成测试（隔离 `HOME`）：导入 1 条 → 落盘可读 → 第二轮不重复；损坏
  `tasks.json` 原样保留且不被搬走；库不存在时降级为 `unavailable`
- 上条做过 **red-green**：把 `read_project_tasks_strict` 换回宽松的
  `load_project_tasks`，测试立刻失败（「解析不了就不该报告导入成功」left: 1 right: 0），
  还原后通过。证明那条断言真的钉住了覆盖用户数据的路径
- 真实数据端到端（`--ignored`）→ 算出 **6 条待导入**，与独立 Python 核算一致；时间戳
  （`1793081149000` = 06:05:49 UTC）、双 id、项目匹配全部正确
- `pnpm test` → 168 文件 / 1277 测试全绿，exit 0；`pnpm build` exit 0；`tsc --noEmit`
  exit 0；改动文件 `eslint` exit 0（仓库既有的 `.claude/skills/*.mjs` 与 `release.mjs`
  的 `no-undef` 与本次无关）

### 测试里改 `HOME` 的坑（自己踩了一次）

两条集成测试都要隔离 `HOME`，起初各用 `std::process::id()` 命名临时目录——那在同一个
测试进程里是**同一个值**，而 `cargo test` 默认并行，两条测试互相读到对方的根目录：
并行模式 3 次有 2 次失败，串行却全绿。修法是一个 `HOME_LOCK` 互斥 + `HomeOverride`
drop guard（断言 panic 时手动还原那行跑不到，`HOME` 会泄漏给后续所有测试，表现是
一堆无关测试跟着红而真因在别的文件里）。

## 新依赖

`rusqlite 0.41.0`（features = `bundled`，自带 sqlite C 源码，不依赖系统库）。实测编译
35 秒。
