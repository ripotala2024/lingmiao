# 灵妙 ↔ CloudCLI 会话驱动权切换 实施计划

> **历史计划适用范围（2026-11-22）**：新的目标以 [ADR-0001](../../decisions/0001-thin-client-and-cloudcli.md) 为准：APP 将退出定开双向同步与驱动权交接，当前仅完成决策记录，未实施清退。以下步骤保留为历史实现记录，不应重新执行来恢复旧链路；进程退出与数据保护约束在旧代码退役前继续有效。

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让一条 Claude 会话的驱动权在灵妙本地 PTY 和 CloudCLI 之间来回交接，并在 CloudCLI 单方面抢走归属时自动放手，消除双写窗口。

**Architecture:** 新增 `handed_off` 任务状态（不进 `isActiveTaskStatus`，启动归一化显式跳过）。新增 `src-tauri/src/cloudcli.rs`，照 `happy.rs` 骨架用 `reqwest` 调 CloudCLI 的三个 handoff 端点（Bearer JWT，凭据存 `~/.lingmiao/cloudcli.json` 0600，JWT 仅内存缓存）。前端在 `App.tsx` 挂 `onFocusChanged` 对账 hook，发现 `handedOffAt` 非空且任务仍活跃 → SIGTERM 自己的子进程 + 置 `handed_off`。会话界面给「已转 CloudCLI」占位 + 外部浏览器链接 + 「接管回来」按钮（复用 `resume_task`）。

**Tech Stack:** React 19 + TypeScript（前端）· Tauri 2 + Rust + reqwest 0.13（后端）· Vitest（前端测试）· `cargo +stable test`（后端测试）

**Spec:** `docs/superpowers/specs/2026-10-25-cloudcli-session-switch-design.md`

---

## Global Constraints

- **`handed_off` 绝不能进 `isActiveTaskStatus`**（`src/types.ts:224`）。进了会被启动归一化改写成 `interrupted`，归属信息丢失。
- **`normalizeInterruptedTasksOnStartup`（`src/App.tsx:187`，设计文档称之为 `normalizeTasks`）开头必须显式跳过 `handed_off`**。
- **对账谓词只看归属不看进程**：`handedOffAt 非空 && 任务状态仍活跃` → 有活子进程就先 SIGTERM 再置 `handed_off`，无活子进程直接置。**绝不写成「registry 文件不存在且 handedOffAt 非空」**——CloudCLI 不杀进程就抢时该条件永不成立。
- **`handed_off` 的出口是 `interrupted`，不新增状态值。**
- **用 `handoff-eligibility` 单查，不用 `/sessions/handoff-candidates`**（实测本机 24194 条 / 6.39 MB）。
- **端点真实路径带 `/api/providers` 前缀**（设计文档省略了）：`GET /api/providers/sessions/:id/handoff-eligibility`、`POST /api/providers/sessions/:id/handoff`、`POST /api/providers/sessions/:id/handback`。全部走 `authenticateToken` 中间件（`auth.middleware.ts:25`），需 `Authorization: Bearer <jwt>`。
- **响应统一包在 `{ success: true, data: {...} }` 里**（`createApiSuccessResponse`，`shared/utils.ts:70`）。解析时取 `.data`。
- **404 不等于「会话已删除」**——更常见是 watcher 还没索引到（6 秒轮询）。对账遇 404 静默跳过本轮，不改任务状态。
- **opener 插件要加 `opener:allow-open-url`**（`src-tauri/capabilities/default.json` 当前只有 `opener:allow-open-path`）。
- **不写 `style={{}}` 行内样式**，新样式进 `src/styles/` 已有模块（本计划用 `panels.ts`）。
- **新增 Tauri 命令必须在 `src-tauri/src/lib.rs::invoke_handler!` 注册**；文件 I/O / 网络 / 进程必须包 `tokio::task::spawn_blocking`。
- **不碰终端性能红线**：本计划不触及 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`。若发现必须改，停下来说明原因。
- **i18n 双语对称**：`src/test/i18n-keys.test.ts` 断言 `translations.en` 与 `translations.zh` key 集合完全相同；新增文案两边都要加。
- **Rust 测试用 `cargo +stable test`**（默认 nightly 会因 pathfinder_simd 报错）。
- **回归命令**：`pnpm build` / `pnpm test` / `pnpm lint`。

## Review Focus

本计划的测试覆盖以下五条，每条的测试挂在拥有那段代码的 task 里：

1. **CloudCLI 服务没在跑 / 端口不通**（Task 5）—— 对账必须静默跳过，不弹错误 toast、不改任务状态。人不在电脑前时服务常态是关的，每次 focus 报一次错会让 APP 不可用。
2. **JWT 过期（7 天）或凭据缺失**（Task 2）—— 401 时用凭据静默重新登录一次；凭据本身缺失则对账直接跳过，不报错。
3. **`handoff-eligibility` 返回 404**（Task 5）—— watcher 未索引而非会话删除，本轮跳过、保留原状态，下次 focus 再试。
4. **task 没有 `claudeSessionId`**（Task 5）—— codex / happy 任务、以及会话还没发现的 claude 任务，对账必须整体跳过，不要拿 undefined 去拼 URL。
5. **`handed_off` 任务重启 APP**（Task 1）—— 必须保持 `handed_off`，不被归一化改写成 `interrupted`，这是归属信息唯一的持久化载体。

---

## 前置：必须实测的地基（动手写代码前完成）

设计文档「必须实测、不要推理的风险点」里有一条是地基：**SIGTERM 后 registry 文件在 `busy` 状态下是否也消失**。只验过 `waiting`。

- [ ] **Step 0.1: 准备干净的测试环境**

两个坑（设计文档提过）：
1. 从 claude 会话里起 claude 会继承 `CLAUDE_CODE_CHILD_SESSION`，子进程不写转录也不写 registry。必须清掉**全套** `CLAUDE*` 环境变量：`env -u CLAUDE_CODE_CHILD_SESSION -u CLAUDE_CODE_ENTRYPOINT ... claude`，或在 `env -i` 下只保留 PATH/HOME。
2. 新目录的信任对话框默认高亮在 "No, exit"，箭头键注入不可靠。备份 `~/.claude.json` 后预置该目录的 `hasTrustDialogAccepted: true` 绕开，**测完还原**。

- [ ] **Step 0.2: 起 PTY 跑到 `busy` 状态并 SIGTERM**

在临时目录起真 claude，发一个耗时提示词（如「数到 100，每个数字单独一行」）让它进入 agent 执行中，`cat ~/.claude/sessions/<pid>.json` 确认 `status` 为 `busy`，然后 `kill -TERM <pid>`。

验收：3 秒内 `~/.claude/sessions/<pid>.json` 消失，且转录 jsonl 没有截断。

- [ ] **Step 0.3: 记录结果**

把实测结果（状态值、registry 消失耗时、转录完整性）追加到设计文档「已验证的地基」一节。

**若 `busy` 下 registry 不消失**：停下来报告。方向 A 的「切走后 CloudCLI 能接管」前提在 busy 态不成立，此时切走需要在 UI 上提示「CloudCLI 侧可能要等到信任窗口过期（60 分钟）才能接管」，或改为切走前先等任务回到 idle。不要默认继续。

- [ ] **Step 0.4: 本地起 CloudCLI 服务备用**

`cloudcli --port 3001`。确认 `~/.cloudcli/local-server.json` 写出（含 `url`），以及 `~/.cloudcli/auth.db` 已有注册用户（本机已有，14 MB）。记下 username/password 供 Task 2 的手动联调。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `src/types.ts` | 加 `handed_off` 到 `TaskStatus` / `STATUS_LABEL`；加 `handedOffAt` 字段；`isActiveTaskStatus` 保持不含 |
| `src-tauri/src/storage.rs` | Task 结构加 `handed_off_at`（`status` 是 `String` 无需改） |
| `src-tauri/src/cloudcli.rs` | **新建。** 凭据读写（0600）、JWT 换取与缓存、三个 handoff 端点的 Tauri 命令。深模块：对外只暴露四个命令，内部藏掉 base_url 解析、登录、401 重试、响应解包 |
| `src-tauri/src/pty.rs` | 加 `hand_off_task` 命令：SIGTERM 自己的子进程但 emit `handed_off` 而非 `cancelled` |
| `src-tauri/src/lib.rs` | `mod cloudcli;` + 五个新命令注册 |
| `src-tauri/capabilities/default.json` | 加 `opener:allow-open-url` |
| `src/hooks/useHandoffReconciliation.ts` | **新建。** focus 触发的对账 hook。seam 设在它的参数上：对账策略变化（focus / 打开会话 / 轮询）只改调用处，不改 hook 内部 |
| `src/components/running-view/HandedOffPane.tsx` | **新建。** 「已转 CloudCLI」占位 + 外部浏览器链接 + 「接管回来」按钮 |
| `src/components/running-view/HandOffDialog.tsx` | **新建。** 切走的二次确认对话框 |
| `src/components/RunningView.tsx` | 加 `isHandedOff` 分支（两处 SessionView 挂载点都要照顾）+ 「切到 WEB 会话」入口 |
| `src/components/StatusIcon.tsx` · `task-panel/TaskListItem.tsx` · `KanbanView.tsx` | `handed_off` 的图标 / 文案 key / 看板归类 |
| `src/App.tsx` | 归一化跳过 + `handleHandOffTask` / `handleHandBackTask` + 挂对账 hook |
| `src/components/ProjectPage.tsx` | 透传两个新回调 |
| `src/styles/panels.ts` | `handedOffPane*` 系列样式 |
| `src/i18n.tsx` | en/zh 文案 |

---

## Task 1: `handed_off` 状态贯通全前端

**Files:**
- Modify: `src/types.ts:141-151`（`TaskStatus`）、`:211-222`（`STATUS_LABEL`）、`:152-193`（`Task` 加 `handedOffAt`）
- Modify: `src/App.tsx:187-224`（`normalizeInterruptedTasksOnStartup`）
- Modify: `src/components/StatusIcon.tsx`、`src/components/task-panel/TaskListItem.tsx:10-33`、`src/components/KanbanView.tsx:25-38`
- Modify: `src-tauri/src/storage.rs:44-99`（Task 结构）
- Modify: `src/i18n.tsx`（`status.handedOff` 两语言）
- Test: `src/test/handed-off-status.test.ts`（新建）

**Interfaces:**
- Consumes: 无
- Produces:
  - `TaskStatus` 含 `"handed_off"`
  - `Task.handedOffAt?: number`（epoch ms，灵妙侧本地记录转走时间）
  - `isActiveTaskStatus("handed_off") === false`
  - `normalizeInterruptedTasksOnStartup(tasks, activeTaskIds)` 对 `handed_off` 任务原样返回
  - i18n key `status.handedOff`

- [ ] **Step 1: 写失败测试**

```ts
// src/test/handed-off-status.test.ts
import { describe, expect, it } from "vitest";
import { isActiveTaskStatus, STATUS_LABEL, type Task } from "../types";
import { normalizeInterruptedTasksOnStartup } from "../App";

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1", projectId: "p1", prompt: "x", agent: "claude",
    permissionMode: "ask", status: "handed_off", createdAt: 1, ...over,
  };
}

describe("handed_off 状态", () => {
  it("不是活跃态——进了会被启动归一化吃掉", () => {
    expect(isActiveTaskStatus("handed_off")).toBe(false);
  });

  it("有 STATUS_LABEL 文案，且不是「已取消」", () => {
    expect(STATUS_LABEL.handed_off).toBeTruthy();
    expect(STATUS_LABEL.handed_off).not.toBe(STATUS_LABEL.cancelled);
  });

  it("启动归一化原样保留 handed_off（无活子进程时也不改成 interrupted）", () => {
    const { tasks, changedProjectIds } = normalizeInterruptedTasksOnStartup(
      [task()], new Set<string>(),
    );
    expect(tasks[0].status).toBe("handed_off");
    expect(changedProjectIds.size).toBe(0);
  });

  it("有活子进程时也保留 handed_off（不改成 detached）", () => {
    const { tasks } = normalizeInterruptedTasksOnStartup([task()], new Set(["t1"]));
    expect(tasks[0].status).toBe("handed_off");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run src/test/handed-off-status.test.ts`
Expected: FAIL —— `normalizeInterruptedTasksOnStartup` 未从 `App.tsx` 导出 / `STATUS_LABEL.handed_off` 不存在

- [ ] **Step 3: 改 `src/types.ts`**

`TaskStatus` 联合类型加 `| "handed_off"`。`STATUS_LABEL` 加 `handed_off: "Handed off to CloudCLI"`。`Task` 接口加字段，带注释说明语义：

```ts
  /** 驱动权转交给 CloudCLI 的时间戳（epoch ms）。仅 status === "handed_off" 时有意义。 */
  handedOffAt?: number;
```

`isActiveTaskStatus` **不动**（`handed_off` 不在列表里）。

- [ ] **Step 4: 改 `src/App.tsx` 的归一化**

`normalizeInterruptedTasksOnStartup` 改为 `export function`（测试要直接调），并在 `tasks.map` 回调开头加早退，注释写清为什么：

```ts
    // handed_off 的形状恰好是「非活跃 + 可能无活子进程」，而归属信息只存在这个状态里。
    // 不显式跳过，将来有人把它加进 isActiveTaskStatus 就会被静默改写成 interrupted。
    if (task.status === "handed_off") return task;
```

- [ ] **Step 5: 补齐三处穷举**

- `StatusIcon.tsx`：加 `case "handed_off":` 返回 `ExternalLink`（已在 `lucide-react` 用过）size 14，色 `var(--accent)`。沿用该文件现有 inline style 风格（整个文件都是 inline，此处不单独迁移）。
- `TaskListItem.tsx::statusLabelKey`：加 `case "handed_off": return "status.handedOff";`（该函数无 default 分支，TS 穷举检查会报错，必须加）。
- `KanbanView.tsx::columnForStatus`：`handed_off` 走 `default` 返回 `null`（不进看板三列）。确认无需改代码，若 TS 报穷举错再显式加 case。

- [ ] **Step 6: 改 `src-tauri/src/storage.rs`**

Task 结构加字段，紧跟 `attention_requested_at` 之后：

```rust
    #[serde(rename = "handedOffAt", default, skip_serializing_if = "Option::is_none")]
    pub handed_off_at: Option<i64>,
```

- [ ] **Step 7: 加 i18n 文案**

`src/i18n.tsx` 的 en 与 zh 各加（放在 `status.cancelled` 旁边）：
- en: `"status.handedOff": "Handed off to CloudCLI"`
- zh: `"status.handedOff": "已转 CloudCLI"`

- [ ] **Step 8: 运行测试与类型检查**

Run: `pnpm vitest run src/test/handed-off-status.test.ts src/test/i18n-keys.test.ts && pnpm build`
Expected: PASS；`tsc` 无穷举遗漏报错

- [ ] **Step 9: Commit**

```bash
git add src/types.ts src/App.tsx src/components/StatusIcon.tsx src/components/task-panel/TaskListItem.tsx src/components/KanbanView.tsx src/i18n.tsx src-tauri/src/storage.rs src/test/handed-off-status.test.ts
git commit -m "feat(agent): add handed_off task status for CloudCLI session handoff"
```

---

## Task 2: CloudCLI 凭据与 HTTP 客户端（Rust）

**Files:**
- Create: `src-tauri/src/cloudcli.rs`
- Modify: `src-tauri/src/lib.rs:8-34`（`mod cloudcli;`）、`:351+`（`invoke_handler!`）
- Test: `src-tauri/src/cloudcli.rs` 内 `#[cfg(test)] mod tests`（沿用 `happy.rs:684` 的就地测试风格）

**Interfaces:**
- Consumes: Task 1 的无（独立）
- Produces（Tauri 命令，前端 `invoke` 名为 snake_case）:
  - `cloudcli_config_status() -> Result<CloudCliConfigStatus, String>` —— `{ configured: bool, base_url: String }`
  - `cloudcli_save_config(base_url: String, username: String, password: String) -> Result<(), String>`
  - `cloudcli_handoff_eligibility(session_id: String) -> Result<Option<HandoffEligibility>, String>` —— `None` 表示「未配置 / 服务不可达 / 404」，即「本轮无结论，跳过」；`Err` 仅用于真正的程序错误
  - `cloudcli_hand_off_session(session_id: String) -> Result<(), String>`
  - `cloudcli_hand_back_session(session_id: String) -> Result<HandbackResult, String>`
- Produces（序列化给前端的结构，字段 camelCase）:
  - `HandoffEligibility { sessionId: String, canHandOff: bool, canHandBack: bool, handedOffAt: Option<String>, reason: String }`（`handedOffAt` 是 ISO 字符串，CloudCLI 已归一化带 `Z`，前端可直接 `Date.parse`）
  - `HandbackResult { sessionId: String, providerSessionId: String, cwd: Option<String>, resumeCommand: String }`

- [ ] **Step 1: 写失败测试（纯函数部分）**

在 `src-tauri/src/cloudcli.rs` 底部写 `#[cfg(test)] mod tests`，覆盖三件不需要网络的事：

```rust
    #[test]
    fn unwraps_api_success_envelope() {
        // CloudCLI 统一包一层 {success, data}，忘了解包会把整个信封当 payload
        let raw = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":true,
            "canHandBack":false,"handedOffAt":null,"reason":"OK"}}"#;
        let e = parse_eligibility(raw).expect("应解析");
        assert!(e.can_hand_off);
        assert_eq!(e.reason, "OK");
        assert!(e.handed_off_at.is_none());
    }

    #[test]
    fn reads_iso_handed_off_at() {
        let raw = r#"{"success":true,"data":{"sessionId":"s1","canHandOff":false,
            "canHandBack":true,"handedOffAt":"2026-10-25T03:00:00.000Z","reason":"OK"}}"#;
        let e = parse_eligibility(raw).expect("应解析");
        assert_eq!(e.handed_off_at.as_deref(), Some("2026-10-25T03:00:00.000Z"));
    }

    #[test]
    fn builds_endpoint_urls_with_api_providers_prefix() {
        // 设计文档省略了 /api/providers 前缀，漏了会 404
        assert_eq!(
            build_handoff_url("http://127.0.0.1:3001/", "abc", "handoff-eligibility"),
            "http://127.0.0.1:3001/api/providers/sessions/abc/handoff-eligibility"
        );
    }

    #[test]
    fn rejects_session_id_with_path_traversal() {
        // session_id 直接拼进 URL；"../.." 会打到别的端点
        assert!(validate_session_id("ab/cd").is_err());
        assert!(validate_session_id("../secrets").is_err());
        assert!(validate_session_id("6a904af3-21c0-4ad7-b723-06fdc43e8e4e").is_ok());
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli`
Expected: FAIL —— 模块不存在 / 函数未定义

- [ ] **Step 3: 实现 `src-tauri/src/cloudcli.rs`**

骨架照 `happy.rs`（reqwest + `spawn_blocking` + 就地 `#[cfg(test)]`）。要实现的签名：

```rust
fn config_path() -> Result<PathBuf, String>                 // ~/.lingmiao/cloudcli.json，复用 storage::lingmiao_dir()
fn load_config() -> Option<CloudCliConfig>                  // 读不到/解析失败 → None，不报错
fn save_config(cfg: &CloudCliConfig) -> Result<(), String>  // 写入后 chmod 0600（unix）
fn validate_session_id(id: &str) -> Result<(), String>      // 仅允许 [A-Za-z0-9-_]，长度 1..=128
fn build_handoff_url(base: &str, session_id: &str, suffix: &str) -> String
fn parse_eligibility(body: &str) -> Result<HandoffEligibility, String>  // 解 {success,data} 信封
async fn fetch_token(cfg: &CloudCliConfig) -> Result<String, String>   // POST /api/auth/login，取 .token
async fn authed_request(method, url, cfg) -> Result<reqwest::Response, String>
```

关键行为（不是实现细节，是契约）：

- **凭据文件权限 0600**。`~/.lingmiao/cloudcli.json` 含明文密码，必须 `std::os::unix::fs::PermissionsExt` 设 0600（`#[cfg(unix)]`；Windows 跳过）。
- **JWT 只在内存缓存，不落盘**。用一个进程内 `parking_lot::Mutex<Option<String>>` 存，重启即失效。
- **401 时用凭据重登一次**。`authed_request` 收到 401 → 清缓存 → `fetch_token` → 重发一次。第二次仍 401 → 返回 `Err`。不要无限重试。
- **`base_url` 缺省读 `~/.cloudcli/local-server.json` 的 `url` 字段，再回退 `http://127.0.0.1:3001`**。三级回退同 `happy.rs::resolve_server_url` 的模式（配置 > 服务 marker > 默认）。
- **超时 10 秒**，与 `happy.rs::fetch_daemon_children` 一致。
- **`cloudcli_handoff_eligibility` 对「无结论」返回 `Ok(None)`，不返回 `Err`**：未配置凭据、连接失败、HTTP 404、响应 `reason == "SESSION_NOT_FOUND"` 四种都是 `None`。理由见 Review Focus 1/3——服务常态不在跑，对账每次报错会让 APP 不可用。真正的 `Err` 只留给「配置文件损坏」「JSON 结构完全对不上」这类程序错误。
- **所有文件 I/O 与 HTTP 包 `spawn_blocking` / 用 async reqwest**，不阻塞 Tokio 运行时。

- [ ] **Step 4: 注册到 `lib.rs`**

`mod cloudcli;`（按字母序插在 `mod config;` 前）+ `invoke_handler!` 列表加五个命令（放在 `happy::*` 之后，保持模块聚集）。

- [ ] **Step 5: 运行测试**

Run: `cd src-tauri && cargo +stable test cloudcli && cargo +stable build`
Expected: PASS

- [ ] **Step 6: 手动联调**

`cloudcli --port 3001` 起服务，`cloudcli_save_config` 存本机凭据，对一个真实会话 id 调 `cloudcli_handoff_eligibility`，确认拿到 `canHandOff` 与 `reason`。再把服务停掉，确认返回 `Ok(None)` 而不是 `Err`。

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/cloudcli.rs src-tauri/src/lib.rs
git commit -m "feat(agent): add CloudCLI handoff HTTP client and credential storage"
```

---

## Task 3: `hand_off_task` 后端命令

**Files:**
- Modify: `src-tauri/src/pty.rs:1252-1312`（`terminate_child_graceful` 之后、`cancel_task` 旁边）
- Modify: `src-tauri/src/lib.rs`（注册 `pty::hand_off_task`）
- Test: `src-tauri/src/pty.rs` 的 `#[cfg(test)]`（沿用 `:1878` 的真子进程 + TERM trap 模式）

**Interfaces:**
- Consumes: Task 1 的 `handed_off` 状态值
- Produces: Tauri 命令 `hand_off_task(task_id: String, project_path: String) -> Result<(), String>`。行为与 `cancel_task` 的差异只有两点：emit 的 status 是 `"handed_off"` 而非 `"cancelled"`，且**不删任务附件**（会话还要在 CloudCLI 上继续，附件路径已写进提示词，删了对方读不到）。

- [ ] **Step 1: 写失败测试**

```rust
    // 转走必须发 SIGTERM 让 CLI 跑 cleanup 删掉 ~/.claude/sessions/<pid>.json——
    // registry 消失是 CloudCLI 眼里 isTakeoverSafe(undefined)==true 的前提（设计文档地基第 2 条）。
    // SIGKILL 跑不到 cleanup，registry 残留 → CloudCLI 拒绝接管。
    #[test]
    fn hand_off_terminates_child_gracefully() { /* 照 :1878 的 TERM trap exit 42 模式 */ }
```

另加一个纯函数测试，锁住「不删附件」这个与 `cancel_task` 的差异：把「是否清理附件」抽成参数或独立函数后断言。

- [ ] **Step 2: 运行确认失败**

Run: `cd src-tauri && cargo +stable test hand_off`
Expected: FAIL —— 函数未定义

- [ ] **Step 3: 实现 `hand_off_task`**

与 `cancel_task` 共用路径：标记 `cancelled_tasks`（让 `finalize_task_exit` 早退、不覆盖成 `done`/`failed`）、`terminate_child_graceful`、`release_claimed_session_paths`、`cleanup_task_events`。差异两处如 Interfaces 所述。

把 `cancel_task` 与 `hand_off_task` 的公共部分抽成一个私有函数（参数区分 emit 的 status 与是否清附件），避免两份几乎相同的代码漂移。

- [ ] **Step 4: 运行测试**

Run: `cd src-tauri && cargo +stable test && cargo +stable build`
Expected: PASS（含既有的 `cancel_task` SIGTERM 回归测试仍绿）

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/pty.rs src-tauri/src/lib.rs
git commit -m "feat(agent): add hand_off_task command emitting handed_off instead of cancelled"
```

---

## Task 4: 切走与接回的前端动作

**Files:**
- Create: `src/components/running-view/HandOffDialog.tsx`
- Create: `src/components/running-view/HandedOffPane.tsx`
- Modify: `src/components/RunningView.tsx:148-155`（状态判定）、`:775-815`（两处 SessionView 挂载点）、头部动作区
- Modify: `src/App.tsx`（`handleHandOffTask` / `handleHandBackTask`）、`src/components/ProjectPage.tsx:640-660`（透传）
- Modify: `src/styles/panels.ts`、`src/i18n.tsx`、`src-tauri/capabilities/default.json`
- Test: `src/test/handoff-actions.test.tsx`（新建）

**Interfaces:**
- Consumes: Task 1 的 `handed_off` / `handedOffAt`；Task 2 的 `cloudcli_hand_off_session` / `cloudcli_hand_back_session` / `cloudcli_handoff_eligibility`；Task 3 的 `hand_off_task`
- Produces:
  - `HandOffDialog({ open, onConfirm, onCancel })` —— 二次确认
  - `HandedOffPane({ task, sessionPath, onHandBack, onOpenInBrowser, handBackBlocked })`
  - `App.tsx` 的 `handleHandOffTask(taskId: string): Promise<void>` / `handleHandBackTask(taskId: string): Promise<void>`，经 `ProjectPage` 以 `onHandOffTask` / `onHandBackTask` 传到 `RunningView`

- [ ] **Step 1: 写失败测试**

```tsx
// src/test/handoff-actions.test.tsx —— 锁住三件会出 bug 的事
describe("切走", () => {
  it("二次确认文案必须含「终止本地进程」与「当前这一轮会丢」两点", () => {
    // 设计文档反目标第 3 条：不可逆操作没有提示即失败
  });

  it("顺序是先 hand_off_task 再 POST /handoff——进程还活着时标记归属会开双写窗口", () => {
    // 断言 invoke 调用顺序
  });

  it("POST /handoff 失败不回滚：状态仍置 handed_off 并提示手动接管", () => {
    // 进程已经没了，退不回去（设计文档「留给实现者的判断」最后一条）
  });
});

describe("接管回来", () => {
  it("eligibility.reason === RUN_IN_PROGRESS 时按钮禁用并显示「稍后可接回」，不报错", () => {});
  it("canHandBack 为真时调 handback 后走 resume，状态进 pending", () => {});
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/handoff-actions.test.tsx`
Expected: FAIL —— 组件与回调不存在

- [ ] **Step 3: 实现 `HandOffDialog`**

照 `running-view/SessionActionsMenu.tsx::ForkTaskDialog`（`:23`）的 Radix Dialog 结构与 `s.modal*` 样式。正文必须包含两句（i18n key 与文案）：
- `handoff.confirmWillTerminate` / zh `"会终止本地 claude 进程"`
- `handoff.confirmTurnLost` / zh `"当前这一轮会丢，稍后 resume 时模型会重新提问"`

再加一句提示检查 git diff（设计文档地基第 4 条的附带结论：agent 写文件中途被终止可能半完成）：
- `handoff.confirmCheckDiff` / zh `"若 agent 正在改文件，建议切走后看一眼 git diff"`

- [ ] **Step 4: 实现 `handleHandOffTask`**

顺序硬要求（测试已锁）：
1. 弹确认（由 `RunningView` 持有对话框开关，确认后才调本函数）
2. `invoke("hand_off_task", { taskId, projectPath })` —— 先让本地进程死掉
3. `updateTaskStatus(taskId, "handed_off")` + 写 `handedOffAt: Date.now()`
4. `invoke("cloudcli_hand_off_session", { sessionId: task.claudeSessionId })` —— 失败只 toast 警告，**不回滚状态**

`updateTaskStatus` 现签名不接受任意字段，`handedOffAt` 另走一个小 setter（照 `updateTaskHappySession` 的模式写 `updateTaskHandedOffAt`），或扩展 `updateTaskStatus` 的 `extra` 参数类型为 `Pick<Task, "attentionRequestedAt" | "handedOffAt">`。后者改动更小，优先。

- [ ] **Step 5: 实现 `HandedOffPane` 与 `handleHandBackTask`**

Pane 内容：
- 标题 + 转走时间（`handedOffAt` 格式化）
- 「在浏览器中打开」按钮 → `openUrl(`${baseUrl}/session/${sessionId}`)`。URL 形式已核实（SPA 路由 `path:"/session/:sessionId"`）。`baseUrl` 从 `cloudcli_config_status` 拿。照 `RunningView.tsx:274` 的 happy web 打开写法。
- 「接管回来」按钮 → `handleHandBackTask`
- 下方仍渲染 `<SessionView sessionPath={sessionPath} />`（只读，结构性保证无双写）

`handleHandBackTask` 顺序：
1. `invoke("cloudcli_handoff_eligibility", { sessionId })`
2. `reason === "RUN_IN_PROGRESS"` → toast `handoff.runInProgress`（zh `"CloudCLI 正在执行，稍后可接回"`），返回
3. `invoke("cloudcli_hand_back_session", { sessionId })` —— 失败只 toast，继续（本地 resume 不依赖对方的标记）
4. `handleResumeTask(taskId)`（已有函数，自己会把状态置 `pending`）

- [ ] **Step 6: 接进 `RunningView`**

- `const isHandedOff = task.status === "handed_off";`
- 渲染分支插在 `isDetached || isInterrupted` 分支**之前**（优先级最高，避免被别的分支抢走）
- **两处 SessionView 挂载点（`:779` 和 `:812`）都要照顾**：`HandedOffPane` 内部自己渲染 SessionView，所以只需保证 `isHandedOff` 分支在两处之前就短路掉
- 「切到 WEB 会话」入口：加进 `SessionActionsMenu`（已有的「更多」菜单），只在 `isActive && task.agent === "claude" && task.claudeSessionId` 时可点。放菜单里而不是头部主按钮——这是低频且不可逆的操作，不该和「取消」并列。

- [ ] **Step 7: 样式与权限**

`src/styles/panels.ts` 加 `handedOffPane` / `handedOffPaneHeader` / `handedOffPaneTitle` / `handedOffPaneMeta` / `handedOffPaneActions` 系列。颜色一律 `var(--*)`，禁止 hardcode，禁止 `style={{}}`（新组件两个文件都不许出现 inline style）。

`src-tauri/capabilities/default.json` 的 `permissions` 加 `"opener:allow-open-url"`。

- [ ] **Step 8: 运行测试**

Run: `pnpm vitest run src/test/handoff-actions.test.tsx src/test/i18n-keys.test.ts && pnpm build && pnpm lint`
Expected: PASS

- [ ] **Step 9: Commit**

```bash
git add src/components/running-view/HandOffDialog.tsx src/components/running-view/HandedOffPane.tsx src/components/RunningView.tsx src/components/running-view/SessionActionsMenu.tsx src/App.tsx src/components/ProjectPage.tsx src/styles/panels.ts src/i18n.tsx src-tauri/capabilities/default.json src/test/handoff-actions.test.tsx
git commit -m "feat(agent): add hand off to CloudCLI and hand back actions"
```

---

## Task 5: focus 对账与自动放手

**Files:**
- Create: `src/hooks/useHandoffReconciliation.ts`
- Modify: `src/App.tsx`（挂 hook）
- Test: `src/test/handoff-reconciliation.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的状态与字段；Task 2 的 `cloudcli_handoff_eligibility`；Task 3 的 `hand_off_task`
- Produces:
  ```ts
  export function reconcileTask(
    task: Task,
    eligibility: { handedOffAt: string | null } | null,
  ): "hand-off" | "interrupt" | "none"
  ```
  纯函数，对账谓词的唯一真相；以及 `useHandoffReconciliation({ tasks, projects, onHandOff, onInterrupt })` hook，在 `onFocusChanged(true)` 时对每个相关 task 查一次 eligibility 并执行判定结果。

- [ ] **Step 1: 写失败测试**

```ts
// src/test/handoff-reconciliation.test.ts
describe("对账谓词", () => {
  it("handedOffAt 非空 + 任务仍活跃 → hand-off（无论进程是否还在）", () => {
    // 这是本次最关键的一条：CloudCLI 不杀进程就抢走时，registry 文件好好地在，
    // 「registry 不存在 && handedOffAt 非空」那个谓词永不成立。只看归属。
    expect(reconcileTask(task({ status: "running" }), { handedOffAt: "2026-10-25T03:00:00.000Z" }))
      .toBe("hand-off");
  });

  it("handedOffAt 变回 null + 任务是 handed_off → interrupt", () => {
    expect(reconcileTask(task({ status: "handed_off" }), { handedOffAt: null })).toBe("interrupt");
  });

  it("handedOffAt 非空 + 任务已是 handed_off → none（幂等，不重复杀进程）", () => {
    expect(reconcileTask(task({ status: "handed_off" }), { handedOffAt: "...Z" })).toBe("none");
  });

  it("eligibility 为 null（服务不可达 / 404 / 未配置）→ none，保留原状态", () => {
    expect(reconcileTask(task({ status: "handed_off" }), null)).toBe("none");
    expect(reconcileTask(task({ status: "running" }), null)).toBe("none");
  });

  it("终态任务不对账（done / failed / cancelled）", () => {
    for (const s of ["done", "failed", "cancelled"] as const) {
      expect(reconcileTask(task({ status: s }), { handedOffAt: "...Z" })).toBe("none");
    }
  });
});

describe("对账 hook", () => {
  it("跳过没有 claudeSessionId 的任务（codex / 会话未发现）", () => {
    // 不能拿 undefined 拼 URL
  });

  it("跳过非 claude agent 的任务", () => {});

  it("focus 事件触发一次查询，失焦不查", () => {});
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/handoff-reconciliation.test.ts`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 `reconcileTask`**

判定表（与设计文档「对账谓词（修正）」「状态机的出口」逐条对应）：

| `eligibility` | `task.status` | 返回 |
| --- | --- | --- |
| `null` | 任意 | `"none"` |
| `handedOffAt` 非空 | `handed_off` | `"none"` |
| `handedOffAt` 非空 | 活跃态或 `interrupted` | `"hand-off"` |
| `handedOffAt` 非空 | 终态（`done`/`failed`/`cancelled`/`todo`） | `"none"` |
| `handedOffAt` 为 `null` | `handed_off` | `"interrupt"` |
| `handedOffAt` 为 `null` | 其他 | `"none"` |

- [ ] **Step 4: 实现 hook**

```ts
export function useHandoffReconciliation(args: {
  tasks: Task[];
  onHandOff: (taskId: string) => void;   // → invoke hand_off_task + 置 handed_off（不弹确认）
  onInterrupt: (taskId: string) => void; // → updateTaskStatus(taskId, "interrupted")
}): void
```

行为约束：
- 用 `getCurrentWindow().onFocusChanged` 注册，仅 `payload === true` 时跑一轮；`useEffect` 清理里 unlisten。
- 候选集：`task.agent === "claude" && task.claudeSessionId && (isActiveTaskStatus(task.status) || task.status === "handed_off" || task.status === "interrupted")`。
- 用 ref 持最新 `tasks`，避免 tasks 变化导致反复重注册监听（`App.tsx` 里 tasks 高频更新）。
- 串行查询 + 一个 in-flight 守卫：focus 抖动（切窗口来回）不该并发打出多轮请求。
- **自动放手不询问**（设计文档「决定：自动放手」）。但要 toast 告知用户发生了什么：`handoff.autoReleased` / zh `"CloudCLI 已接管该会话，本地进程已停止"`。
- 不加轮询。人不在的时候查没有意义，且每轮会话数 × HTTP 开销。

- [ ] **Step 5: 挂进 `App.tsx`**

`onHandOff` 复用 Task 4 的 `handleHandOffTask` 的后半段（跳过确认与 `POST /handoff`——归属已经是对方的了，再 POST 会撞 `ALREADY_HANDED_OFF` 409）。把那段抽成 `releaseTaskLocally(taskId)` 供两处共用。

- [ ] **Step 6: 运行测试**

Run: `pnpm vitest run && pnpm build && pnpm lint`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/hooks/useHandoffReconciliation.ts src/App.tsx src/i18n.tsx src/test/handoff-reconciliation.test.ts
git commit -m "feat(agent): reconcile session ownership on window focus and auto-release"
```

---

## Task 6: 验收与文档

**Files:**
- Modify: `CHANGELOG.md`
- Modify: `docs/superpowers/specs/2026-10-25-cloudcli-session-switch-design.md`（回填 Step 0.3 的实测结果，若尚未写入）
- Modify: `AGENTS.md`（若状态机/数据模型表需同步 `handed_off` 与 `handedOffAt`）

- [ ] **Step 1: 跑完整回归**

Run: `pnpm build && pnpm test && pnpm lint && cd src-tauri && cargo +stable test`
Expected: 全绿

- [ ] **Step 2: 走设计文档的 9 条功能验收**

`cloudcli --port 3001` + `pnpm tauri dev`，逐条实操并记录证据。**第 6 条最关键**（双写防线，现在就能复现）：本地任务跑完一轮停在 `idle` → 在 CloudCLI 的接管横幅上点接管（不杀进程）→ 回到灵妙 → 确认 focus 后自动 SIGTERM 并置 `handed_off`。

任何一条不过：停下来报告，不要改测试去迁就。

- [ ] **Step 3: 存量数据检查**

打开一个有历史任务的项目，确认所有任务状态显示正常（`handedOffAt` 字段缺失不影响旧任务，`status` 是 `String` 无白名单校验，理论上无需迁移——实操确认）。

- [ ] **Step 4: 写 CHANGELOG**

按仓库现有风格（顶部追加、`feat(scope): ` 开头、中文、写清根因与取舍）。必须写到：`handed_off` 为什么不进活跃态、对账谓词为什么只看归属、`POST /handoff` 失败为什么不回滚、WEB 展示为什么是占位而非内嵌 webview（Spec A 未落地）。

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md AGENTS.md docs/superpowers/specs/2026-10-25-cloudcli-session-switch-design.md
git commit -m "docs: record CloudCLI session handoff behavior and verification"
```

---

## 自审记录

**Spec 覆盖**：交付范围四项 → Task 3+4（切走）、Task 5（对账+自动放手）、Task 4（接管回来）、Task 4（WEB 降级占位）。数据模型五处改动 → Task 1 全覆盖（`normalizeTasks` 实际名为 `normalizeInterruptedTasksOnStartup`）。CloudCLI 契约四端点 → Task 2（`handoff-candidates` 明确不用）。状态机三个出口 → Task 4（resume）+ Task 5（两个 `interrupted` 出口收敛到同一判定）。必须实测项的地基那条 → Step 0.2。

**与设计文档的三处偏差**（已核实，按实际写）：
1. 端点路径带 `/api/providers` 前缀，且全部需要 JWT Bearer（`auth.middleware.ts:25`）。文档假定 Spec A 提供 token，Spec A 未落地 → Task 2 自带最小凭据存储（`~/.lingmiao/cloudcli.json` 0600，Spec A §5.5 的真子集，落地后直接接管）。
2. `normalizeTasks` 实际函数名 `normalizeInterruptedTasksOnStartup`（`src/App.tsx:187`）。
3. 响应包在 `{success, data}` 信封里（`createApiSuccessResponse`），文档的示例 JSON 是解包后的。

**未覆盖的设计文档「必须实测」项**：`SessionView` 在 CloudCLI 追加同一 jsonl 时是否自动刷新（已有 `session-view-race.test.tsx` 覆盖相关逻辑，Task 6 Step 2 第 3 条验收会实际暴露）；webview token 注入（本次不做内嵌 webview，不适用）；resume 后 `claudeSessionId` 是否对得上（Task 6 Step 2 第 3 条验收覆盖）。
