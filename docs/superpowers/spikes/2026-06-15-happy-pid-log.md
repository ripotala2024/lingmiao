# Spike: happy pid ↔ log 文件名对应关系

- **日期**：2026-06-15
- **关联计划**：`docs/superpowers/plans/2026-06-15-happy-agent-type.md` Task 0 / Task 4
- **happy 版本**：1.1.8

## 问题

nezha spawn happy 时拿到的 child pid，是否等于 `~/.happy/logs/<date>-pid-<pid>.log` 文件名里的 pid？决定会话发现 watcher 用「按 pid 直查文件名」还是「按 cwd+mtime 兜底」。

## 实测方法

`/tmp/happy-spike` 目录下 `happy -p "echo hi" --yolo &`，记录 `$!`（spawn pid），比对随后生成的日志文件名 pid 与 hook 行内容。

## 结论

### 1. pid **不一致** ❌

- spawn pid = `41526`；happy 自报并写入的日志文件名 pid = `41555`（差 ~30）。
- happy 是 wrapper，真实 node 进程 pid 比 nezha spawn 的 child pid 大。
- **决策：watcher 不能按 pid 拼文件名，必须用 cwd + mtime 兜底**（计划 Task 4 已采用此方向，正确）。

### 2. hook 行格式确认 ✅

单行 JSON，真实样例（供 Task 3 测试用例）：

```
[11:11:43.103] [hookServer] Received session hook: {"session_id":"fe2de3bd-b40d-4905-9d1d-6e17c64455be","transcript_path":"/Users/sirius/.claude/projects/-private-tmp-happy-spike/fe2de3bd-b40d-4905-9d1d-6e17c64455be.jsonl","cwd":"/private/tmp/happy-spike","hook_event_name":"SessionStart","source":"startup"}
```

字段：`session_id` / `transcript_path` / `cwd` / `hook_event_name` / `source`。`parse_happy_hook_line` 的 JSON 解析适用。

### 3. ⚠️ cwd 是 realpath，必须归一化比较

- 传入 cwd = `/tmp/happy-spike`，但 hook 行 `cwd` = `/private/tmp/happy-spike`（macOS `/tmp` → `/private/tmp` 符号链接）。
- **Task 4 的 `hook.cwd == project_path` 精确字符串比较会失败**。
- **修正：watcher 比较前对两边都做 `std::fs::canonicalize`（realpath 归一化）再比对**。

### 4. transcript_path 可直接用作 claudeSessionPath

hook 行的 `transcript_path` 指向 claude 的 `.jsonl`，可直接喂给 nezha 现有会话查看器回放。`session_id` 是 claude 真实 session uuid（非 happy 自己的 id）。

> 注意：happy resume 用的是 **happy 自己的 session id**（`happy --version` 输出的 `[DEV] Session: cmqe...` 那种 cuid），与 hook 行里的 claude `session_id`（uuid）不同。Task 4 resume 用 happy id，会话回放用 hook 的 transcript_path——两者来源不同，需分别获取。
