# Worktree 会话路径失效修复计划

## 根因（已用数据坐实）

任务在 worktree 里跑时，Claude Code 按进程 cwd 编码决定 jsonl 落点：文件落在
`~/.claude/projects/<主仓编码>--claude-worktrees-<name>/<uuid>.jsonl`（兄弟目录）。
但 nezha 持久化的 `claudeSessionPath` 指向 `~/.claude/projects/<主仓编码>/<uuid>.jsonl`（主仓目录，**从不存在**）。

- 平时靠 `find_claude_session_in_sibling_dirs`（session.rs:1266）在发现/resume 时兜底命中，掩盖了字段错误。
- 但**读取链路**（`read_session_messages`、`read_session_metrics`）直接 stat 存量 `sessionPath` → NotFound → `session_file_bytes=0` → UI 显示「会话文件 0B / 已被清理」。
- worktree 合并后 `remove_task_worktree` 删除 worktree 目录+分支，问题被固化暴露。

实测：任务 `1784136958405`，存储路径不存在，真实文件在
`...-nezha--claude-worktrees-happy-independent-agent/f876942e-....jsonl`（2.8M，存在）。

## 方案：B（读取自愈）+ A（修复按钮回填）

B 治读取，让存量任务立即不再显示 0B；A 给显式入口顺手清洗脏 `claudeSessionPath`。

---

### Part B — 读取链路自愈

**B1. session.rs 新增 pub 解析函数**

```rust
/// 存量 sessionPath 可能指向主仓编码目录，但 Claude 把 worktree 会话写进了
/// `<主仓编码>--claude-worktrees-<name>` 兄弟目录。原路径存在则直接返回；
/// 否则从文件名取 uuid，按 sibling 目录扫描回退到真实落点。
pub(crate) fn resolve_existing_session_path(session_path: &str) -> Option<PathBuf>
```

- 原路径 `Path::exists()` → 直接返回。
- 否则：取 `file_stem` 作为 session_id，`parent()` 作为 main_dir，`is_uuid_like` 校验后调 `find_claude_session_in_sibling_dirs`。
- 仅处理 claude 路径（`.claude/projects` 下）；codex 路径不改（codex 会话不落 worktree 兄弟目录，走原逻辑）。

**B2. `read_session_messages`（session.rs:706）接入**

读文件前先 `resolve_existing_session_path`：解析到 → 用真实路径读；解析不到 → 保持现有 `SESSION_FILE_MISSING` 语义。

**B3. `read_session_metrics`（analytics.rs:593）接入**

`analytics.rs` 调 `crate::session::resolve_existing_session_path`。`path.exists()` 判定改为「解析后仍不存在才 Err」，用解析后的真实路径算 `session_file_bytes` 与 metrics。

---

### Part A — 修复按钮（RunningView header）

**A1. 后端命令 `repair_session_path`（session.rs）**

```rust
#[tauri::command]
pub async fn repair_session_path(session_path: String) -> Result<Option<String>, String>
```

- 复用 `resolve_existing_session_path`。返回解析到的真实绝对路径（`Some`）或 `None`（无兄弟命中）。
- 在 `lib.rs::invoke_handler!` 注册（session 命令区，line 421 附近）。

**A2. 前端修复按钮（RunningView.tsx header 图标区，Sparkles 按钮后，line 427 附近）**

- 显隐条件：`sessionPath && currentMetricsState?.status !== "loading" && metrics?.session_file_bytes === 0`（即 0B/failed 态才亮）。用 `Wrench`（lucide-react）图标，样式复用 `s.taskRenameBtn`。
- onClick：`invoke<string|null>("repair_session_path", { sessionPath })`；
  - 返回真实路径 → 调 `onRepairSession(realPath)` 回填 + toast 成功 + 重新拉 metrics。
  - 返回 null → toast「未找到会话文件，可能已被清理」。

**A3. 接线（App.tsx）**

- 新增 `onRepairSession: (path: string) => void` prop（RunningView props 定义 line 130 区、解构 line 105 区）。
- 实现复用现成 `updateTaskSession(taskId, task.claudeSessionId!, realPath)`（App.tsx:1346，已持久化 + 幂等比较）。传给 RunningView 用法处。

**A4. i18n（src/i18n.tsx）**

新增 key：`running.repairSession`（tooltip「修复会话路径」）、`running.repairSuccess`、`running.repairNotFound`。中英双份（对照现有 `running.*` 区）。

---

## 测试（Rust 单测，session.rs `#[cfg(test)]` 区）

复用现有 `setup_projects` / `sibling_dir_lookup_*` 测试脚手架（session.rs:2884+）：

1. `resolve_existing_session_path_returns_self_when_exists` — 主仓目录有文件 → 返回原路径。
2. `resolve_existing_session_path_falls_back_to_sibling` — 主仓无、兄弟 worktree 目录有 → 返回兄弟真实路径。
3. `resolve_existing_session_path_none_when_absent_everywhere` — 都没有 → None。
4. `resolve_existing_session_path_ignores_non_uuid_stem` — 文件名非 uuid → None（不误扫）。

后端跑 `cargo +stable test`（见 MEMORY：nezha 须 +stable）。

## 影响面

- session.rs（+1 pub fn、+1 命令、read_session_messages 接入、+4 测试）
- analytics.rs（read_session_metrics 接入）
- lib.rs（注册 1 命令）
- App.tsx（+1 handler prop + 接线）
- RunningView.tsx（+1 按钮 + prop）
- i18n.tsx（+3 key ×2 语言）
- **不触终端性能红线**（PTY/IME/选区/尺寸链路全未涉及）
- 无破坏性数据操作；`updateTaskSession` 幂等，回填只在解析成功时发生

## 验证 checklist

- [ ] `cargo +stable test` 4 个新测试通过
- [ ] `pnpm build`（tsc + vite）通过
- [ ] `pnpm lint` 通过
- [ ] 手动：打开失败任务 → B 自愈应直接显示真实字节数（无需点按钮）
- [ ] 手动：若字段仍脏，点修复按钮 → 路径回填、badge 转绿、会话可回放
