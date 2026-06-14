# Happy 同级 Agent 类型 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 happy 做成与 Claude Code / Codex 同级的第三种 agent 类型，本地任务直 spawn happy PTY（实时终端 + web/app 可见），并通过 daemon HTTP 提供远程会话只读列表。

**Architecture:** 双通路。通路①本地任务复用现有 claude PTY 路径（happy 不加子命令即等于 claude），仅在 `run_task`/`resume_task` 入口对 happy 做三点特化：强制 `use_hooks=false`、不预生成 `--session-id`、接专属日志 watcher。通路②新增 `happy.rs` 模块，读 `~/.happy/daemon.state.json` 拿 httpPort 后 POST daemon 本地 HTTP（list/stop），前端新增 `HappyRemotePanel` 只读面板。

**Tech Stack:** Rust + Tauri 2（后端，reqwest 0.13 已在依赖、edition 2021）；React 19 + TypeScript + Radix UI（前端）；vitest（前端测试）。后端 cargo 命令须加 `+stable`。

---

## 前置条件（执行前必读）

1. **旧 happy 残留已清理**：本计划假设独立分支已移除 `pty.rs::resolve_happy_launch`、`run_task`/`resume_task` 的 `use_happy` 参数、`app_settings::check_happy_available`、`lib.rs` 中 `check_happy_available` 注册、`session.rs::run_status_session_watcher` 的 happy 相关分支、前端 `useHappy`/`HAPPY_SYNC_ENABLED`/`check_happy_available` 调用、`types.ts` 的 `useHappy` 字段、`storage.rs` 的 `use_happy` 字段。
   - **执行 Task 1 前先验证**：`rg -i "use_happy|useHappy|resolve_happy_launch|HAPPY_SYNC_ENABLED|check_happy_available" src src-tauri` 应**无输出**。若仍有残留，先停下与用户确认清理分支是否已合并。

2. **本机已装 happy**：`happy --version` 可执行；`~/.happy/` 目录存在。Task 0 spike 依赖真实 happy 运行。

3. **工具链**：所有 `cargo` 命令加 `+stable`（默认 nightly 会因 pathfinder_simd 报错）。

---

## 文件结构

**后端（`src-tauri/src/`）：**
- `pty.rs`（修改）— `run_task`/`resume_task` 加 happy 分支；新增 `build_happy_cmd`；引入 `AgentKind` 判定辅助。
- `session.rs`（修改）— 新增 `spawn_happy_session_watcher` + happy log 解析纯函数 `parse_happy_hook_line`。
- `happy.rs`（新建）— daemon 状态读取 + 4 个 Tauri 命令。
- `lib.rs`（修改）— `mod happy;` + 注册 4 命令。
- `storage.rs`（修改）— Task 结构体加 `happy_session_id` / `happy_starting_mode`。

**前端（`src/`）：**
- `types.ts`（修改）— `AgentType` 加 `"happy"`；`Task` 加 `happySessionId`/`happyStartingMode`。
- `components/new-task/AgentPermSelector.tsx`（修改）— `AGENTS` 数组加 happy + label/icon。
- `components/HappyRemotePanel.tsx`（新建）— 远程会话只读面板。
- `components/RightToolbar.tsx`（修改）— 加 happy 面板按钮。
- `hooks/useProjectPanels.ts`（修改）— `RightPanel` 类型加 `"happy-remote"`。
- `components/ProjectPage.tsx`（修改）— 渲染 `HappyRemotePanel`。

---

## Task 0: Spike — 验证 pid↔log 文件名对应关系（不可跳）

**目的：** 确认 nezha spawn 的进程 pid 是否与 `~/.happy/logs/<date>-pid-<pid>.log` 文件名里的 pid 一致。这是通路①会话发现成败的唯一未验证假设，结论决定 Task 4 的 watcher 用「按 pid 直查」还是「按 cwd+时间窗口兜底」。

**Files:**
- Create: `docs/superpowers/spikes/2026-06-15-happy-pid-log.md`（结论记录）

- [ ] **Step 1: 手动起一个 happy 进程并记录其 pid**

在一个测试目录运行（前台，便于拿 pid）：

```bash
cd /tmp && mkdir -p happy-spike && cd happy-spike
happy --yolo &
echo "SPAWNED_PID=$!"
sleep 8   # 等 happy 起 claude + 写 SessionStart hook 日志
```

记下 `SPAWNED_PID`。

- [ ] **Step 2: 检查 logs 目录里的文件名 pid 与 hook 行内容**

```bash
ls -t ~/.happy/logs/*.log | head -5
# 找包含 hook 行的最新日志
rg -l "Received session hook" ~/.happy/logs/*.log | head -3
# 看 hook 行的 pid/cwd
rg "Received session hook" ~/.happy/logs/*.log | tail -3
```

观察三件事并记录到 spike 文档：
1. 文件名 `*-pid-<N>.log` 的 `<N>` 是否等于 `SPAWNED_PID`？
2. hook 行 JSON 里的 `cwd` 是否等于 `/tmp/happy-spike`？
3. hook 行 JSON 里 `session_id` 与 `transcript_path` 的实际格式样例（抄一行原文）。

- [ ] **Step 3: 清理 spike 进程**

```bash
kill %1 2>/dev/null; rm -rf /tmp/happy-spike
```

- [ ] **Step 4: 写结论文档**

创建 `docs/superpowers/spikes/2026-06-15-happy-pid-log.md`，记录：
- pid 是否一致（决策：一致→Task 4 按 pid 查文件名；不一致→Task 4 按 cwd+mtime 时间窗口在 logs 目录找最新含匹配 cwd 的 hook 行）。
- 一条真实 hook 行原文（供 Task 3 正则测试用例使用）。

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/spikes/2026-06-15-happy-pid-log.md
git commit -m "spike: 验证 happy pid 与 log 文件名对应关系"
```

---

## Task 1: 数据模型 — TS 与 Rust 同步加 happy 类型与字段

**Files:**
- Modify: `src/types.ts:11`（AgentType）+ Task 接口
- Modify: `src-tauri/src/storage.rs`（Task 结构体）

- [ ] **Step 1: 扩展 AgentType 联合类型**

`src/types.ts:11`，把：

```typescript
export type AgentType = "claude" | "codex";
```

改为：

```typescript
export type AgentType = "claude" | "codex" | "happy";
```

- [ ] **Step 2: Task 接口加 happy 专属字段**

`src/types.ts` 的 `Task` 接口内（紧跟现有 `codexSessionPath?` 之类字段之后）新增：

```typescript
  /** happy 自分配的 session id，用于 happy resume <id>。缺省=无法 resume。 */
  happySessionId?: string;
  /** happy 启动模式，默认 local。 */
  happyStartingMode?: "local" | "remote";
```

- [ ] **Step 3: Rust Task 结构体同步新增字段**

`src-tauri/src/storage.rs`，在 Task 结构体内（参考现有 `claude_session_id` 等 serde 字段写法）新增：

```rust
    #[serde(rename = "happySessionId", default, skip_serializing_if = "Option::is_none")]
    pub happy_session_id: Option<String>,
    #[serde(rename = "happyStartingMode", default, skip_serializing_if = "Option::is_none")]
    pub happy_starting_mode: Option<String>,
```

- [ ] **Step 4: 类型检查 + 编译验证**

```bash
pnpm build   # tsc 类型检查通过（AgentType 扩展不应破坏现有 switch）
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

Expected: 两者均通过。`pnpm build` 若因现有 `agent === "claude" ? A : B` 三元在 happy 下走 else 分支报逻辑问题，记下位置留给 Task 5 修（此步只要类型通过）。

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src-tauri/src/storage.rs
git commit -m "feat(happy): 数据模型加 happy agent 类型与 session 字段"
```

---

## Task 2: 后端 — build_happy_cmd 启动命令构建（TDD）

happy 透传所有 claude flag，权限映射复用 claude 三态。happy 不加子命令即等于 claude。

**Files:**
- Modify: `src-tauri/src/pty.rs`（新增 `build_happy_cmd` + 测试 mod）

- [ ] **Step 1: 写失败测试**

在 `src-tauri/src/pty.rs` 末尾新增（若文件已有 `#[cfg(test)]` mod 则并入）：

```rust
#[cfg(test)]
mod happy_cmd_tests {
    use super::*;

    // CommandBuilder 无法直接读回 args，故用 get_argv() 收集。
    // portable_pty::CommandBuilder 提供 get_argv()（返回含 program 的迭代）。
    fn argv_of(c: &CommandBuilder) -> Vec<String> {
        c.get_argv().iter().map(|s| s.to_string_lossy().to_string()).collect()
    }

    #[test]
    fn happy_ask_uses_permission_default() {
        let c = build_happy_cmd("happy", "ask");
        let argv = argv_of(&c);
        assert!(argv.windows(2).any(|w| w[0] == "--permission-mode" && w[1] == "default"),
            "ask 应映射 --permission-mode default, got {:?}", argv);
    }

    #[test]
    fn happy_auto_edit_uses_accept_edits() {
        let c = build_happy_cmd("happy", "auto_edit");
        let argv = argv_of(&c);
        assert!(argv.windows(2).any(|w| w[0] == "--permission-mode" && w[1] == "acceptEdits"),
            "auto_edit 应映射 acceptEdits, got {:?}", argv);
    }

    #[test]
    fn happy_full_access_uses_yolo() {
        let c = build_happy_cmd("happy", "full_access");
        let argv = argv_of(&c);
        assert!(argv.iter().any(|a| a == "--yolo"),
            "full_access 应映射 --yolo, got {:?}", argv);
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy_cmd_tests
```

Expected: FAIL（`build_happy_cmd` 未定义）。

- [ ] **Step 3: 实现 build_happy_cmd**

在 `src-tauri/src/pty.rs` 的 `build_codex_cmd` 之后新增。注意 happy 用 `--yolo` 而非 claude 的 `--dangerously-skip-permissions`（happy 自己的 sugar）：

```rust
/// 为 happy 命令构建 CommandBuilder。happy 不加子命令即包装 claude，
/// 透传所有 claude flag；权限映射复用 claude 三态，但 full_access 用 happy
/// 专属的 --yolo（= --dangerously-skip-permissions）。
fn build_happy_cmd(agent_bin: &str, permission_mode: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    #[cfg(target_os = "macos")]
    c.env("CLAUDE_CODE_DISABLE_MOUSE", "1");
    match permission_mode {
        "ask" => {
            c.arg("--permission-mode");
            c.arg("default");
        }
        "auto_edit" => {
            c.arg("--permission-mode");
            c.arg("acceptEdits");
        }
        "full_access" => {
            c.arg("--yolo");
        }
        _ => {}
    }
    c
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy_cmd_tests
```

Expected: 3 passed。若 `get_argv()` API 名不符，用 `cargo +stable doc --open -p portable-pty` 查 CommandBuilder 实际读 argv 的方法名并替换（portable_pty 版本差异）。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/pty.rs
git commit -m "feat(happy): build_happy_cmd 权限映射 (--yolo)"
```

---

## Task 3: 后端 — happy log hook 行解析纯函数（TDD）

把日志解析做成无 IO 纯函数，便于测试锁定格式（happy beta 格式易变）。用 Task 0 spike 抄回的真实 hook 行作测试用例。

**Files:**
- Modify: `src-tauri/src/session.rs`（新增 `parse_happy_hook_line` + 测试）

- [ ] **Step 1: 写失败测试**

在 `src-tauri/src/session.rs` 的 `#[cfg(test)]` mod 内新增（用 spike 抄回的真实行替换下方样例中的占位 id/path，保持 JSON 结构）：

```rust
#[cfg(test)]
mod happy_log_tests {
    use super::*;

    const SAMPLE: &str = r#"2026-06-15 [hookServer] Received session hook: {"session_id":"e21d0050-1111-2222-3333-444455556666","transcript_path":"/Users/x/.claude/projects/foo/e21d0050.jsonl","cwd":"/tmp/happy-spike","hook_event_name":"SessionStart"}"#;

    #[test]
    fn parses_session_id_and_paths() {
        let got = parse_happy_hook_line(SAMPLE).expect("应解析出 hook");
        assert_eq!(got.session_id, "e21d0050-1111-2222-3333-444455556666");
        assert_eq!(got.cwd, "/tmp/happy-spike");
        assert_eq!(got.transcript_path, "/Users/x/.claude/projects/foo/e21d0050.jsonl");
    }

    #[test]
    fn ignores_non_hook_line() {
        assert!(parse_happy_hook_line("2026-06-15 [daemon] heartbeat ok").is_none());
    }

    #[test]
    fn ignores_malformed_json() {
        let bad = r#"[hookServer] Received session hook: {not json}"#;
        assert!(parse_happy_hook_line(bad).is_none());
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy_log_tests
```

Expected: FAIL（`parse_happy_hook_line` / `HappyHook` 未定义）。

- [ ] **Step 3: 实现解析函数**

在 `src-tauri/src/session.rs` 顶部（与其他 struct 同区）新增。用 `serde_json` 解析花括号片段，避免脆弱正则：

```rust
/// 从 happy 日志的一行里解析 SessionStart hook。非 hook 行 / 畸形 JSON 返回 None。
pub(crate) struct HappyHook {
    pub session_id: String,
    pub transcript_path: String,
    pub cwd: String,
}

pub(crate) fn parse_happy_hook_line(line: &str) -> Option<HappyHook> {
    if !line.contains("Received session hook") {
        return None;
    }
    let start = line.find('{')?;
    let json = &line[start..];
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    Some(HappyHook {
        session_id: v.get("session_id")?.as_str()?.to_string(),
        transcript_path: v.get("transcript_path")?.as_str()?.to_string(),
        cwd: v.get("cwd")?.as_str()?.to_string(),
    })
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy_log_tests
```

Expected: 3 passed。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/session.rs
git commit -m "feat(happy): 日志 hook 行解析纯函数 parse_happy_hook_line"
```

---

## Task 4: 后端 — happy session watcher + run_task/resume_task 接线

happy 是唯一既不能用 hook 链路、也不能用 `/status` 的 agent（happy 吞掉 nezha 注入的 `--settings`、拦截 `/status`）。故 happy 任务：强制 `use_hooks=false`、不预生成 `--session-id`、接专属日志 watcher。

> **依赖 Task 0 结论**：若 spike 判定 pid 一致 → watcher 按 pid 拼 log 文件名；若不一致 → 按 cwd + mtime 在 logs 目录找最新含匹配 cwd 的 hook 行。下方实现给「按 cwd+mtime 兜底」版本（更鲁棒，pid 一致时也正确）。

**Files:**
- Modify: `src-tauri/src/session.rs`（新增 `spawn_happy_session_watcher`）
- Modify: `src-tauri/src/pty.rs`（`run_task`/`resume_task` 加 happy 分支）

- [ ] **Step 1: 实现 spawn_happy_session_watcher**

在 `src-tauri/src/session.rs` 新增。逻辑：spawn_blocking 里轮询 logs 目录（最多 ~30s），找 cwd 匹配且 mtime 在任务启动后的最新 hook 行，拿到后写回 Task 的 `happySessionId` + `claudeSessionPath`（复用现有会话查看器），并向前端 emit `task-session`。

```rust
/// happy 模式专属会话发现：解析 ~/.happy/logs/*.log 的 SessionStart hook 行。
/// 不依赖 hook 注入 / /status（happy 会拦截两者）。
pub(crate) fn spawn_happy_session_watcher(
    app: AppHandle,
    task_id: String,
    project_path: String,
) {
    use std::time::{Duration, Instant, SystemTime};
    tokio::task::spawn_blocking(move || {
        let logs_dir = match dirs::home_dir() {
            Some(h) => h.join(".happy").join("logs"),
            None => return,
        };
        let started = SystemTime::now();
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if Instant::now() > deadline {
                return; // 兜底：放弃发现，任务仍正常结束
            }
            if let Some(hook) = scan_happy_logs(&logs_dir, &project_path, started) {
                // session_id（happy 写的是 claude 真实 session uuid）→ claudeSessionPath 用 transcript_path
                emit_happy_session(&app, &task_id, &hook);
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

/// 扫描 logs 目录，返回 cwd 匹配 project_path 且日志 mtime 晚于 started 的最新 hook。
fn scan_happy_logs(
    logs_dir: &std::path::Path,
    project_path: &str,
    started: std::time::SystemTime,
) -> Option<HappyHook> {
    let entries = std::fs::read_dir(logs_dir).ok()?;
    let mut newest: Option<(std::time::SystemTime, HappyHook)> = None;
    for e in entries.flatten() {
        let meta = match e.metadata() { Ok(m) => m, Err(_) => continue };
        let mtime = meta.modified().ok()?;
        if mtime < started { continue; }
        let content = match std::fs::read_to_string(e.path()) { Ok(c) => c, Err(_) => continue };
        for line in content.lines() {
            if let Some(hook) = parse_happy_hook_line(line) {
                if hook.cwd == project_path {
                    let take = match &newest { Some((t, _)) => mtime > *t, None => true };
                    if take { newest = Some((mtime, hook)); }
                }
            }
        }
    }
    newest.map(|(_, h)| h)
}

/// 把发现的 happy 会话写回 task store 并通知前端。
fn emit_happy_session(app: &AppHandle, task_id: &str, hook: &HappyHook) {
    let _ = app.emit(
        "task-session",
        serde_json::json!({
            "task_id": task_id,
            "session_id": hook.session_id,
            "session_path": hook.transcript_path,
        }),
    );
}
```

注意：`dirs` crate 是否已在依赖——若 `cargo +stable check` 报 `dirs` 未找到，改用 `std::env::var("HOME")`（unix）/现有 home 解析工具（grep `home_dir\|dirs::` 找仓库现有用法复用）。

- [ ] **Step 2: 验证编译**

```bash
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

Expected: 通过。`emit` 需 `use tauri::Emitter;`（文件顶部若无则加）。

- [ ] **Step 3: run_task 加 happy 分支**

`src-tauri/src/pty.rs::run_task`，在现有 `let is_codex = agent == "codex";` 之后加：

```rust
    let is_happy = agent == "happy";
```

把 `use_explicit_session` 的计算条件加上 `!is_happy`（happy 不预生成 session-id）：

```rust
    let use_explicit_session = !is_codex
        && !is_happy
        && tokio::task::spawn_blocking(|| crate::app_settings::claude_version_gte("2.1.87"))
            .await
            .unwrap_or(false);
```

把 `use_hooks` 计算改为 happy 强制 false：

```rust
    let use_hooks = if is_happy {
        false
    } else {
        let agent = agent.clone();
        tokio::task::spawn_blocking(move || crate::hooks::usable_for(&agent))
            .await
            .unwrap_or(false)
    };
```

- [ ] **Step 4: run_task 的 cmd 构建加 happy 分支**

把现有 `let mut cmd = if is_codex { ... } else { ...claude... };` 改为三分支。happy 分支用 `build_happy_cmd`，happy 进程路径用 `detect_path("happy")`：

```rust
    let mut cmd = if is_happy {
        let happy_bin = crate::platform::detect_path("happy");
        let mut c = build_happy_cmd(&happy_bin, &permission_mode);
        // happy 不注入 --session-id（被忽略）、不注入 --settings（被吞）。
        // 空 prompt 进交互式 REPL。
        if !final_prompt.is_empty() {
            c.arg(&final_prompt);
        }
        c
    } else if is_codex {
        // ...保持现有 codex 分支不变...
    } else {
        // ...保持现有 claude 分支不变...
    };
```

> 实现时把现有 codex/claude 分支体原样搬入对应 else if / else，不要改动其内部逻辑。

- [ ] **Step 5: run_task 的 watcher 接线加 happy 分支**

现有尾部 `let session_tx = if use_hooks { None } else { ...spawn_status_session_watcher... }`。改为：happy 走专属 watcher 且不需要 session_tx 转发通道：

```rust
    let session_tx = if is_happy {
        crate::session::spawn_happy_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
        );
        None
    } else if use_hooks {
        None
    } else {
        let (session_tx, session_rx) = std::sync::mpsc::channel::<String>();
        spawn_status_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
            is_codex,
            session_rx,
            pre_session_id,
            final_prompt.is_empty(),
        );
        Some(session_tx)
    };
```

`spawn_exit_monitor(app, task_id, project_path, is_codex)` 保持原样（happy 走 claude=false 的 finalize 路径，正确）。

- [ ] **Step 6: resume_task 加 happy 分支**

`src-tauri/src/pty.rs::resume_task`，同样加 `let is_happy = agent == "happy";`，`use_hooks` 同 Step 3 改法。cmd 构建加 happy 分支——happy resume 用 happy 自己的 session id：

```rust
    let mut cmd = if is_happy {
        let happy_bin = crate::platform::detect_path("happy");
        let mut c = build_happy_cmd(&happy_bin, &permission_mode);
        c.arg("resume");
        c.arg(&session_id);  // 这里 session_id 是 happySessionId（前端传入）
        c
    } else if is_codex {
        // ...现有 codex 分支...
    } else {
        // ...现有 claude 分支...
    };
```

resume 的 watcher 接线同 run_task Step 5 加 happy 分支。

- [ ] **Step 7: 全量编译 + 已有测试不回归**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml
```

Expected: 全绿（含 Task 2/3 新测试 + 现有测试）。

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src/pty.rs src-tauri/src/session.rs
git commit -m "feat(happy): run_task/resume_task happy 分支 + 日志 watcher"
```

---

## Task 5: 前端 — AgentPermSelector 加 happy 选项

**Files:**
- Modify: `src/components/new-task/AgentPermSelector.tsx`
- Modify: `src/components/NewTaskView.tsx`（三元 `agent === "claude" ? ... : ...` 处理 happy）
- Create: `src/assets/happy.svg`（若无 happy 图标，复用 claude 图标占位，留 TODO 换正式图标）

- [ ] **Step 1: AgentPermSelector 加 happy 到 AGENTS + label/icon**

`src/components/new-task/AgentPermSelector.tsx`：

把 `const AGENTS: AgentType[] = ["claude", "codex"];` 改为：

```typescript
const AGENTS: AgentType[] = ["claude", "codex", "happy"];
```

`agentLabel` 改为：

```typescript
function agentLabel(agent: AgentType): string {
  if (agent === "claude") return "Claude Code";
  if (agent === "codex") return "Codex";
  return "Happy";
}
```

`agentIcon` 改为（happy 暂复用 claude 图标，待正式图标）：

```typescript
function agentIcon(agent: AgentType): string {
  if (agent === "codex") return chatgptLogo;
  return claudeLogo; // claude + happy（happy 正式图标 TODO）
}
```

- [ ] **Step 2: NewTaskView 默认 agent 解析放行 happy**

`src/components/NewTaskView.tsx:225` 附近，把：

```typescript
if (defaultAgent === "claude" || defaultAgent === "codex") {
```

改为：

```typescript
if (defaultAgent === "claude" || defaultAgent === "codex" || defaultAgent === "happy") {
```

- [ ] **Step 3: NewTaskView 文档名 / 提示三元归一**

`src/components/NewTaskView.tsx` 多处 `agent === "claude" ? "CLAUDE.md" : "AGENTS.md"`：happy 包装 claude，应视同 claude 用 CLAUDE.md。新增 helper 放文件顶部：

```typescript
// happy 包装 claude，文档/提示按 claude 处理
const isClaudeLike = (a: AgentType) => a === "claude" || a === "happy";
```

把这些三元里的 `agent === "claude"` 替换为 `isClaudeLike(agent)`（含 docFile、gif、CLAUDE.md 提示、slash 命令判断 `agent === "claude" && slashIdx`）。`agentName`（hook 提示）happy 显示 "Happy"：

```typescript
const agentName = agent === "claude" ? "Claude Code" : agent === "codex" ? "Codex" : "Happy";
```

- [ ] **Step 4: happy 安装校验（不可用则禁用选项）**

happy 未安装时不应能选。NewTaskView 已无 `check_happy_available`（前置已删）。新增后端命令复用：在 Task 6 的 `happy.rs` 会提供 `happy_available`。本步先加前端调用占位，Task 6 完成后接通：

在 NewTaskView 加状态：

```typescript
const [happyAvailable, setHappyAvailable] = useState(true); // Task 6 接通后改默认 false + 探测
useEffect(() => {
  invoke<boolean>("happy_available").then(setHappyAvailable).catch(() => setHappyAvailable(false));
}, []);
```

把 `happyAvailable` 透传给 `AgentPermSelector`，在 happy 选项上 `disabled={!happyAvailable}` 并加 title 提示「需安装 happy CLI」。

> 注：`happy_available` 命令在 Task 6 实现。本 Task 先写调用，Task 6 前该 invoke 会 reject → catch 置 false（happy 选项禁用），不阻塞。

- [ ] **Step 5: 前端类型检查 + 测试**

```bash
pnpm build
pnpm test
```

Expected: tsc 通过；现有 vitest 不回归（`skill-selector-filter.test.tsx` 等）。

- [ ] **Step 6: Commit**

```bash
git add src/components/new-task/AgentPermSelector.tsx src/components/NewTaskView.tsx
git commit -m "feat(happy): NewTaskView agent 选择加 happy + 安装校验"
```

---

## Task 6: 后端 — happy.rs 模块 + daemon 代理命令

**Files:**
- Create: `src-tauri/src/happy.rs`
- Modify: `src-tauri/src/lib.rs`（`mod happy;` + 注册命令）

daemon.state.json 实测结构：`{ "pid": <num>, "httpPort": <num>, ... }`。daemon HTTP：`POST http://127.0.0.1:<httpPort>/list` → `{children:[{startedBy,happySessionId,pid}]}`；`POST /stop-session {sessionId}` → `{success}`。全部命令用 `spawn_blocking` 或 async reqwest（参考 `usage.rs` 的 `HTTP_CLIENT`）。

- [ ] **Step 1: 写 daemon.state.json 解析测试**

创建 `src-tauri/src/happy.rs`，先写测试：

```rust
//! happy daemon 本地 HTTP 代理：只读远程会话列表 + stop。
//! 不连 backend、不做加密——全甩给 happy 官方 daemon 维护。

use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
pub struct DaemonState {
    pub pid: u32,
    #[serde(rename = "httpPort")]
    pub http_port: u16,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RemoteSession {
    #[serde(rename = "startedBy")]
    pub started_by: String,
    #[serde(rename = "happySessionId")]
    pub happy_session_id: String,
    pub pid: u32,
}

fn parse_daemon_state(json: &str) -> Option<DaemonState> {
    serde_json::from_str(json).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_daemon_state() {
        let s = r#"{"pid":13433,"httpPort":52167,"startTime":"x","startedWithCliVersion":"1.1.8"}"#;
        let st = parse_daemon_state(s).expect("应解析");
        assert_eq!(st.pid, 13433);
        assert_eq!(st.http_port, 52167);
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_daemon_state("not json").is_none());
    }

    #[test]
    fn parses_list_children() {
        let s = r#"{"children":[{"startedBy":"daemon","happySessionId":"cmq6","pid":99}]}"#;
        #[derive(Deserialize)]
        struct ListResp { children: Vec<RemoteSession> }
        let r: ListResp = serde_json::from_str(s).unwrap();
        assert_eq!(r.children.len(), 1);
        assert_eq!(r.children[0].happy_session_id, "cmq6");
        assert_eq!(r.children[0].started_by, "daemon");
    }
}
```

- [ ] **Step 2: 注册 mod 并运行测试确认失败→通过**

`src-tauri/src/lib.rs` 在 mod 列表加 `mod happy;`（按字母序在 `mod git;` 后、`mod hooks;` 前）。

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy::
```

Expected: 3 passed（纯解析逻辑，应直接过）。

- [ ] **Step 3: 实现 daemon 状态读取 + happy_available + happy_daemon_status**

在 `src-tauri/src/happy.rs` 追加。home 解析复用仓库现有方式（grep `home_dir` 确认；下用 std env 兜底）：

```rust
use tauri::AppHandle;

fn happy_home() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".happy"))
}

fn read_daemon_state() -> Option<DaemonState> {
    let path = happy_home()?.join("daemon.state.json");
    let content = std::fs::read_to_string(path).ok()?;
    parse_daemon_state(&content)
}

/// pid 探活（unix: kill(pid,0)）。
fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    unsafe { libc::kill(pid as i32, 0) == 0 }
    #[cfg(not(unix))]
    { true }
}

#[tauri::command]
pub async fn happy_available() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| !crate::platform::detect_path("happy").is_empty())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn happy_daemon_status() -> Result<Option<u16>, String> {
    tokio::task::spawn_blocking(|| {
        read_daemon_state().filter(|s| pid_alive(s.pid)).map(|s| s.http_port)
    })
    .await
    .map_err(|e| e.to_string())
}
```

> `libc` 是否在依赖：`grep -n "^libc" src-tauri/Cargo.toml`。若无，用 `std::process::Command::new("kill").arg("-0").arg(pid)` 探活替代，或加 `libc` 依赖（pin 版本）。

- [ ] **Step 4: 实现 happy_daemon_ensure（按需拉起）**

```rust
#[tauri::command]
pub async fn happy_daemon_ensure() -> Result<u16, String> {
    use std::time::{Duration, Instant};
    // 已运行直接返回
    if let Some(port) = tokio::task::spawn_blocking(|| {
        read_daemon_state().filter(|s| pid_alive(s.pid)).map(|s| s.http_port)
    }).await.map_err(|e| e.to_string())? {
        return Ok(port);
    }
    // 拉起：happy daemon start（detached，由 happy 自己 spawn-sync）
    let happy = crate::platform::detect_path("happy");
    if happy.is_empty() {
        return Err("happy 未安装".into());
    }
    tokio::task::spawn_blocking(move || {
        std::process::Command::new(&happy).arg("daemon").arg("start").spawn()
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    // 轮询直到 state ready（最多 5s）
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(port) = tokio::task::spawn_blocking(|| {
            read_daemon_state().filter(|s| pid_alive(s.pid)).map(|s| s.http_port)
        }).await.map_err(|e| e.to_string())? {
            return Ok(port);
        }
        if Instant::now() > deadline {
            return Err("daemon 启动超时".into());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}
```

- [ ] **Step 5: 实现 happy_list_remote_sessions + happy_stop_remote_session**

```rust
#[derive(Deserialize)]
struct ListResp { children: Vec<RemoteSession> }

async fn daemon_port_or_err() -> Result<u16, String> {
    happy_daemon_status().await?.ok_or_else(|| "daemon 未运行".to_string())
}

#[tauri::command]
pub async fn happy_list_remote_sessions() -> Result<Vec<RemoteSession>, String> {
    let port = daemon_port_or_err().await?;
    let url = format!("http://127.0.0.1:{}/list", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({}))
        .timeout(std::time::Duration::from_secs(10))
        .send().await.map_err(|e| e.to_string())?;
    let body: ListResp = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body.children)
}

#[tauri::command]
pub async fn happy_stop_remote_session(session_id: String) -> Result<bool, String> {
    let port = daemon_port_or_err().await?;
    let url = format!("http://127.0.0.1:{}/stop-session", port);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({ "sessionId": session_id }))
        .timeout(std::time::Duration::from_secs(10))
        .send().await.map_err(|e| e.to_string())?;
    let v: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(v.get("success").and_then(|b| b.as_bool()).unwrap_or(false))
}
```

- [ ] **Step 6: lib.rs 注册 5 个命令**

`src-tauri/src/lib.rs` 的 `generate_handler!` 列表内加：

```rust
            happy::happy_available,
            happy::happy_daemon_status,
            happy::happy_daemon_ensure,
            happy::happy_list_remote_sessions,
            happy::happy_stop_remote_session,
```

- [ ] **Step 7: 编译 + 测试**

```bash
cargo +stable test --manifest-path src-tauri/Cargo.toml happy::
cargo +stable check --manifest-path src-tauri/Cargo.toml
```

Expected: 测试通过，check 通过。

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src/happy.rs src-tauri/src/lib.rs
git commit -m "feat(happy): happy.rs daemon 代理模块 + 5 个 Tauri 命令"
```

---

## Task 7: 前端 — HappyRemotePanel 远程会话只读面板

**Files:**
- Create: `src/components/HappyRemotePanel.tsx`
- Modify: `src/hooks/useProjectPanels.ts:3`（RightPanel 类型）
- Modify: `src/components/RightToolbar.tsx`（加按钮）
- Modify: `src/components/ProjectPage.tsx`（渲染面板）

- [ ] **Step 1: RightPanel 类型加 happy-remote**

`src/hooks/useProjectPanels.ts:3`：

```typescript
type RightPanel = "files" | "git-changes" | "git-history" | "happy-remote" | null;
```

- [ ] **Step 2: RightToolbar 加 happy 面板按钮**

`src/components/RightToolbar.tsx`，import 加图标 `Smartphone`（lucide-react）。在 `buttons` 数组末尾加：

```typescript
    { key: "happy-remote", icon: <Smartphone size={17} />, title: t("toolbar.happyRemote") },
```

i18n key `toolbar.happyRemote`：在 `src/i18n.tsx` 的 zh/en `toolbar` 段加（zh: "Happy 远程会话"，en: "Happy Remote Sessions"）。

- [ ] **Step 3: 写 HappyRemotePanel 组件**

创建 `src/components/HappyRemotePanel.tsx`。三态：加载中 / 空 / 列表。stop 按钮调 `happy_stop_remote_session`。手动刷新 + 打开时自动 ensure 一次。

```typescript
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, Square, Smartphone } from "lucide-react";
import { useI18n } from "../i18n";

interface RemoteSession {
  startedBy: string;
  happySessionId: string;
  pid: number;
}

export function HappyRemotePanel() {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<RemoteSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await invoke("happy_daemon_ensure");
      const list = await invoke<RemoteSession[]>("happy_list_remote_sessions");
      setSessions(list);
    } catch (e) {
      setError(String(e));
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const stop = useCallback(async (id: string) => {
    try {
      await invoke("happy_stop_remote_session", { sessionId: id });
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }, [refresh]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border-dim)" }}>
        <Smartphone size={15} />
        <span style={{ flex: 1, fontWeight: 600 }}>{t("toolbar.happyRemote")}</span>
        <button onClick={refresh} disabled={loading} title={t("common.refresh")}
          style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-dim)" }}>
          <RefreshCw size={14} />
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: 8 }}>
        {loading && <div style={{ color: "var(--text-dim)", padding: 12 }}>{t("common.loading")}</div>}
        {!loading && error && <div style={{ color: "var(--danger)", padding: 12 }}>{error}</div>}
        {!loading && !error && sessions?.length === 0 && (
          <div style={{ color: "var(--text-dim)", padding: 12 }}>{t("happyRemote.empty")}</div>
        )}
        {!loading && sessions?.map((s) => (
          <div key={s.happySessionId} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderBottom: "1px solid var(--border-dim)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontFamily: "monospace", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.happySessionId}</div>
              <div style={{ color: "var(--text-dim)", fontSize: 11 }}>{s.startedBy} · pid {s.pid}</div>
            </div>
            <button onClick={() => stop(s.happySessionId)} title={t("happyRemote.stop")}
              style={{ background: "none", border: "1px solid var(--border-dim)", borderRadius: 4, cursor: "pointer", color: "var(--text-dim)", padding: 4 }}>
              <Square size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
```

i18n keys 需加：`happyRemote.empty`（zh:"暂无远程会话。在 happy app/web 或 daemon 中发起的会话会显示在这里。" en:"No remote sessions."）、`happyRemote.stop`（zh:"停止会话"）、`common.refresh`、`common.loading`（若不存在）。

- [ ] **Step 4: ProjectPage 渲染面板**

`src/components/ProjectPage.tsx`，import `HappyRemotePanel`，在现有右面板渲染分发处（`activePanel === "git-history"` 之类旁边）加：

```tsx
{activePanel === "happy-remote" && <HappyRemotePanel />}
```

> grep `activePanel ===` 或 `rightPanel ===` 定位现有分发位置，照同样模式加。

- [ ] **Step 5: 接通 Task 5 的 happy_available 默认值**

回到 `src/components/NewTaskView.tsx`，把 Task 5 Step 4 的 `useState(true)` 改为 `useState(false)`（现在 `happy_available` 命令已存在，探测前默认不可用更安全）。

- [ ] **Step 6: 类型检查 + 测试**

```bash
pnpm build
pnpm test
```

Expected: 通过。

- [ ] **Step 7: Commit**

```bash
git add src/components/HappyRemotePanel.tsx src/hooks/useProjectPanels.ts src/components/RightToolbar.tsx src/components/ProjectPage.tsx src/components/NewTaskView.tsx src/i18n.tsx
git commit -m "feat(happy): HappyRemotePanel 远程会话只读面板 + 工具栏接入"
```

---

## Task 8: 前端测试 + 文档同步

**Files:**
- Create: `src/test/happy-remote-panel.test.tsx`
- Modify: `AGENTS.md`、`CHANGELOG.md`

- [ ] **Step 1: 写 HappyRemotePanel 三态测试**

创建 `src/test/happy-remote-panel.test.tsx`，mock `@tauri-apps/api/core` 的 invoke：

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappyRemotePanel } from "../components/HappyRemotePanel";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

beforeEach(() => invokeMock.mockReset());

describe("HappyRemotePanel", () => {
  it("有数据时渲染会话项", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_daemon_ensure") return Promise.resolve(52167);
      if (cmd === "happy_list_remote_sessions")
        return Promise.resolve([{ startedBy: "daemon", happySessionId: "cmq6", pid: 99 }]);
      return Promise.resolve(null);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("cmq6")).toBeTruthy());
    expect(screen.getByText(/daemon · pid 99/)).toBeTruthy();
  });

  it("空列表显示空态", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_remote_sessions") return Promise.resolve([]);
      return Promise.resolve(52167);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("happyRemote.empty")).toBeTruthy());
  });

  it("stop 按钮调用 happy_stop_remote_session", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_remote_sessions")
        return Promise.resolve([{ startedBy: "daemon", happySessionId: "cmq6", pid: 99 }]);
      return Promise.resolve(true);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("cmq6")).toBeTruthy());
    fireEvent.click(screen.getByTitle("happyRemote.stop"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("happy_stop_remote_session", { sessionId: "cmq6" })
    );
  });
});
```

- [ ] **Step 2: 运行前端测试**

```bash
pnpm test
```

Expected: 新测试 3 passed，无回归。

- [ ] **Step 3: 更新 AGENTS.md**

在「权限模式 → CLI 标志映射」表后 / agent 相关章节，补 happy 段落：

```markdown
### Happy 类型（第三种 agent）

happy 包装 claude（透传所有 claude flag）。本地任务直 spawn `happy` PTY，进程自连 backend → web/app 可见。
- 权限映射：ask→`--permission-mode default`，auto_edit→`acceptEdits`，full_access→`--yolo`。
- 会话发现：解析 `~/.happy/logs/*.log` 的 SessionStart hook 行（不走 hook 注入/`/status`，happy 会拦截两者）。
- resume：`happy resume <happySessionId>`（happy 自己的 id）。
- 远程会话：`happy.rs` 经本机 happy daemon HTTP 提供只读列表（`HappyRemotePanel`）。
```

数据模型章节的 Task 接口补 `happySessionId` / `happyStartingMode` 两字段说明。

- [ ] **Step 4: 更新 CHANGELOG.md**

顶部加一条（中文）：

```markdown
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。
```

- [ ] **Step 5: 全量验证**

```bash
pnpm build && pnpm test
cargo +stable test --manifest-path src-tauri/Cargo.toml
pnpm lint
```

Expected: 全绿。

- [ ] **Step 6: Commit**

```bash
git add src/test/happy-remote-panel.test.tsx AGENTS.md CHANGELOG.md
git commit -m "test(happy): HappyRemotePanel 三态测试 + 文档同步"
```

---

## 端到端手动验证（实施完成后，真实 happy）

计划全部任务完成后，按 AGENTS.md 的 browser guard 要求做一次真机验证：

1. `pnpm tauri dev` 启动。
2. 新建任务选 happy 类型 + full_access → 跑一个简单 prompt（如"列出当前目录文件"）。
   - 验证：终端实时输出正常；任务完成后会话可点开回放（`happySessionId` 已写入）。
   - 验证：在 happy web/app（app.happy.engineering）能看到这个会话。
3. 在手机 happy app 远程发起一个会话 → nezha 打开 HappyRemotePanel → 刷新 → 应看到该远程会话 → 点 stop → 验证会话停止。
4. 关掉 nezha → 确认 happy daemon 仍在运行（`happy daemon status`），nezha 不接管其生死。

---

## 自检记录（writing-plans 自查）

- **Spec 覆盖**：§4 数据模型→Task1；§5.1 启动命令→Task2；§5.2 日志发现→Task3+4；§5.3 resume→Task4 Step6；§6 daemon 代理→Task6；§6.4 前端面板→Task7；§7 错误处理→分散在 Task4(兜底 done)/Task6(超时/未运行 err)/Task7(三态 UI)；§8 测试→Task2/3/6/8；§9 切片顺序→Task0-8 一一对应。
- **未验证假设**：pid↔log 已隔离到 Task0 spike，watcher 用 cwd+mtime 兜底实现不依赖 pid 结论。
- **依赖前置**：旧残留清理在「前置条件」声明并给出验证命令；reqwest 已在依赖（非风险）。







