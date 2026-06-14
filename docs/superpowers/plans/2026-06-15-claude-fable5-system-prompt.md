# Claude Fable5 系统提示词注入 + happy 启动路径移除 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Nezha 直接启动 Claude 任务时可选注入 Fable5 系统提示词（全局开关 + append/replace 可切换 + 内置自动释放到 ~/.lingmiao），并移除 Claude/Codex 启动路径中的 happy 包装逻辑。

**Architecture:** 新增 Rust 模块 `lingmiao.rs` 负责内置提示词的版本化释放（`include_str!` 编译期内置 + sha/version 校验保护用户手改）。`AppSettings` 增 `claude_fable5_enabled` / `claude_fable5_mode` 两字段，前后端均用 snake_case 键名（与现有 `claude_long_context_1m` 一致）。注入点在 `pty.rs` 的 `build_claude_cmd` 调用处（run_task + resume_task 的 Claude else 分支）。happy 启动逻辑（`resolve_happy_launch`、`happy_prefix`、`use_happy` 参数）整体删除。

**Tech Stack:** Rust（Tauri 2、parking_lot、serde、sha2）· React 19 + TypeScript · 编译须 `cargo +stable`（默认 nightly 会因 pathfinder_simd 报错）。

**关键约束（已核实）：**
- `~/.lingmiao` 目录由 `crate::storage::lingmiao_dir()` 返回（storage.rs:72），直接复用。
- `AppSettings` 在 `app_settings.rs` 的 `normalize_settings`（:309）与 `load_settings_unlocked` 默认分支（:326）显式列举全部字段——新增字段必须同步这两处，否则编译失败/字段丢失。
- 前端 `AppSettings` 接口在 `src/components/app-settings/types.ts:38`，键名为 snake_case（无 serde rename）。
- `claude --help`（v2.1.177）确认支持 `--system-prompt-file`（替换）与 `--append-system-prompt-file`（追加）。
- 内置源文件已就位：`src-tauri/assets/CLAUDE-FABLE-5.md`（120040 字节）。
- `sha2` crate 需确认是否已在 `src-tauri/Cargo.toml`；Task 1 含检查步骤。

---

## 文件结构

| 文件 | 操作 | 职责 |
|------|------|------|
| `src-tauri/src/lingmiao.rs` | 创建 | 内置 Fable5 提示词的版本化释放（ensure_fable5_prompt + sidecar 校验） |
| `src-tauri/src/lib.rs` | 修改 | 注册 `mod lingmiao;` |
| `src-tauri/src/app_settings.rs` | 修改 | AppSettings 增 2 字段 + Default + normalize + 默认分支 + default_fable5_mode() |
| `src-tauri/src/pty.rs` | 修改 | 删 happy 逻辑；run_task/resume_task Claude 分支注入 Fable5 标志 |
| `src-tauri/assets/CLAUDE-FABLE-5.md` | 已就位 | include_str! 内置源 |
| `src/components/app-settings/types.ts` | 修改 | AppSettings 接口增 2 字段 |
| `src/components/app-settings/AgentConfigPanel.tsx` | 修改 | Fable5 开关 + 模式选择 UI |
| `src/types.ts` | 修改 | 删 Task.useHappy |
| `src/App.tsx` | 修改 | 删 run_task/resume_task 的 useHappy 入参 |
| `src/components/NewTaskView.tsx` | 修改 | 删 useHappy state/UI/draft/check_happy_available |
| `src/components/ProjectPage.tsx` | 修改 | 删 useHappy 透传 |
| `src-tauri/src/storage.rs` | 修改 | 删 Task.use_happy 字段 |

---

## Task 1: 新增 lingmiao.rs 模块（内置提示词版本化释放）

**Files:**
- Create: `src-tauri/src/lingmiao.rs`
- Modify: `src-tauri/src/lib.rs:8`（追加 `mod lingmiao;`）

依赖已就位：`sha2 = "0.10"`、`serde_json` 均在 `Cargo.toml`，无需新增。

- [ ] **Step 1: 创建 lingmiao.rs 骨架 + 内置常量 + sidecar 结构**

创建 `src-tauri/src/lingmiao.rs`：

```rust
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::storage::{atomic_write, lingmiao_dir};

/// 编译期内置的 Fable5 系统提示词（源文件位于 src-tauri/assets/）。
const FABLE5_BUILTIN: &str = include_str!("../assets/CLAUDE-FABLE-5.md");
/// 内置提示词版本号。调整 assets/CLAUDE-FABLE-5.md 内容时必须 +1，
/// 否则已释放且用户未改过的文件不会被升级。
const FABLE5_VERSION: u32 = 1;

const PROMPT_FILE_NAME: &str = "CLAUDE-FABLE-5.md";
const META_FILE_NAME: &str = ".CLAUDE-FABLE-5.meta.json";

#[derive(Serialize, Deserialize)]
struct Fable5Meta {
    version: u32,
    sha256: String,
}

fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    format!("{:x}", hasher.finalize())
}
```

- [ ] **Step 2: 实现 ensure_fable5_prompt（方案 A 释放/升级逻辑）**

在 `lingmiao.rs` 追加（`ensure_fable5_prompt` 接收根目录参数以便单测注入临时目录；对外再包一层用真实 `lingmiao_dir()`）：

```rust
/// 确保 ~/.lingmiao/CLAUDE-FABLE-5.md 存在并按版本策略更新，返回其绝对路径。
/// 策略（方案 A）：
/// 1. 文件不存在 → 释放内置内容 + 写 sidecar。
/// 2. 文件存在 + sidecar.sha256 == 当前文件 sha（用户未改）+ sidecar.version < 内置版本 → 升级覆盖。
/// 3. 文件存在 + 当前文件 sha != sidecar.sha256（用户改过）→ 不动。
/// 4. sidecar 缺失/损坏 → 视为用户文件，仅当主文件缺失才释放。
pub fn ensure_fable5_prompt() -> Result<PathBuf, String> {
    let dir = lingmiao_dir()?;
    ensure_in_dir(&dir)
}

fn ensure_in_dir(dir: &std::path::Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let prompt_path = dir.join(PROMPT_FILE_NAME);
    let meta_path = dir.join(META_FILE_NAME);
    let builtin_sha = sha256_hex(FABLE5_BUILTIN);

    if !prompt_path.exists() {
        release(&prompt_path, &meta_path, &builtin_sha)?;
        return Ok(prompt_path);
    }

    let current = std::fs::read_to_string(&prompt_path).map_err(|e| e.to_string())?;
    let current_sha = sha256_hex(&current);
    let meta: Option<Fable5Meta> = std::fs::read_to_string(&meta_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok());

    if let Some(meta) = meta {
        // 用户未改过(sha 一致) 且 内置版本更新 → 升级
        if meta.sha256 == current_sha && meta.version < FABLE5_VERSION {
            release(&prompt_path, &meta_path, &builtin_sha)?;
        }
    }
    // 其余情况(用户改过 / sidecar 缺失 / 同版本) → 保持不动
    Ok(prompt_path)
}

fn release(prompt_path: &std::path::Path, meta_path: &std::path::Path, sha: &str) -> Result<(), String> {
    atomic_write(prompt_path, FABLE5_BUILTIN)?;
    let meta = Fable5Meta { version: FABLE5_VERSION, sha256: sha.to_string() };
    let raw = serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?;
    atomic_write(meta_path, &raw)?;
    Ok(())
}
```

- [ ] **Step 3: 写单测（5 个场景，注入临时目录）**

在 `lingmiao.rs` 末尾追加：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn read(p: &std::path::Path) -> String {
        std::fs::read_to_string(p).unwrap()
    }

    #[test]
    fn releases_when_absent() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), FABLE5_BUILTIN);
        let meta: Fable5Meta =
            serde_json::from_str(&read(&dir.join(META_FILE_NAME))).unwrap();
        assert_eq!(meta.version, FABLE5_VERSION);
        assert_eq!(meta.sha256, sha256_hex(FABLE5_BUILTIN));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn upgrades_when_unmodified_and_older() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // 模拟旧版本：写入旧内容 + sidecar version=0 且 sha 与旧内容一致（未改过）
        let old = "OLD PROMPT";
        atomic_write(&dir.join(PROMPT_FILE_NAME), old).unwrap();
        let meta = Fable5Meta { version: 0, sha256: sha256_hex(old) };
        atomic_write(&dir.join(META_FILE_NAME), &serde_json::to_string(&meta).unwrap()).unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), FABLE5_BUILTIN); // 已升级
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_user_modified() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // sidecar 记录旧 sha，但文件已被用户改成别的内容（sha 不符）
        let user = "USER EDITED";
        atomic_write(&dir.join(PROMPT_FILE_NAME), user).unwrap();
        let meta = Fable5Meta { version: 0, sha256: sha256_hex("SOMETHING ELSE") };
        atomic_write(&dir.join(META_FILE_NAME), &serde_json::to_string(&meta).unwrap()).unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), user); // 不覆盖
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_when_same_version() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        let path = ensure_in_dir(&dir).unwrap(); // 首次释放，version=当前
        let before = read(&path);
        let again = ensure_in_dir(&dir).unwrap(); // 同版本再调
        assert_eq!(read(&again), before);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_when_sidecar_missing() {
        let dir = std::env::temp_dir().join(format!("fable5_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let user = "USER FILE NO SIDECAR";
        atomic_write(&dir.join(PROMPT_FILE_NAME), user).unwrap();
        let path = ensure_in_dir(&dir).unwrap();
        assert_eq!(read(&path), user); // sidecar 缺失视为用户文件，不覆盖
        std::fs::remove_dir_all(&dir).ok();
    }
}
```

- [ ] **Step 4: 注册模块**

修改 `src-tauri/src/lib.rs:8` 区域（mod 声明按字母序插入，紧邻其它 `mod`）：

```rust
mod lingmiao;
```

- [ ] **Step 5: 运行单测，验证通过**

Run: `cd src-tauri && cargo +stable test lingmiao -- --nocapture`
Expected: 5 个测试全 PASS。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/lingmiao.rs src-tauri/src/lib.rs
git commit -m "feat(fable5): 新增 lingmiao 模块，内置提示词版本化释放"
```

---

## Task 2: AppSettings 增 Fable5 字段（Rust）

**Files:**
- Modify: `src-tauri/src/app_settings.rs`（结构体 :41-53、Default :55-65、normalize_settings :309-317、load_settings_unlocked 默认分支 :326-332）

> ⚠️ 四处必须同步：`AppSettings` 结构体、`impl Default`、`normalize_settings`、`load_settings_unlocked` 的首次初始化分支。漏一处则编译失败（后两处显式列举所有字段）。

- [ ] **Step 1: 加 default_fable5_mode 辅助函数**

在 `app_settings.rs` 现有 `default_shift_enter_newline`（:25）附近追加：

```rust
fn default_fable5_mode() -> String {
    "append".to_string()
}
```

- [ ] **Step 2: 结构体增字段**

在 `AppSettings`（:53 `claude_long_context_1m` 之后）追加：

```rust
    #[serde(default)]
    pub claude_fable5_enabled: bool,
    #[serde(default = "default_fable5_mode")]
    pub claude_fable5_mode: String,
```

- [ ] **Step 3: impl Default 增字段**

在 `impl Default for AppSettings`（:62 `claude_long_context_1m: false,` 之后）追加：

```rust
            claude_fable5_enabled: false,
            claude_fable5_mode: default_fable5_mode(),
```

- [ ] **Step 4: normalize_settings 增字段**

在 `normalize_settings`（:315 `claude_long_context_1m: settings.claude_long_context_1m,` 之后）追加：

```rust
        claude_fable5_enabled: settings.claude_fable5_enabled,
        claude_fable5_mode: if settings.claude_fable5_mode == "replace" {
            "replace".to_string()
        } else {
            default_fable5_mode()
        },
```

- [ ] **Step 5: load_settings_unlocked 首次初始化分支增字段**

在 `load_settings_unlocked` 的 `AppSettings { ... }`（:331 `claude_long_context_1m: false,` 之后）追加：

```rust
            claude_fable5_enabled: false,
            claude_fable5_mode: default_fable5_mode(),
```

- [ ] **Step 6: 编译验证**

Run: `cd src-tauri && cargo +stable build`
Expected: 编译通过，无 "missing field" 错误。

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/app_settings.rs
git commit -m "feat(fable5): AppSettings 增 claude_fable5_enabled/mode 字段"
```

---

## Task 3: 移除 happy 启动路径（Rust pty.rs）

**Files:**
- Modify: `src-tauri/src/pty.rs`

唯一传入 `prefix_args` 的来源是 `resolve_happy_launch` 的 `happy_prefix`。移除 happy 后 `prefix_args` 恒为空，故一并从 `build_claude_cmd`/`build_codex_cmd` 删除该参数。

- [ ] **Step 1: 删除 resolve_happy_launch 函数**

删除 `pty.rs:482-498` 整个 `resolve_happy_launch` 函数（含上方 `///` 注释，:482-483）。

- [ ] **Step 2: 简化 build_claude_cmd 签名**

`build_claude_cmd`（:431）改为不接收 `prefix_args`：

```rust
fn build_claude_cmd(agent_bin: &str, permission_mode: &str) -> CommandBuilder {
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
            c.arg("--dangerously-skip-permissions");
        }
        _ => {}
    }
    c
}
```

（删除原 `for a in prefix_args { c.arg(a); }` 循环；保留 macOS 鼠标注入注释与 env。）

- [ ] **Step 3: 简化 build_codex_cmd 签名**

`build_codex_cmd`（:460）同样删除 `prefix_args` 参数与 `for a in prefix_args` 循环：

```rust
fn build_codex_cmd(agent_bin: &str, permission_mode: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    match permission_mode {
        "auto_edit" => {
            c.arg("--sandbox");
            c.arg("workspace-write");
            c.arg("-a");
            c.arg("on-request");
        }
        "full_access" => {
            c.arg("--dangerously-bypass-approvals-and-sandbox");
        }
        _ => {}
    }
    c
}
```

- [ ] **Step 4: run_task 删除 use_happy 参数与 happy 逻辑**

`run_task`（:503）删除参数 `use_happy: Option<bool>,`（:515）。

将 :569-590 段（`get_agent_launch_spec` 到 `pre_session_id`）替换为（去掉 happy）：

```rust
    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let agent_bin = launch.program.clone();

    // 版本统一走全局探测（带缓存），判断是否支持 --session-id。
    let use_explicit_session = !is_codex
        && tokio::task::spawn_blocking(|| crate::app_settings::claude_version_gte("2.1.87"))
            .await
            .unwrap_or(false);

    // 预生成 session id（仅 Claude >= 2.1.87 使用）
    let pre_session_id = if use_explicit_session {
        Some(uuid::Uuid::new_v4().to_string())
    } else {
        None
    };
```

- [ ] **Step 5: run_task 更新 build_*_cmd 调用**

`run_task` 的 codex 分支（:606）改为 `build_codex_cmd(&agent_bin, &permission_mode)`；Claude 分支（:619）改为 `build_claude_cmd(&agent_bin, &permission_mode)`。

- [ ] **Step 6: resume_task 删除 use_happy 参数与 happy 逻辑**

`resume_task`（:809）删除参数 `use_happy: Option<bool>,`（:820）。

将 :838-841 段替换为：

```rust
    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let agent_bin = launch.program.clone();
```

resume_task 的 codex 分支（:854）改为 `build_codex_cmd(&agent_bin, &permission_mode)`；Claude 分支（:864）改为 `build_claude_cmd(&agent_bin, &permission_mode)`。

- [ ] **Step 7: 编译验证（happy 移除后应有未使用 import 警告需清理）**

Run: `cd src-tauri && cargo +stable build 2>&1 | grep -E "error|warning: unused" | head`
Expected: 无 error。若有 `detect_path` 未使用警告，确认 `crate::platform::detect_path` 在 pty.rs 内是否还有其它调用；无则删除相关 `use`。

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src/pty.rs
git commit -m "refactor(pty): 移除 Claude/Codex 启动路径的 happy 包装逻辑"
```

---

## Task 4: Fable5 注入（Rust pty.rs，run_task + resume_task 的 Claude 分支）

**Files:**
- Modify: `src-tauri/src/pty.rs`

`load_settings_internal()`（app_settings.rs:356，pub，同步带锁）用于取完整 AppSettings；放进 `spawn_blocking` 避免阻塞 async runtime。

- [ ] **Step 1: 加注入辅助函数**

在 `pty.rs` 的 `build_claude_cmd` 之后追加：

```rust
/// 若全局开关开启，向 Claude 命令追加 Fable5 系统提示词标志。
/// 失败（释放文件出错）时记 warn 并跳过，不阻断任务启动。
fn apply_fable5(c: &mut CommandBuilder, settings: &crate::app_settings::AppSettings) {
    if !settings.claude_fable5_enabled {
        return;
    }
    match crate::lingmiao::ensure_fable5_prompt() {
        Ok(path) => {
            let flag = if settings.claude_fable5_mode == "replace" {
                "--system-prompt-file"
            } else {
                "--append-system-prompt-file"
            };
            c.arg(flag);
            c.arg(path.to_string_lossy().as_ref());
        }
        Err(e) => {
            eprintln!("[fable5] 释放提示词失败，跳过注入: {e}");
        }
    }
}
```

- [ ] **Step 2: run_task 加载 settings 并注入**

在 `run_task` 计算 `use_hooks` 附近（:598 之前），加载一次 settings：

```rust
    let app_settings = tokio::task::spawn_blocking(crate::app_settings::load_settings_internal)
        .await
        .unwrap_or_default();
```

在 Claude else 分支（:619 `build_claude_cmd` 之后、加 `--session-id` 等之前）插入：

```rust
        apply_fable5(&mut c, &app_settings);
```

- [ ] **Step 3: resume_task 加载 settings 并注入**

在 `resume_task` 计算 `use_hooks`（:846）之前加载：

```rust
    let app_settings = tokio::task::spawn_blocking(crate::app_settings::load_settings_internal)
        .await
        .unwrap_or_default();
```

在 Claude else 分支（:864 `build_claude_cmd` 之后、加 `--resume` 之前）插入：

```rust
        apply_fable5(&mut c, &app_settings);
```

> 兼容性说明：`--append-system-prompt-file` 与 `--resume`/`--session-id` 共存性在 Step 5 手动验证。若 CLI 报错（resume 不接受 system prompt 标志），改为仅在 run_task 注入、resume_task 跳过，并在本计划与设计文档记录结论。

- [ ] **Step 4: 编译验证**

Run: `cd src-tauri && cargo +stable build`
Expected: 编译通过。

- [ ] **Step 5: 手动验证注入标志**

临时在 `apply_fable5` 内加 `eprintln!("[fable5] flag={flag} path={}", path.display());`（验证后移除），或用 `ps`/进程查看启动参数。
- 开关关 → 无 fable5 标志。
- 开关开 + append → `--append-system-prompt-file ~/.lingmiao/CLAUDE-FABLE-5.md`。
- 开关开 + replace → `--system-prompt-file ...`。
- resume 一个已有会话 → 确认 CLI 接受 `--resume` + `--append-system-prompt-file` 共存（不报错）。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/pty.rs
git commit -m "feat(fable5): run_task/resume_task Claude 分支注入系统提示词标志"
```

---

## Task 5: 删除 Task.use_happy 字段（Rust storage.rs）

**Files:**
- Modify: `src-tauri/src/storage.rs:66-67`

`Task` 结构体无 `#[serde(deny_unknown_fields)]`，旧 `tasks.json` 中残留的 `useHappy` 键反序列化时被静默忽略，不损坏数据（符合 AGENTS.md 存储 schema 约束）。

- [ ] **Step 1: 删除字段**

删除 `storage.rs:66-67`：

```rust
    #[serde(rename = "useHappy", default, skip_serializing_if = "Option::is_none")]
    pub use_happy: Option<bool>,
```

- [ ] **Step 2: 编译验证**

Run: `cd src-tauri && cargo +stable build`
Expected: 编译通过（pty.rs 已不再引用 use_happy）。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/storage.rs
git commit -m "refactor(storage): 删除 Task.use_happy 字段"
```

---

## Task 6: 移除 NewTaskView 的 useHappy（前端）

**Files:**
- Modify: `src/components/NewTaskView.tsx`

- [ ] **Step 1: 删除 NewTaskDraft.useHappy**

删除 `:55`：

```tsx
  useHappy?: boolean;
```

- [ ] **Step 2: 删除 onSubmit 类型中的 useHappy**

删除 `:94`（onSubmit 参数类型里的 `useHappy: boolean;`）。

- [ ] **Step 3: 删除 HAPPY_SYNC_ENABLED 常量**

删除 `:36-39` 的注释块与常量：

```tsx
// happy「同步到移动端」暂时默认隐藏：happy 包装层下 lingmiao 无法可靠捕获 claude
// 真实 session id（/status 注入被拦截），导致任务完成后无法点开会话、happy 侧也恢复不了。
// ...
const HAPPY_SYNC_ENABLED = false;
```

（删除整段，含上方所有相关注释行至 `const HAPPY_SYNC_ENABLED = false;`。）

- [ ] **Step 4: 删除 useHappy / happyAvailable state**

删除 `:107-110`：

```tsx
  const [useHappy, setUseHappy] = useState<boolean>(
    HAPPY_SYNC_ENABLED ? (initialDraft?.useHappy ?? true) : false
  );
  const [happyAvailable, setHappyAvailable] = useState(false);
```

- [ ] **Step 5: 删除 check_happy_available useEffect**

删除 `:202-207`：

```tsx
  useEffect(() => {
    if (!HAPPY_SYNC_ENABLED) return;
    invoke<boolean>("check_happy_available")
      .then(setHappyAvailable)
      .catch(() => setHappyAvailable(false));
  }, []);
```

- [ ] **Step 6: 删除 draftDataRef 中的 useHappy**

`:158` 与 `:160` 的 `draftDataRef` 对象、`:161` 依赖数组中移除 `useHappy`。删除 `:184` 的 `useHappy: data.useHappy,`。

- [ ] **Step 7: 删除两处 onSubmit/onCacheDraft 调用的 useHappy 传参**

删除 `:440` 与 `:463` 的 `useHappy,`（分别在 immediate 提交与正常提交的 onSubmit 调用里）。

- [ ] **Step 8: 删除「同步到移动端」UI 块**

删除 `:700-719` 整个 `{HAPPY_SYNC_ENABLED && happyAvailable && (...)}` JSX 块。

- [ ] **Step 9: 类型检查**

Run: `pnpm build 2>&1 | grep -E "error TS" | head` （或 `npx tsc --noEmit`）
Expected: NewTaskView 无 useHappy 相关类型错误（App.tsx/ProjectPage 的错误在 Task 7 修）。

- [ ] **Step 10: Commit**

```bash
git add src/components/NewTaskView.tsx
git commit -m "refactor(NewTaskView): 移除 useHappy 状态与同步到移动端 UI"
```

---

## Task 7: 移除 App.tsx / ProjectPage / types 的 useHappy（前端收尾）

**Files:**
- Modify: `src/App.tsx`、`src/components/ProjectPage.tsx`、`src/types.ts`

- [ ] **Step 1: App.tsx invokeRunTask 删 useHappy**

删除 `src/App.tsx:483`：

```tsx
      useHappy: task.useHappy ?? false,
```

- [ ] **Step 2: App.tsx handleSubmitTask 删 useHappy**

删除 `:503`（解构参数 `useHappy,`）、`:513`（类型 `useHappy: boolean;`）、`:534`（baseTask 字面量 `useHappy,`）。

- [ ] **Step 3: App.tsx invokeResumeTask 删 useHappy**

删除 `:696`：

```tsx
      useHappy: task.useHappy ?? false,
```

- [ ] **Step 4: ProjectPage onSubmitTask 类型删 useHappy**

删除 `src/components/ProjectPage.tsx:111`：

```tsx
    useHappy: boolean;
```

- [ ] **Step 5: types.ts 删 Task.useHappy**

删除 `src/types.ts:83-84`：

```tsx
  /** 启动时是否经 happy CLI 调用 agent（happy claude / happy codex）。缺省=不使用。 */
  useHappy?: boolean;
```

- [ ] **Step 6: 全量类型检查 + lint**

Run: `pnpm build && pnpm lint`
Expected: 无 TS 错误、无 lint 错误。确认全仓库 `grep -rn "useHappy" src/` 仅剩 `src/test/skill-selector-filter.test.tsx`（aib skill 引用，无关，保留）。

- [ ] **Step 7: Commit**

```bash
git add src/App.tsx src/components/ProjectPage.tsx src/types.ts
git commit -m "refactor(frontend): 移除 useHappy 透传链与 Task.useHappy 类型"
```

---

## Task 8: 前端 Fable5 开关 UI（AgentConfigPanel）

**Files:**
- Modify: `src/components/app-settings/types.ts:38-44`（AppSettings 接口）
- Modify: `src/components/app-settings/AgentConfigPanel.tsx`

沿用现有 `claude_long_context_1m` 开关范式（原生 checkbox + load_app_settings/save_app_settings + 失败回滚）。模式选择因为是二选一，也用 checkbox 表达（勾选=replace，不勾=append），保持与现有面板风格一致。

- [ ] **Step 1: types.ts AppSettings 增字段**

在 `src/components/app-settings/types.ts` 的 `AppSettings` 接口（:43 `claude_long_context_1m: boolean;` 之后）追加：

```tsx
  claude_fable5_enabled: boolean;
  claude_fable5_mode: "append" | "replace";
```

- [ ] **Step 2: AgentConfigPanel 增 state**

在 `:68 const [longContext1m, setLongContext1m] = useState(false);` 之后追加：

```tsx
  const [fable5Enabled, setFable5Enabled] = useState(false);
  const [fable5Replace, setFable5Replace] = useState(false);
```

- [ ] **Step 3: 加载初值**

在 `:79-84` 的 1M 加载 useEffect 内（`.then` 回调），扩展为同时读取 fable5：

```tsx
  useEffect(() => {
    if (agentKey !== "claude") return;
    invoke<AppSettings>("load_app_settings")
      .then((settings) => {
        setLongContext1m(settings.claude_long_context_1m);
        setFable5Enabled(settings.claude_fable5_enabled);
        setFable5Replace(settings.claude_fable5_mode === "replace");
      })
      .catch(() => {});
  }, [agentKey]);
```

- [ ] **Step 4: 加 toggle 函数**

在 `toggleLongContext1m`（:189-201）之后追加：

```tsx
  async function toggleFable5Enabled() {
    const next = !fable5Enabled;
    setFable5Enabled(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, claude_fable5_enabled: next },
      });
    } catch (e) {
      setFable5Enabled(!next);
      showToast(`保存失败: ${e}`, "error");
    }
  }

  async function toggleFable5Replace() {
    const next = !fable5Replace;
    setFable5Replace(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, claude_fable5_mode: next ? "replace" : "append" },
      });
    } catch (e) {
      setFable5Replace(!next);
      showToast(`保存失败: ${e}`, "error");
    }
  }
```

- [ ] **Step 5: 渲染开关 UI**

在 1M 开关 `<label>` 块（:312-333 的 `{agentKey === "claude" && !editing && (...)}`）之后追加：

```tsx
        {agentKey === "claude" && !editing && (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginBottom: 12,
              fontSize: 12.5,
              color: "var(--text-secondary)",
              cursor: "pointer",
            }}
            title="开启后启动 Claude 任务时注入 Fable5 底层系统提示词（~/.lingmiao/CLAUDE-FABLE-5.md）"
          >
            <input
              type="checkbox"
              checked={fable5Enabled}
              onChange={toggleFable5Enabled}
              style={{ cursor: "pointer" }}
            />
            启用 Fable5 系统提示词
          </label>
        )}

        {agentKey === "claude" && !editing && fable5Enabled && (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginBottom: 12,
              marginLeft: 24,
              fontSize: 12,
              color: "var(--text-hint)",
              cursor: "pointer",
            }}
            title="勾选=替换默认系统提示（--system-prompt-file，可能削弱编码能力）；不勾=追加（--append-system-prompt-file，推荐）"
          >
            <input
              type="checkbox"
              checked={fable5Replace}
              onChange={toggleFable5Replace}
              style={{ cursor: "pointer" }}
            />
            替换模式（默认追加，替换会移除 Claude Code 自带编码提示）
          </label>
        )}
```

- [ ] **Step 6: 类型检查 + lint**

Run: `pnpm build && pnpm lint`
Expected: 无错误。

- [ ] **Step 7: Commit**

```bash
git add src/components/app-settings/types.ts src/components/app-settings/AgentConfigPanel.tsx
git commit -m "feat(fable5): AgentConfigPanel 增 Fable5 开关与 append/replace 模式"
```

---

## Task 9: 端到端验证

**Files:** 无（验证任务）

- [ ] **Step 1: 后端全量编译 + 测试**

Run: `cd src-tauri && cargo +stable build && cargo +stable test`
Expected: 编译无 error，lingmiao 5 个单测 PASS。

- [ ] **Step 2: 前端全量构建 + 测试 + lint**

Run: `pnpm build && pnpm test && pnpm lint`
Expected: 全绿。

- [ ] **Step 3: 确认 happy 残留已清理**

Run: `grep -rn "useHappy\|resolve_happy_launch\|happy_prefix\|use_happy" src/ src-tauri/src/`
Expected: 仅剩 `src/test/skill-selector-filter.test.tsx`（aib skill 引用）与保留项 `app_settings.rs::check_happy_available`、`lingmiao_init.rs` 的 NPM 预装；pty.rs / storage.rs / App.tsx / NewTaskView / ProjectPage / types.ts 全部无残留。

- [ ] **Step 4: 手动端到端（tauri dev）**

Run: `pnpm tauri dev`
验证清单：
1. 设置 → 智能体配置 → ClaudeCode：看到「启用 Fable5 系统提示词」开关，默认关。
2. 开启后出现「替换模式」子开关，默认不勾（append）。
3. 关闭开关，启动一个 Claude 任务 → `~/.lingmiao/` 下不强制生成文件、命令无 system-prompt 标志。
4. 开启（append）启动任务 → `~/.lingmiao/CLAUDE-FABLE-5.md` 已释放，命令含 `--append-system-prompt-file`，Claude 正常工作且带 Fable5 人设。
5. 勾选替换模式再启动 → 命令变 `--system-prompt-file`。
6. 手改 `~/.lingmiao/CLAUDE-FABLE-5.md` 加一行 → 重启任务，文件不被覆盖（验证方案 A 保护）。
7. resume 一个已有会话且开关开 → CLI 接受 `--resume` + system-prompt 标志，不报错（若报错，按 Task 4 Step 3 兼容性说明调整为 resume 跳过注入并记录）。

- [ ] **Step 5: 更新 CHANGELOG（如项目有）**

检查 `CHANGELOG.md` 是否存在；存在则追加本次变更（Fable5 注入 + 移除 happy 启动路径）。

- [ ] **Step 6: 最终提交**

```bash
git add -A
git commit -m "docs(fable5): 更新 CHANGELOG"   # 若有 CHANGELOG 改动
```

---

## 验收标准

- [ ] 后端 `cargo +stable build && cargo +stable test` 全绿（含 lingmiao 5 单测）。
- [ ] 前端 `pnpm build && pnpm test && pnpm lint` 全绿。
- [ ] Fable5 全局开关 + append/replace 模式可在设置面板切换并持久化。
- [ ] append 模式注入 `--append-system-prompt-file`，replace 注入 `--system-prompt-file`，关闭则不注入。
- [ ] `~/.lingmiao/CLAUDE-FABLE-5.md` 首次按需释放；用户手改后不被升级覆盖。
- [ ] Claude/Codex 启动路径的 happy 逻辑完全移除；旧 tasks.json 的 useHappy 字段不致数据损坏。
- [ ] resume 任务的 system-prompt 注入行为已验证并记录。
