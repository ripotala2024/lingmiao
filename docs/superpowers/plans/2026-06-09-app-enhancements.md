# Nezha 五项增强 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 nezha 桌面应用实现五项独立增强：APP 图标刷新、新建任务默认 FullAccess、ClaudeCode 技能预加载、happy CLI 集成开关、本地开发管理脚本 dev.sh。

**Architecture:** 后端 Rust（Tauri 命令）扩展三处——复用 `skills.rs` 的 frontmatter 解析新增 `list_claude_skills`、新增 `check_happy_available`、改造 `pty.rs` 命令构造支持 happy program 替换；前端新增 `SkillSelector` 组件与 happy 开关，注入 `/技能名` 到 prompt。`Task` 新增 `useHappy` 字段需同步 `types.ts` 与 `storage.rs`。需求4 强制先做最小实测脚本验证 happy 对 `--session-id`/positional prompt 的透传，再据结论实现。

**Tech Stack:** Tauri 2 + Rust（parking_lot、serde、tokio::spawn_blocking）· React 19 + TypeScript · Radix UI · bash。

**Source spec:** `docs/superpowers/specs/2026-06-09-app-enhancements-design.md`

---

## 任务总览

- **Task 1**：APP 图标转换（`pnpm tauri icon` 一条命令 + dev.sh icon 子命令在 Task 7 实现）
- **Task 2**：新建任务默认 FullAccess（UI + config 两层）
- **Task 3**：dev.sh 开发管理脚本
- **Task 4**：happy 透传最小实测（强制前置，产出结论决定 Task 6 走向）
- **Task 5**：后端 `list_claude_skills` 命令（复用 skills.rs）
- **Task 6**：前端 SkillSelector + happy 开关 + prompt 注入 + 命令构造改造

> 实施顺序：Task 1 → 2 → 3（独立易做先行）→ 4（实测）→ 5 → 6。Task 6 依赖 Task 4 结论与 Task 5 的命令。

---

## Task 1: APP 图标转换

**Files:**
- 无代码文件修改；操作 `src-tauri/icons/`（由命令生成）

- [ ] **Step 1: 确认源图标存在且尺寸足够**

Run: `file src-tauri/icons/icon.png && sips -g pixelWidth -g pixelHeight src-tauri/icons/icon.png 2>/dev/null || identify src-tauri/icons/icon.png`
Expected: 输出 PNG，宽高建议 ≥ 1024×1024。若小于 1024，先让用户替换更大源图再继续。

- [ ] **Step 2: 用 Tauri CLI 从单张 png 生成全部图标**

Run: `pnpm tauri icon src-tauri/icons/icon.png`
Expected: 命令成功，向 `src-tauri/icons/` 写入 `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.icns` 及 Windows Store 系列 png（`Square*Logo.png`、`StoreLogo.png`）。

- [ ] **Step 3: 确认 icns/ico 已刷新**

Run: `ls -la src-tauri/icons/icon.icns src-tauri/icons/icon.ico && git status --short src-tauri/icons/`
Expected: `git status` 显示 `icon.icns`、`icon.ico` 及各尺寸 png 被修改。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/icons/
git commit -m "chore: regenerate app icons from new icon.png"
```

---

## Task 2: 新建任务默认 FullAccess

**Files:**
- Modify: `src/components/NewTaskView.tsx:92`
- Modify: `src-tauri/src/config.rs:13`（toml 模板）、`:41`（`default_permission_mode()`）、`:60`（`Default` impl）

- [ ] **Step 1: 改 UI 层默认值**

`src/components/NewTaskView.tsx:92`，将：
```tsx
  const [permMode, setPermMode] = useState<PermissionMode>(initialDraft?.permMode ?? "ask");
```
改为：
```tsx
  const [permMode, setPermMode] = useState<PermissionMode>(initialDraft?.permMode ?? "full_access");
```

- [ ] **Step 2: 改 config 模板默认值**

`src-tauri/src/config.rs:13`，将：
```rust
default_permission_mode = "ask"
```
改为：
```rust
default_permission_mode = "full_access"
```

- [ ] **Step 3: 改 `default_permission_mode()` 与 Default impl**

`src-tauri/src/config.rs:40-42`，将：
```rust
fn default_permission_mode() -> String {
    "ask".to_string()
}
```
改为：
```rust
fn default_permission_mode() -> String {
    "full_access".to_string()
}
```

`src-tauri/src/config.rs:60`，将 `Default` impl 内的：
```rust
                default_permission_mode: "ask".to_string(),
```
改为：
```rust
                default_permission_mode: "full_access".to_string(),
```

- [ ] **Step 4: 类型检查与编译**

Run: `pnpm build && (cd src-tauri && cargo check)`
Expected: 前端 tsc + vite 通过；cargo check 通过无错误。

- [ ] **Step 5: 提交**

```bash
git add src/components/NewTaskView.tsx src-tauri/src/config.rs
git commit -m "feat(task): default new tasks to full access permission mode"
```

---

## Task 3: dev.sh 开发管理脚本

**Files:**
- Create: `dev.sh`（仓库根目录）
- Modify: `.gitignore`（追加 `.dev/`）

- [ ] **Step 1: 创建 dev.sh 脚本**

Create `dev.sh`，内容如下：
```bash
#!/usr/bin/env bash
set -euo pipefail

# Nezha 本地开发管理脚本：管理 `pnpm tauri dev` 的生命周期
# 运行态文件放 .dev/（已 gitignore）

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
DEV_DIR="$ROOT/.dev"
PID_FILE="$DEV_DIR/tauri.pid"
LOG_FILE="$DEV_DIR/tauri.log"
DEV_PORT=1420

mkdir -p "$DEV_DIR"

# 读取存活的 pgid（进程组），不存在返回空
running_pgid() {
  [ -f "$PID_FILE" ] || return 0
  local pgid
  pgid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pgid" ] || return 0
  # 进程组首进程存活即视为运行中
  if kill -0 "$pgid" 2>/dev/null; then
    echo "$pgid"
  fi
}

cmd_start() {
  local pgid
  pgid="$(running_pgid)"
  if [ -n "$pgid" ]; then
    echo "已在运行（pgid=$pgid）。如需重启请用 ./dev.sh restart"
    return 0
  fi
  echo "启动 pnpm tauri dev（后台）..."
  # setsid 让子进程独立成进程组，便于整组停止
  setsid pnpm tauri dev >"$LOG_FILE" 2>&1 &
  local pid=$!
  # 进程组 id 等于 setsid 后的子进程 pid
  echo "$pid" >"$PID_FILE"
  echo "已启动（pgid=$pid），日志：$LOG_FILE"
  echo "查看实时日志：./dev.sh logs"
}

cmd_stop() {
  local pgid
  pgid="$(running_pgid)"
  if [ -z "$pgid" ]; then
    echo "未在运行。"
    rm -f "$PID_FILE"
    return 0
  fi
  echo "停止进程组 pgid=$pgid ..."
  # 负号表示向整个进程组发信号，杀掉 tauri dev 派生的 vite/cargo/app
  kill -TERM "-$pgid" 2>/dev/null || true
  sleep 2
  if kill -0 "$pgid" 2>/dev/null; then
    echo "未能优雅退出，强制结束 ..."
    kill -KILL "-$pgid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  echo "已停止。"
}

cmd_restart() {
  cmd_stop
  sleep 1
  cmd_start
}

cmd_status() {
  local pgid
  pgid="$(running_pgid)"
  if [ -n "$pgid" ]; then
    echo "状态：运行中（pgid=$pgid）"
  else
    echo "状态：未运行"
  fi
  local port_pids
  port_pids="$(lsof -ti:"$DEV_PORT" 2>/dev/null || true)"
  if [ -n "$port_pids" ]; then
    echo "端口 $DEV_PORT 占用进程：$port_pids"
  else
    echo "端口 $DEV_PORT 空闲"
  fi
}

cmd_logs() {
  if [ ! -f "$LOG_FILE" ]; then
    echo "暂无日志文件：$LOG_FILE"
    return 0
  fi
  tail -f "$LOG_FILE"
}

cmd_clean() {
  cmd_stop || true
  echo "清理构建产物与运行态文件 ..."
  rm -rf "$ROOT/dist" "$DEV_DIR"
  local port_pids
  port_pids="$(lsof -ti:"$DEV_PORT" 2>/dev/null || true)"
  if [ -n "$port_pids" ]; then
    echo "释放端口 $DEV_PORT 残留进程：$port_pids"
    echo "$port_pids" | xargs kill -9 2>/dev/null || true
  fi
  echo "清理完成。"
}

cmd_icon() {
  local src="${1:-src-tauri/icons/icon.png}"
  echo "从 $src 生成全套应用图标 ..."
  pnpm tauri icon "$src"
  echo "图标已生成至 src-tauri/icons/"
}

usage() {
  cat <<EOF
Nezha 开发管理脚本

用法：./dev.sh <命令>

命令：
  start     后台启动 pnpm tauri dev
  stop      停止开发进程（整进程组）
  restart   重启开发进程
  status    查看运行状态与端口 $DEV_PORT 占用
  logs      实时跟踪开发日志（tail -f）
  clean     停止进程并清理 dist/、.dev/、释放端口
  icon [路径]  从源 png 生成全套图标（默认 src-tauri/icons/icon.png）
EOF
}

case "${1:-}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  clean)   cmd_clean ;;
  icon)    shift; cmd_icon "${1:-}" ;;
  *)       usage ;;
esac
```

- [ ] **Step 2: 赋予执行权限**

Run: `chmod +x dev.sh`
Expected: 无输出，退出码 0。

- [ ] **Step 3: 把 .dev/ 加入 .gitignore**

在 `.gitignore` 末尾追加一行（若不存在）：
```
.dev/
```

- [ ] **Step 4: 验证 usage 与 status 不报错**

Run: `./dev.sh && ./dev.sh status`
Expected: 先打印用法说明；status 打印「状态：未运行」与端口空闲/占用信息，退出码 0。

- [ ] **Step 5: 验证 start/logs/stop 闭环（手动观察）**

Run: `./dev.sh start && sleep 8 && ./dev.sh status`
Expected: status 显示「运行中（pgid=...）」，端口 1420 被占用。然后：
Run: `./dev.sh stop && ./dev.sh status`
Expected: status 显示「未运行」，端口 1420 空闲。
> 注：start 会触发 cargo 编译，首次较慢；如 8s 内端口未起可加大 sleep 再查。

- [ ] **Step 6: 提交**

```bash
git add dev.sh .gitignore
git commit -m "chore: add dev.sh for local GUI dev lifecycle management"
```

---

## Task 4: happy 透传最小实测（强制前置）

> **目的**：nezha 的会话自动发现依赖两个机制——(1) 预生成 `--session-id`（Claude ≥ 2.1.87，`pty.rs:548-551`），(2) positional prompt 参数（`pty.rs:553-555`）。happy 经内部 runner（`spawn("node", [RUNNER_PATH, JSON.stringify(args)])`）转发参数给 claude，能否原样透传未验证。Task 6 的实现分支取决于本任务结论。本任务**不写产品代码**，只跑实测并把结论记进计划。

**Files:**
- Create: `.dev/happy-passthrough-test.md`（实测记录，临时，不提交）

- [ ] **Step 1: 验证 happy 是否透传 --session-id（claude）**

Run（在一个临时目录执行，避免污染当前项目；用非交互 print 模式快速验证 session 文件落点）：
```bash
TESTDIR=$(mktemp -d)
cd "$TESTDIR"
TESTSID=$(uuidgen | tr 'A-Z' 'a-z')
echo "test session id: $TESTSID"
happy --session-id "$TESTSID" -p "say hi and exit" 2>&1 | tail -20 || echo "exit=$?"
# 检查 claude 会话目录里是否出现以该 sid 命名的 jsonl
ENC=$(echo "$TESTDIR" | sed 's/\//-/g')
ls -la "$HOME/.claude/projects/"*"${ENC}"* 2>/dev/null || ls -la "$HOME/.claude/projects/" 2>/dev/null | tail
find "$HOME/.claude/projects" -name "*${TESTSID}*" 2>/dev/null
```
Expected：记录两点结论——(a) `happy --session-id <uuid>` 是否被接受（不报 unknown option）；(b) 是否生成了以 `$TESTSID` 命名的会话 jsonl 文件。
> 若 happy 不支持 `-p`/`--print` 透传，改用交互模式手动观察：`happy --session-id "$TESTSID"`，启动后立即 `/exit`，再查 find 结果。

- [ ] **Step 2: 验证 happy 是否透传 positional prompt（claude）**

Run：
```bash
cd "$TESTDIR"
happy "请只回复 OK 然后退出" 2>&1 | tail -20 || echo "exit=$?"
```
Expected：记录 happy 是否把 positional 文本作为首轮用户输入送入 claude（观察输出里是否出现对该 prompt 的响应）。

- [ ] **Step 3: 验证 happy codex 子命令形态**

Run：
```bash
happy codex --help 2>&1 | head -20 || echo "exit=$?"
```
Expected：确认 `happy codex` 后可否继续追加 codex 的标志（如 `--full-auto`、`resume <id>`）与 positional prompt。记录结论。

- [ ] **Step 4: 写下实测结论**

Create `.dev/happy-passthrough-test.md`，按模板填写实测结果：
```markdown
# happy 透传实测结论（2026-06-09）

happy 版本：1.1.10-beta.7

## claude
- --session-id 透传：是 / 否（填实测）
- 生成指定 sid 的会话文件：是 / 否
- positional prompt 透传：是 / 否

## codex
- `happy codex` 后追加标志/prompt：支持 / 不支持

## 结论
- [ ] A：完全透传 → Task 6 happy 模式保留 --session-id + positional prompt，仅替换 program
- [ ] B：部分/不透传 → Task 6 happy 模式禁用 --session-id，回退终端输出兜底提取 session id（session.rs 已有兜底），positional prompt 视情况改 stdin 注入
```

- [ ] **Step 5: 把结论同步进本计划 Task 6 的「实测分支」小节**

打开本计划文件，在 Task 6 开头的「⚠️ 依赖 Task 4 结论」块中，勾选 A 或 B 并删除不适用的分支说明。然后清理临时目录：
```bash
rm -rf "$TESTDIR"
```
> `.dev/happy-passthrough-test.md` 已被 gitignore，不提交。本任务无 git commit。

---

## Task 5: 后端 list_claude_skills 命令

> 复用 `skills.rs` 既有的 `parse_skill_entry` / `parse_frontmatter`（解析 SKILL.md frontmatter 的 description）。新增逻辑只负责「扫描三类来源 + 计算斜杠名」。新增 `ClaudeSkillInfo` 结构（区别于既有 Skill Hub 的 `Skill`，避免污染 Skill Hub 语义）。

**Files:**
- Modify: `src-tauri/src/skills.rs`（新增 `ClaudeSkillInfo`、`scan_claude_skills`、`list_claude_skills`）
- Modify: `src-tauri/src/lib.rs:154`（注册命令）

**三类来源与斜杠名映射：**

| 来源 | 路径模式 | 斜杠名 |
|------|---------|--------|
| 用户级 | `~/.claude/skills/<name>/SKILL.md` | `/<name>` |
| 项目级 | `<project_path>/.claude/skills/<name>/SKILL.md` | `/<name>` |
| 插件缓存 | `~/.claude/plugins/cache/<owner>/<plugin>/.../skills/<name>/SKILL.md` | `/<plugin>:<name>` |

- [ ] **Step 1: 在 skills.rs 新增 ClaudeSkillInfo 结构**

在 `src-tauri/src/skills.rs` 顶部 use 区之后、合适位置（如 `parse_skill_entry` 之前）新增：
```rust
#[derive(serde::Serialize, Clone, Debug)]
pub struct ClaudeSkillInfo {
    /// SKILL 目录名
    pub name: String,
    /// 注入 prompt 用的斜杠调用名，如 "/foo" 或 "/plugin:foo"
    #[serde(rename = "slashName")]
    pub slash_name: String,
    /// frontmatter 的 description（可空）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// 来源："user" | "project" | "plugin"
    pub source: String,
}
```

- [ ] **Step 2: 新增 scan_claude_skills 扫描函数**

在 `scan_skills_in`（约 `:407`）之后新增。注意：仅扫一层 `skills/<name>` 目录（不递归到任意深度），用 `symlink_metadata` 拒绝 symlink（与既有 `collect_skills` 同样的防循环策略）。读 description 复用 `parse_skill_entry`（其内部解析 frontmatter）。
```rust
/// 扫描 <base>/skills 下一层目录，每个含 SKILL.md 的目录产出一个 skill。
/// slash_prefix 为命名空间前缀（插件为 "<plugin>:"，用户/项目为空）。
fn scan_skill_dir(skills_root: &Path, source: &str, slash_prefix: &str, out: &mut Vec<ClaudeSkillInfo>) {
    let Ok(entries) = fs::read_dir(skills_root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let name = match path.file_name().and_then(|s| s.to_str()) {
            Some(n) if !n.starts_with('.') => n.to_string(),
            _ => continue,
        };
        if !path.join("SKILL.md").is_file() {
            continue;
        }
        let parsed = parse_skill_entry(&path, &name);
        out.push(ClaudeSkillInfo {
            slash_name: format!("/{}{}", slash_prefix, name),
            name,
            description: parsed.description,
            source: source.to_string(),
        });
    }
}

/// 扫描三类来源：用户级、项目级、插件缓存。
fn scan_claude_skills(project_path: &Path) -> Vec<ClaudeSkillInfo> {
    let mut out: Vec<ClaudeSkillInfo> = Vec::new();
    let home = match crate::platform::home_dir() {
        Some(h) => h,
        None => return out,
    };

    // 用户级：~/.claude/skills/<name>
    scan_skill_dir(&home.join(".claude").join("skills"), "user", "", &mut out);

    // 项目级：<project>/.claude/skills/<name>
    scan_skill_dir(&project_path.join(".claude").join("skills"), "project", "", &mut out);

    // 插件缓存：~/.claude/plugins/cache/<owner>/<plugin>/.../skills/<name>
    // 遍历 cache/<owner>/<plugin>，在其下任意层级查找名为 "skills" 的目录。
    let cache_root = home.join(".claude").join("plugins").join("cache");
    if let Ok(owners) = fs::read_dir(&cache_root) {
        for owner in owners.flatten() {
            if !owner.path().is_dir() {
                continue;
            }
            if let Ok(plugins) = fs::read_dir(owner.path()) {
                for plugin in plugins.flatten() {
                    let plugin_path = plugin.path();
                    if !plugin_path.is_dir() {
                        continue;
                    }
                    let plugin_name = match plugin_path.file_name().and_then(|s| s.to_str()) {
                        Some(n) => n.to_string(),
                        None => continue,
                    };
                    // 在 plugin 目录下（含带版本号的子目录）查找 skills 目录
                    for skills_dir in find_skills_dirs(&plugin_path, 0) {
                        scan_skill_dir(
                            &skills_dir,
                            "plugin",
                            &format!("{}:", plugin_name),
                            &mut out,
                        );
                    }
                }
            }
        }
    }

    out.sort_by(|a, b| a.slash_name.to_lowercase().cmp(&b.slash_name.to_lowercase()));
    out.dedup_by(|a, b| a.slash_name == b.slash_name);
    out
}

/// 在 dir 下有限深度查找名为 "skills" 的子目录（覆盖 cache/<owner>/<plugin>/<ver>/skills）。
fn find_skills_dirs(dir: &Path, depth: usize) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if depth > 2 {
        return found;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        match path.file_name().and_then(|s| s.to_str()) {
            Some("skills") => found.push(path),
            Some(_) => found.extend(find_skills_dirs(&path, depth + 1)),
            None => {}
        }
    }
    found
}
```
> 确认文件顶部已 `use std::path::{Path, PathBuf};`——若仅有 `Path`，需补 `PathBuf`。检查 skills.rs 顶部 use 区。

- [ ] **Step 3: 新增 Tauri 命令（spawn_blocking 包裹）**

在 `list_skills` 命令（约 `:584`）附近新增。涉及目录遍历 + 文件读取，按 AGENTS.md 必须 `spawn_blocking`：
```rust
#[tauri::command]
pub async fn list_claude_skills(project_path: String) -> Result<Vec<ClaudeSkillInfo>, String> {
    tokio::task::spawn_blocking(move || scan_claude_skills(Path::new(&project_path)))
        .await
        .map_err(|e| e.to_string())
}
```

- [ ] **Step 4: 注册命令**

`src-tauri/src/lib.rs:154`，在 `skills::delete_skill,` 之后新增一行：
```rust
            skills::list_claude_skills,
```

- [ ] **Step 5: 编译验证**

Run: `cd src-tauri && cargo check`
Expected: 通过无错误。若报 `PathBuf` 未导入或 `parse_skill_entry` 私有可见性问题，按编译提示修正（同模块内调用无可见性问题）。

- [ ] **Step 6: 运行时验证扫描结果（手动）**

Run: `cd src-tauri && cargo test 2>/dev/null; echo "（无单测则跳过）"`
然后启动应用前先用一个临时小测试函数或在 Task 6 集成后验证。此处仅确保编译通过；实际扫描结果在 Task 6 前端联调时观察（应至少含用户级 `~/.claude/skills` 下的 `happy-relocate-session` 等）。

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/skills.rs src-tauri/src/lib.rs
git commit -m "feat(skills): add list_claude_skills command scanning user/project/plugin sources"
```

---

## Task 6: 前端 SkillSelector + happy 开关 + prompt 注入 + 命令构造

> **⚠️ 依赖 Task 4 结论（实测分支，执行前据 Task 4 勾选）**
>
> - **分支 A（happy 完全透传 --session-id + positional prompt）**：happy 模式仅替换 program（claude→`happy`，codex→`happy` + 首参 `codex`），其余 args 不变。本计划默认按 A 写代码。
> - **分支 B（happy 不透传其一）**：在 happy 开启时，`run_task` 不传 `--session-id`（即 `use_explicit_session` 额外 `&& !use_happy`），回退到终端输出兜底提取 session id（session.rs 既有兜底路径）。若 positional prompt 也不透传，则改为不传 positional、启动后通过 `send_input` 写入 prompt——但这属于较大改动，B 情况下先只做「program 替换 + 禁用 session-id」，positional 问题在实测中若确认不透传再单独追加子任务。
>
> 执行 Task 6 前，必须确认采用 A 还是 B，并据此调整下方标注「【B 分支】」的步骤。

**Files:**
- Modify: `src/types.ts`（Task 接口 + 新增 ClaudeSkillInfo 类型）
- Modify: `src-tauri/src/storage.rs`（Task 结构体 + use_happy 字段）
- Create: `src/components/new-task/SkillSelector.tsx`
- Modify: `src/components/NewTaskView.tsx`（state、draft、注入、渲染、onSubmit）
- Modify: `src/App.tsx`（handleSubmitTask 透传 useHappy + skills、invokeRunTask 传参）
- Modify: `src-tauri/src/pty.rs`（run_task / resume_task 新增 use_happy 参数 + program 解析）
- Modify: `src-tauri/src/app_settings.rs`（新增 check_happy_available）
- Modify: `src-tauri/src/lib.rs`（注册 check_happy_available）

### 6a. 后端：happy 探测命令

- [ ] **Step 1: 在 app_settings.rs 新增 check_happy_available**

在 `src-tauri/src/app_settings.rs` 末尾（其他 `#[tauri::command]` 附近）新增。复用 `crate::platform::detect_path`（内部用 `which` + 登录 shell PATH）：
```rust
#[tauri::command]
pub async fn check_happy_available() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| !crate::platform::detect_path("happy").is_empty())
        .await
        .map_err(|e| e.to_string())
}
```

- [ ] **Step 2: 注册命令**

`src-tauri/src/lib.rs`，在 `app_settings::get_system_fonts,`（`:141`）之后新增：
```rust
            app_settings::check_happy_available,
```

- [ ] **Step 3: 编译验证**

Run: `cd src-tauri && cargo check`
Expected: 通过。

### 6b. 数据模型同步（AGENTS.md 铁律）

- [ ] **Step 4: types.ts 新增 useHappy 字段与 ClaudeSkillInfo 类型**

`src/types.ts`，在 `Task` 接口的 `deletions?: number;` 之后（`:82` 附近、闭合 `}` 之前）新增：
```ts
  /** 启动时是否经 happy CLI 调用 agent（happy claude / happy codex）。缺省=不使用。 */
  useHappy?: boolean;
```
并在文件「Skill Hub」区附近（或文件末尾）新增前端用的类型：
```ts
export interface ClaudeSkillInfo {
  name: string;
  slashName: string;
  description?: string;
  source: "user" | "project" | "plugin";
}
```

- [ ] **Step 5: storage.rs Task 结构体同步 use_happy**

`src-tauri/src/storage.rs`，在 `Task` 结构体的 `deletions` 字段（`:64-65`）之后、闭合 `}` 之前新增：
```rust
    #[serde(rename = "useHappy", default, skip_serializing_if = "Option::is_none")]
    pub use_happy: Option<bool>,
```

- [ ] **Step 6: 编译验证两端**

Run: `pnpm build && (cd src-tauri && cargo check)`
Expected: 均通过。types.ts 改动不应破坏现有引用（新增可选字段）。

### 6c. 前端：SkillSelector 组件

> 参照既有 `LaunchModeSelector.tsx` 的 Radix Popover 交互模式。仅在 `agent === "claude"` 时由父组件渲染。多选，选中项以 `slashName` 标识。样式用局部 CSS-in-JS 常量引用 `var(--*)` 主题变量（符合项目模块化 CSS-in-JS 约定）。

- [ ] **Step 7: 创建 SkillSelector.tsx**

Create `src/components/new-task/SkillSelector.tsx`：
```tsx
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as Popover from "@radix-ui/react-popover";
import { Sparkles, Check, ChevronDown, Search } from "lucide-react";
import type { ClaudeSkillInfo } from "../../types";

const sx = {
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid var(--border)",
    background: "var(--bg-elevated)",
    color: "var(--text)",
    fontSize: 12,
    cursor: "pointer",
  } as React.CSSProperties,
  content: {
    width: 320,
    maxHeight: 360,
    overflowY: "auto",
    padding: 6,
    borderRadius: 8,
    border: "1px solid var(--border)",
    background: "var(--bg-elevated)",
    boxShadow: "var(--shadow-popover)",
    zIndex: 50,
  } as React.CSSProperties,
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "4px 6px",
    marginBottom: 4,
    borderBottom: "1px solid var(--border)",
  } as React.CSSProperties,
  search: {
    flex: 1,
    border: "none",
    outline: "none",
    background: "transparent",
    color: "var(--text)",
    fontSize: 12,
  } as React.CSSProperties,
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    padding: "6px 8px",
    borderRadius: 6,
    cursor: "pointer",
  } as React.CSSProperties,
  itemName: { fontSize: 12, color: "var(--text)", fontWeight: 500 } as React.CSSProperties,
  itemDesc: {
    fontSize: 11,
    color: "var(--text-muted)",
    marginTop: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical" as const,
  } as React.CSSProperties,
  badge: {
    fontSize: 10,
    color: "var(--text-muted)",
    border: "1px solid var(--border)",
    borderRadius: 4,
    padding: "0 4px",
    marginLeft: 6,
  } as React.CSSProperties,
  empty: { padding: 12, fontSize: 12, color: "var(--text-muted)", textAlign: "center" } as React.CSSProperties,
};
```

续写 `SkillSelector.tsx`（接在样式常量之后）：
```tsx
export function SkillSelector({
  projectPath,
  selected,
  onChange,
}: {
  projectPath: string;
  selected: string[]; // slashName 列表
  onChange: (next: string[]) => void;
}) {
  const [skills, setSkills] = useState<ClaudeSkillInfo[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!projectPath || loadedFor.current === projectPath) return;
    loadedFor.current = projectPath;
    invoke<ClaudeSkillInfo[]>("list_claude_skills", { projectPath })
      .then(setSkills)
      .catch(() => setSkills([]));
  }, [projectPath]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.slashName.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q),
    );
  }, [skills, query]);

  function toggle(slashName: string) {
    onChange(
      selected.includes(slashName)
        ? selected.filter((x) => x !== slashName)
        : [...selected, slashName],
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" style={sx.trigger} title="预加载技能">
          <Sparkles size={13} />
          <span>技能{selected.length > 0 ? ` (${selected.length})` : ""}</span>
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content style={sx.content} sideOffset={6} align="start">
          <div style={sx.searchRow}>
            <Search size={13} color="var(--text-muted)" />
            <input
              style={sx.search}
              placeholder="搜索技能..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          {filtered.length === 0 ? (
            <div style={sx.empty}>
              {skills.length === 0 ? "未发现可用技能" : "无匹配技能"}
            </div>
          ) : (
            filtered.map((s) => {
              const checked = selected.includes(s.slashName);
              return (
                <div
                  key={s.slashName}
                  style={{
                    ...sx.item,
                    background: checked ? "var(--accent-subtle)" : "transparent",
                  }}
                  onClick={() => toggle(s.slashName)}
                >
                  <span style={{ width: 14, flexShrink: 0, marginTop: 1 }}>
                    {checked && <Check size={13} color="var(--accent)" />}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={sx.itemName}>
                      {s.slashName}
                      <span style={sx.badge}>{s.source}</span>
                    </span>
                    {s.description && <div style={sx.itemDesc}>{s.description}</div>}
                  </span>
                </div>
              );
            })
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
```

- [ ] **Step 8: 类型检查**

Run: `pnpm build`
Expected: tsc 通过（组件尚未被引用也应能编译；若 tsc 报未使用，先接受，下一步即接入）。

### 6d. 前端：NewTaskView 接入（state / draft / 注入 / 渲染）

- [ ] **Step 9: NewTaskDraft 与 onSubmit 类型扩展**

`src/components/NewTaskView.tsx`，在 `NewTaskDraft` 接口（`:38-47`）的 `baseBranch?: string;` 后新增两字段：
```ts
  preloadSkills?: string[];
  useHappy?: boolean;
```
在 `onSubmit` 回调类型（`:76-85`）的 `baseBranch: string;` 后新增：
```ts
    preloadSkills: string[];
    useHappy: boolean;
```

- [ ] **Step 10: 新增 state 与 happy 可用性探测**

`src/components/NewTaskView.tsx`，在 `baseBranch` state（`:95`）之后新增：
```tsx
  const [preloadSkills, setPreloadSkills] = useState<string[]>(initialDraft?.preloadSkills ?? []);
  const [useHappy, setUseHappy] = useState<boolean>(initialDraft?.useHappy ?? true);
  const [happyAvailable, setHappyAvailable] = useState(false);
```
在加载 send shortcut 的 `useEffect`（`:172` 附近）之后新增一个探测 happy 的 effect：
```tsx
  useEffect(() => {
    invoke<boolean>("check_happy_available")
      .then(setHappyAvailable)
      .catch(() => setHappyAvailable(false));
  }, []);
```
> `invoke` 已在文件顶部导入（确认 `import { invoke } from "@tauri-apps/api/core";` 存在）。

- [ ] **Step 11: 导入 SkillSelector**

`src/components/NewTaskView.tsx` 顶部 import 区（`LaunchModeSelector` 导入行 `:20` 附近）新增：
```tsx
import { SkillSelector } from "./new-task/SkillSelector";
```

- [ ] **Step 12: 把新字段纳入 draft 缓存**

`src/components/NewTaskView.tsx`，更新 `draftDataRef`（`:141`）的初值与同步 effect（`:143`）的依赖与赋值，把 `preloadSkills, useHappy` 加入。即：
```tsx
  const draftDataRef = useRef({ agent, permMode, planMode, pastedImages, pastedTexts, launchMode, baseBranch, preloadSkills, useHappy });
  useEffect(() => {
    draftDataRef.current = { agent, permMode, planMode, pastedImages, pastedTexts, launchMode, baseBranch, preloadSkills, useHappy };
  }, [agent, permMode, planMode, pastedImages, pastedTexts, launchMode, baseBranch, preloadSkills, useHappy]);
```
并在 unmount 缓存 effect（`:158-167` 的 `onCacheDraft({...})`）中追加：
```tsx
        preloadSkills: data.preloadSkills,
        useHappy: data.useHappy,
```

- [ ] **Step 13: 提交时注入 /技能名 到 prompt 开头**

`src/components/NewTaskView.tsx` 的 `handleSubmit`（`:338`），在构造 `finalPrompt` 处改造。原：
```tsx
    const finalPrompt = planMode && text ? `${text}\n\nPlease use plan mode.` : text;
```
改为（技能前缀仅对 claude 生效，注入在最前）：
```tsx
    const skillPrefix =
      agent === "claude" && preloadSkills.length > 0 ? `${preloadSkills.join(" ")}\n\n` : "";
    const planSuffix = planMode && text ? `\n\nPlease use plan mode.` : "";
    const finalPrompt = `${skillPrefix}${text}${planSuffix}`;
```
并在 `onSubmit({...})`（`:347`）调用中追加两个字段：
```tsx
      preloadSkills,
      useHappy,
```
同时在 `handleInitializeMd` 的 `onSubmit({...})`（`:326`）也追加（初始化 md 不预加载技能，但需补齐类型）：
```tsx
      preloadSkills: [],
      useHappy,
```
提交后重置：在 `handleSubmit` 末尾 `setPastedTexts([])` 之后新增 `setPreloadSkills([]);`

- [ ] **Step 14: 渲染 SkillSelector 与 happy 开关**

`src/components/NewTaskView.tsx`，在 `LaunchModeSelector` 所在的 `s.launchModeBar` 那一栏内（`:556` 附近 `<LaunchModeSelector .../>` 之后）新增。技能选择器仅 claude 显示，happy 开关仅 happy 可用时显示：
```tsx
        {agent === "claude" && (
          <SkillSelector
            projectPath={project.path}
            selected={preloadSkills}
            onChange={setPreloadSkills}
          />
        )}
        {happyAvailable && (
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--text)",
              cursor: "pointer",
            }}
            title="经 happy CLI 启动 agent"
          >
            <input
              type="checkbox"
              checked={useHappy}
              onChange={(e) => setUseHappy(e.target.checked)}
            />
            happy
          </label>
        )}
```

- [ ] **Step 15: 类型检查**

Run: `pnpm build`
Expected: tsc 通过。若报 onSubmit 调用处缺字段，按提示补齐（App.tsx 在 6e 处理）。

### 6e. 前端：App.tsx 透传 useHappy

> `preloadSkills` 已在 NewTaskView 内注入进 prompt 文本，App 侧无需处理。`useHappy` 需存进 Task（供 run 与 resume 复用），并传给 `run_task` / `resume_task`。

- [ ] **Step 16: handleSubmitTask 解构与 baseTask 存 useHappy**

`src/App.tsx`，`handleSubmitTask` 的解构参数（`:466-484`）追加 `preloadSkills` 与 `useHappy`，类型同步：
```tsx
      launchMode,
      baseBranch,
      useHappy,
    }: {
```
在类型块 `baseBranch: string;` 后追加：
```tsx
      preloadSkills: string[];
      useHappy: boolean;
```
> `preloadSkills` 在 App 侧不使用（已注入 prompt），解构时可省略不接，或接收后忽略。为类型一致，建议解构里写 `preloadSkills: _preloadSkills`，避免 unused 警告——或直接不在解构列出该键（对象多余键不报错）。简化：解构中**不列** preloadSkills，仅在类型块中声明。

`baseTask`（`:495-504`）追加字段：
```tsx
      createdAt: Date.now(),
      useHappy,
```

- [ ] **Step 17: invokeRunTask 传 useHappy**

`src/App.tsx`，`invokeRunTask`（`:445-462`）的 `invoke("run_task", {...})` 追加参数：
```tsx
      rows: tm.terminalSizeRef.current.rows,
      useHappy: task.useHappy ?? false,
      onOutput: tm.createOutputChannel(task.id),
```

- [ ] **Step 18: invokeResumeTask 传 useHappy**

`src/App.tsx`，`invokeResumeTask`（`:656`）的 `invoke("resume_task", {...})` 追加：
```tsx
      rows: tm.terminalSizeRef.current.rows,
      useHappy: task.useHappy ?? false,
      onOutput: tm.createOutputChannel(task.id),
```

- [ ] **Step 19: 类型检查**

Run: `pnpm build`
Expected: tsc 通过。

### 6f. 后端：pty.rs 命令构造支持 happy

> 新增 program 解析助手：当 `use_happy` 为真且 happy 可用时，把 program 替换为 `happy`，codex 需把 `codex` 作为首个 arg。**A 分支**保留 `--session-id` 与 positional prompt；**B 分支**额外处理（见 Task 6 顶部）。

- [ ] **Step 20: 新增 happy program 解析助手**

`src-tauri/src/pty.rs`，在 `build_codex_cmd`（`:451`）之后新增。返回最终 program 与需前置的 args：
```rust
/// 当启用 happy 且 happy 可用时，返回 ("happy", 需前置的 args)。
/// 否则返回 (原 agent_bin, 空)。is_codex 决定是否前置 "codex" 子命令。
fn resolve_happy_launch(agent_bin: &str, use_happy: bool, is_codex: bool) -> (String, Vec<String>) {
    if !use_happy {
        return (agent_bin.to_string(), Vec::new());
    }
    let happy = crate::platform::detect_path("happy");
    if happy.is_empty() {
        return (agent_bin.to_string(), Vec::new());
    }
    let prefix = if is_codex { vec!["codex".to_string()] } else { Vec::new() };
    (happy, prefix)
}
```
> 说明：happy 默认即启动 claude，故 claude 分支只替换 program、无需子命令；codex 分支前置 `codex`。

- [ ] **Step 21: run_task 接收 use_happy 并改造命令构造**

`src-tauri/src/pty.rs`，`run_task`（`:456-468`）签名在 `rows: Option<u16>,` 之后、`on_output` 之前新增：
```rust
    use_happy: Option<bool>,
```
将 program 解析（`:521-523`）改为：
```rust
    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let (agent_bin, happy_prefix) = resolve_happy_launch(&launch.program, use_happy.unwrap_or(false), is_codex);
```
然后在 codex 与 claude 两个分支构造 CommandBuilder 之前，把 happy_prefix 前置。具体：`build_codex_cmd(&agent_bin, ...)` / `build_claude_cmd(&agent_bin, ...)` 返回的 `c` 已用新 agent_bin（可能是 happy）。需在其**第一个 arg 之前**插入 happy_prefix。改造 `build_*_cmd` 不便，改为在调用处插入——但 CommandBuilder 的 args 顺序要求 happy 的子命令在最前。
>
> 推荐做法：让 `build_codex_cmd` / `build_claude_cmd` 接收 `prefix_args: &[String]` 并在 `CommandBuilder::new` 后立即 push。修改两个函数签名：

`build_claude_cmd`（`:419`）改为：
```rust
fn build_claude_cmd(agent_bin: &str, prefix_args: &[String], permission_mode: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    for a in prefix_args {
        c.arg(a);
    }
    match permission_mode {
        "ask" => { c.arg("--permission-mode"); c.arg("default"); }
        "auto_edit" => { c.arg("--permission-mode"); c.arg("acceptEdits"); }
        "full_access" => { c.arg("--dangerously-skip-permissions"); }
        _ => {}
    }
    c
}
```
`build_codex_cmd`（`:439`）改为：
```rust
fn build_codex_cmd(agent_bin: &str, prefix_args: &[String], permission_mode: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    for a in prefix_args {
        c.arg(a);
    }
    match permission_mode {
        "auto_edit" => { c.arg("--full-auto"); }
        "full_access" => { c.arg("--dangerously-bypass-approvals-and-sandbox"); }
        _ => {}
    }
    c
}
```

- [ ] **Step 22: 更新 run_task 内 build_*_cmd 调用点**

`src-tauri/src/pty.rs` `run_task` 命令构造（`:537-557`），更新两处调用，传入 `&happy_prefix`：
```rust
    let mut cmd = if is_codex {
        let mut c = build_codex_cmd(&agent_bin, &happy_prefix, &permission_mode);
        if !final_prompt.is_empty() {
            c.arg("--");
            c.arg(&final_prompt);
        }
        c
    } else {
        let mut c = build_claude_cmd(&agent_bin, &happy_prefix, &permission_mode);
        if let Some(ref sid) = pre_session_id {
            c.arg("--session-id");
            c.arg(sid);
        }
        if !final_prompt.is_empty() {
            c.arg(&final_prompt);
        }
        c
    };
```
> 注意 `is_codex` 现在在 Step 21 改造处已提前定义，删除原 `:523` 处重复的 `let is_codex = agent == "codex";` 声明（避免重复定义编译错误）。

- [ ] **Step 22b【B 分支专用，A 分支跳过】: happy 开启时禁用 --session-id**

仅当 Task 4 结论为 B（happy 不透传 --session-id）时执行。将 `run_task` 的 `use_explicit_session`（`:527-528`）改为同时排除 happy：
```rust
    let use_happy_flag = use_happy.unwrap_or(false) && !crate::platform::detect_path("happy").is_empty();
    let use_explicit_session =
        !is_codex && !use_happy_flag && crate::app_settings::claude_version_gte(&saved_claude_version, "2.1.87");
```
> A 分支不需要此步；happy 透传 session-id 时保留预生成逻辑即可。

- [ ] **Step 23: resume_task 接收 use_happy 并改造**

`src-tauri/src/pty.rs` `resume_task`（`:718-730`）签名在 `rows: Option<u16>,` 之后新增：
```rust
    use_happy: Option<bool>,
```
将 program 解析（`:746-759`）改为：
```rust
    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let (agent_bin, happy_prefix) = resolve_happy_launch(&launch.program, use_happy.unwrap_or(false), is_codex);
    let mut cmd = if is_codex {
        let mut c = build_codex_cmd(&agent_bin, &happy_prefix, &permission_mode);
        c.arg("resume");
        c.arg(&session_id);
        c
    } else {
        let mut c = build_claude_cmd(&agent_bin, &happy_prefix, &permission_mode);
        c.arg("--resume");
        c.arg(&session_id);
        c
    };
```
> 注意删除原 `:777` 处重复的 `let is_codex = agent == "codex";`（已在此提前定义）。

- [ ] **Step 24: 后端编译验证**

Run: `cd src-tauri && cargo check`
Expected: 通过无错误。重点确认无 `is_codex` 重复定义、无 `build_*_cmd` 旧签名残留调用。

- [ ] **Step 25: 前后端联调类型检查**

Run: `pnpm build && (cd src-tauri && cargo check) && pnpm lint`
Expected: 三者均通过。

- [ ] **Step 26: 运行时验证（手动，agent-browser 或本地 GUI）**

Run: `./dev.sh restart && sleep 12 && ./dev.sh status`
然后在 GUI 中验证：
1. 新建任务界面：agent=claude 时显示「技能」选择器与「happy」开关（happy 已装时）；agent=codex 时技能选择器隐藏
2. 勾选一个技能 → 发送任务 → 在 RunningView 终端可见 prompt 开头含 `/技能名`
3. happy 开关开/关分别发送任务，观察会话能否被正常发现（与 Task 4 结论一致）
> 若无法用浏览器/GUI 验证，明确说明「未能运行时验证」，不得假称成功。

- [ ] **Step 27: 提交**

```bash
git add src/types.ts src-tauri/src/storage.rs src-tauri/src/app_settings.rs \
  src-tauri/src/pty.rs src-tauri/src/lib.rs \
  src/components/new-task/SkillSelector.tsx src/components/NewTaskView.tsx src/App.tsx
git commit -m "feat(task): add skill preload selector and happy CLI launch toggle"
```

---

## 收尾：文档与整体验证

- [ ] **Step 1: 更新 CHANGELOG / AGENTS.md（如行为变更需记录）**

按项目惯例在 `CHANGELOG.md`（若存在）记录四项用户可见变更：默认权限改为 Full Access、技能预加载、happy 启动开关、dev.sh。若 `AGENTS.md` 的数据模型表需反映 `useHappy` 字段，同步补一行。
Run: `ls CHANGELOG.md 2>/dev/null && echo exists || echo "无 CHANGELOG，跳过"`

- [ ] **Step 2: 全量验证**

Run: `pnpm build && pnpm lint && pnpm test && (cd src-tauri && cargo check)`
Expected: 全部通过。

- [ ] **Step 3: 提交文档（如有改动）**

```bash
git add CHANGELOG.md AGENTS.md 2>/dev/null || true
git commit -m "docs: record app enhancements (full-access default, skill preload, happy, dev.sh)" || echo "无文档改动"
```

---

## 验证清单（对照 spec）

- 需求1 图标：`pnpm tauri icon` 刷新 icns/ico，`git status` 见改动（Task 1）
- 需求2 默认权限：UI 初值 + config 默认均 full_access（Task 2）
- 需求3 技能预加载：`list_claude_skills` 扫三类来源，SkillSelector 多选注入 `/技能名`（Task 5/6）
- 需求4 happy：先实测透传（Task 4），开关默认开、仅 happy 可用时显示，run/resume 均覆盖（Task 6）
- 需求5 dev.sh：start/stop/restart/status/logs/clean/icon 七子命令（Task 3）

## 风险与回退

- 需求2 将默认改为最高危模式（已确认接受）。回退：还原两处默认值为 `ask`。
- 需求4 happy 透传若为 B 分支，session 自动发现降级到终端兜底——这是已有路径，非新风险。
- 需求3 插件命名空间映射不可靠时回退 `/<name>`（scan 已 dedup，重名会被合并，tooltip 的 source 标注可辅助区分）。
