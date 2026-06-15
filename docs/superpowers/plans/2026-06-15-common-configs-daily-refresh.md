# common_configs 每日首次自动刷新 + acemcp 凭证热重启 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** nezha 启动时，每个自然日首次打开自动刷新 `~/.lingmiao/common_configs.json`，若 acemcp 凭证变化且 acemcp 正在运行则热重启使新凭证生效。

**Architecture:** 在 `lib.rs` setup 用 `tauri::async_runtime::spawn` 调度一个后台异步编排 `run_daily_refresh`（位于 `common_config.rs`），失败不阻塞启动。判定逻辑拆为纯函数（mtime 是否今天、acemcp 凭证是否变化）便于单测；acemcp 热重启与按端口杀进程能力新增在 `dev_tools.rs`，复用现有 `write_acemcp_settings`/`spawn_background`/`port_in_use`。

**Tech Stack:** Rust + Tauri 2，chrono 0.4（本地自然日判定），tokio（spawn_blocking 包裹阻塞 IO）。

> **构建提醒：** 所有 `cargo` 命令必须加 `+stable`（项目 nightly 默认会因 pathfinder_simd 编译报错）。工作目录均为 `src-tauri/`。

## File Structure

| 文件 | 职责 | 改动 |
|------|------|------|
| `src-tauri/src/common_config.rs` | 凭证/配置拉取 | 新增纯函数 `needs_daily_refresh` + async 编排 `run_daily_refresh` |
| `src-tauri/src/dev_tools.rs` | acemcp 进程管理 | 新增 `acemcp_creds_changed`、`current_acemcp_credentials`、`kill_port`/`kill_port_cmd`、`reload_acemcp_if_running` |
| `src-tauri/src/lib.rs` | app setup | setup 块调度后台刷新任务 |

---

### Task 1: `needs_daily_refresh` 纯函数（mtime 是否今天）

**Files:**
- Modify: `src-tauri/src/common_config.rs`（在 `mod tests` 之前追加函数；在 `mod tests` 内追加测试）

- [ ] **Step 1: 写失败测试**

在 `common_config.rs` 的 `mod tests {` 块内（`use super::*;` 之后）追加：

```rust
    #[test]
    fn test_needs_daily_refresh() {
        use chrono::{Local, TimeZone};
        let now = Local.with_ymd_and_hms(2026, 6, 15, 9, 0, 0).unwrap();
        // 文件不存在 -> 需要刷新
        assert!(needs_daily_refresh(None, now));
        // mtime 同一天 -> 不需要
        let today = Local.with_ymd_and_hms(2026, 6, 15, 1, 0, 0).unwrap();
        assert!(!needs_daily_refresh(Some(today.into()), now));
        // mtime 昨天 -> 需要
        let yesterday = Local.with_ymd_and_hms(2026, 6, 14, 23, 59, 0).unwrap();
        assert!(needs_daily_refresh(Some(yesterday.into()), now));
    }
```

- [ ] **Step 2: 运行测试验证失败**

Run: `cargo +stable test --lib needs_daily_refresh`
Expected: 编译失败，`cannot find function needs_daily_refresh`。

- [ ] **Step 3: 写最小实现**

在 `common_config.rs` 中 `mod tests` 之前、文件函数区追加（chrono 已是依赖，无需改 Cargo.toml）：

```rust
/// 判定是否需要当日刷新：mtime 缺失或不在「今天」（本地自然日）则需要刷新。
fn needs_daily_refresh(
    mtime: Option<std::time::SystemTime>,
    now: chrono::DateTime<chrono::Local>,
) -> bool {
    use chrono::{DateTime, Local};
    match mtime {
        None => true,
        Some(t) => {
            let mtime_local: DateTime<Local> = t.into();
            mtime_local.date_naive() != now.date_naive()
        }
    }
}
```

- [ ] **Step 4: 运行测试验证通过**

Run: `cargo +stable test --lib needs_daily_refresh`
Expected: PASS（1 passed）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/common_config.rs
git commit -m "feat(common_config): 新增 needs_daily_refresh 当日刷新判定纯函数"
```

---

### Task 2: acemcp 凭证读取与变化比对（dev_tools）

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`（追加函数；在文件末尾 `mod tests` 内追加测试，若无 tests 模块则新建）

- [ ] **Step 1: 写失败测试**

在 `dev_tools.rs` 已有的 `#[cfg(test)] mod tests`（约 282 行）内追加测试函数（该模块已 `use super::*;`，直接加 `#[test] fn` 即可，不要新建 mod）：

```rust
    #[test]
    fn test_acemcp_creds_changed() {
        let a = ("https://a".to_string(), "tok1".to_string());
        let b = ("https://a".to_string(), "tok2".to_string());
        let c = ("https://a".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &b)); // token 变
        assert!(!acemcp_creds_changed(&a, &c)); // 完全相同
        let d = ("https://x".to_string(), "tok1".to_string());
        assert!(acemcp_creds_changed(&a, &d)); // baseUrl 变
    }
```

- [ ] **Step 2: 运行测试验证失败**

Run: `cargo +stable test --lib acemcp_creds_changed`
Expected: 编译失败，`cannot find function acemcp_creds_changed`。

- [ ] **Step 3: 写最小实现**

在 `dev_tools.rs` 中 `read_acemcp_credentials`（约 47 行）附近追加两个函数。`current_acemcp_credentials` 是对 `read_acemcp_credentials` 的容错包装（文件/字段缺失时返回空串而非 Err，便于「刷新前」取基线）：

```rust
/// 读当前 acemcp 凭证，缺失时返回空串（用于刷新前后比对，不报错）。
/// pub(crate)：供 common_config 编排取「刷新前/后」基线。
pub(crate) fn current_acemcp_credentials() -> (String, String) {
    read_acemcp_credentials().unwrap_or_default()
}

/// acemcp 凭证(baseUrl, token)是否变化。
fn acemcp_creds_changed(old: &(String, String), new: &(String, String)) -> bool {
    old != new
}
```

- [ ] **Step 4: 运行测试验证通过**

Run: `cargo +stable test --lib acemcp_creds_changed`
Expected: PASS（1 passed）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "feat(dev_tools): 新增 acemcp 凭证读取与变化比对"
```

---

### Task 3: 按端口杀进程 `kill_port`（跨平台）

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`（追加 `kill_port_cmd` 纯函数 + `kill_port` 执行函数；测试并入 `refresh_tests`）

- [ ] **Step 1: 写失败测试**

在 `dev_tools.rs` 已有的 `#[cfg(test)] mod tests`（约 282 行）内追加：

```rust
    #[test]
    fn test_kill_port_cmd() {
        let cmd = kill_port_cmd(34988);
        #[cfg(not(windows))]
        assert_eq!(cmd, "lsof -ti tcp:34988 -sTCP:LISTEN | xargs -r kill");
        #[cfg(windows)]
        assert!(cmd.contains("34988") && cmd.contains("taskkill"));
    }
```

- [ ] **Step 2: 运行测试验证失败**

Run: `cargo +stable test --lib kill_port_cmd`
Expected: 编译失败，`cannot find function kill_port_cmd`。

- [ ] **Step 3: 写最小实现**

在 `dev_tools.rs` 的 `spawn_background`（约 111 行）附近追加。`kill_port_cmd` 构造可测的 shell 命令字符串；`kill_port` 用与 `spawn_background` 相同的 shell 执行模式（不持有 handle，靠端口定位）：

```rust
/// 构造按端口杀监听进程的 shell 命令（跨平台，便于单测）。
fn kill_port_cmd(port: u16) -> String {
    #[cfg(not(windows))]
    {
        format!("lsof -ti tcp:{port} -sTCP:LISTEN | xargs -r kill")
    }
    #[cfg(windows)]
    {
        format!("for /f \"tokens=5\" %a in ('netstat -ano ^| findstr :{port} ^| findstr LISTENING') do taskkill /F /PID %a")
    }
}

/// 杀掉监听指定端口的进程。失败返回 Err，调用方自行决定是否容错。
fn kill_port(port: u16) -> Result<(), String> {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(kill_port_cmd(port))
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|_| ()).map_err(|e| e.to_string())
}
```

> 注：`Command` / `Stdio` 已在 `dev_tools.rs` 顶部 `use std::process::{Command, Stdio};`（约 101 行）导入，无需重复引入。

- [ ] **Step 4: 运行测试验证通过**

Run: `cargo +stable test --lib kill_port_cmd`
Expected: PASS（1 passed）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "feat(dev_tools): 新增按端口杀进程 kill_port（跨平台）"
```

---

### Task 4: acemcp 凭证热重启 `reload_acemcp_if_running`

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`（追加 `pub(crate)` 编排函数，供 common_config 调用）

- [ ] **Step 1: 写最小实现（无独立单测，逻辑为副作用编排，由 Task 6 集成验证）**

在 `dev_tools.rs` 的 `ensure_acemcp_running`（约 136 行）之后追加。仅当端口在跑且凭证变化时才重启；否则只重写 settings.toml（供下次按需启动用）或直接跳过：

```rust
/// 当 acemcp 正在运行且凭证已变化时，热重启使新凭证生效。
/// - 端口未在运行：不主动启动（保持按需语义），仅在凭证有效时刷新 settings.toml。
/// - 凭证无变化：不打断正在运行的进程。
/// 返回 Ok(true) 表示执行了重启，Ok(false) 表示未重启。
pub(crate) fn reload_acemcp_if_running(
    old: &(String, String),
    new_base_url: &str,
    new_token: &str,
) -> Result<bool, String> {
    let new = (new_base_url.to_string(), new_token.to_string());
    if !acemcp_creds_changed(old, &new) {
        return Ok(false);
    }
    // 凭证已变：始终把新值写入 settings.toml（下次启动也能用上）
    write_acemcp_settings(new_base_url, new_token)?;
    if !port_in_use(ACEMCP_PORT) {
        return Ok(false); // 本来没跑，不主动起
    }
    kill_port(ACEMCP_PORT)?;
    spawn_background(&format!("npx acemcp-node --web-port {ACEMCP_PORT}"))?;
    Ok(true)
}
```

- [ ] **Step 2: 编译检查**

Run: `cargo +stable build --lib`
Expected: 编译通过（`reload_acemcp_if_running` 未被调用会有 dead_code 警告，Task 5 接入后消失，此处可忽略警告）。

- [ ] **Step 3: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "feat(dev_tools): 新增 acemcp 凭证热重启 reload_acemcp_if_running"
```

---

### Task 5: 每日刷新编排 `run_daily_refresh`（common_config）

**Files:**
- Modify: `src-tauri/src/common_config.rs`（追加 `pub(crate) async fn run_daily_refresh`）

**复用的现有符号（已确认签名）：**
- `load_lingmiao_credentials() -> Result<LingmiaoCredentials, String>`（async tauri command，本模块内可直接 `.await`）
- `fetch_common_configs(serial: String) -> Result<serde_json::Value, String>`（async tauri command）
- `common_configs_cache_path() -> Result<PathBuf, String>`（本模块私有 fn，约 38 行）
- `needs_daily_refresh`（Task 1）
- `crate::dev_tools::current_acemcp_credentials()` / `reload_acemcp_if_running(...)`（Task 2/4）

- [ ] **Step 1: 写最小实现（副作用编排，无独立单测；由整体 build + 手动验收覆盖）**

在 `common_config.rs` 的 `needs_daily_refresh`（Task 1 新增处）之后追加：

```rust
/// 每日首次启动时调用：当日未刷新则拉取 common_configs，
/// 若 acemcp 凭证变化且进程在跑则热重启。全程失败仅记日志，不向上抛断启动。
pub(crate) async fn run_daily_refresh() {
    let serial = match load_lingmiao_credentials().await {
        Ok(c) if !c.serial.is_empty() => c.serial,
        Ok(_) => return, // 未配置 serial，跳过
        Err(e) => {
            eprintln!("[daily-refresh] 读取凭证失败: {e}");
            return;
        }
    };

    // mtime 判定（文件不存在 -> None -> 需要刷新）
    let mtime = common_configs_cache_path()
        .ok()
        .and_then(|p| std::fs::metadata(p).ok())
        .and_then(|m| m.modified().ok());
    if !needs_daily_refresh(mtime, chrono::Local::now()) {
        return;
    }

    // 刷新前基线
    let old = crate::dev_tools::current_acemcp_credentials();

    if let Err(e) = fetch_common_configs(serial).await {
        eprintln!("[daily-refresh] 拉取 common_configs 失败: {e}");
        return; // 保留旧配置
    }

    // 刷新后新凭证
    let new = crate::dev_tools::current_acemcp_credentials();
    match crate::dev_tools::reload_acemcp_if_running(&old, &new.0, &new.1) {
        Ok(true) => eprintln!("[daily-refresh] acemcp 凭证已更新并重启"),
        Ok(false) => {}
        Err(e) => eprintln!("[daily-refresh] acemcp 重启失败: {e}"),
    }
}
```

- [ ] **Step 2: 编译检查**

Run: `cargo +stable build --lib`
Expected: 编译通过（`run_daily_refresh` 未被调用会有 dead_code 警告，Task 6 接入后消失）。

- [ ] **Step 3: 提交**

```bash
git add src-tauri/src/common_config.rs
git commit -m "feat(common_config): 新增每日刷新编排 run_daily_refresh"
```

---

### Task 6: 接入 lib.rs setup 后台调度

**Files:**
- Modify: `src-tauri/src/lib.rs:112-128`（setup 闭包内，`event_watcher::start` 之后）

- [ ] **Step 1: 写实现**

在 `lib.rs` setup 闭包中，`crate::event_watcher::start(app.handle().clone());`（约 127 行）之后、`Ok(())` 之前追加。用 `tauri::async_runtime::spawn` 而非 `std::thread::spawn`，因为 `run_daily_refresh` 是 async：

```rust
            // 每日首次启动：后台刷新 common_configs（失败不阻塞启动）
            tauri::async_runtime::spawn(async {
                crate::common_config::run_daily_refresh().await;
            });
```

- [ ] **Step 2: 全量编译**

Run: `cargo +stable build --lib`
Expected: 编译通过，无 dead_code 警告（所有新增函数均已被调用链覆盖）。

- [ ] **Step 3: 跑全部新增单测**

Run: `cargo +stable test --lib needs_daily_refresh acemcp_creds_changed kill_port_cmd`
Expected: 3 个测试全部 PASS。

- [ ] **Step 4: 回归 common_config 既有测试**

Run: `cargo +stable test --lib common_config`
Expected: 既有解密/凭证测试仍全部 PASS（无回归）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lib.rs
git commit -m "feat(lib): setup 接入每日 common_configs 自动刷新"
```

---

### Task 7: 手动验收（对照 spec 第 7 节）

**Files:** 无（运行时验证）

> 这些是运行时行为验证，无法全部自动化。逐项手动确认。

- [ ] **AC1 跨日刷新**：把 `~/.lingmiao/common_configs.json` 的 mtime 改到昨天（`touch -t $(date -v-1d +%Y%m%d)0000 ~/.lingmiao/common_configs.json`，Linux 用 `touch -d yesterday`），启动 app，确认 mtime 更新为今天（`stat ~/.lingmiao/common_configs.json`）。
- [ ] **AC2 当日不重复**：再次启动 app，确认 mtime 不变（无第二次拉取）。
- [ ] **AC3 无 serial 不报错**：临时清空 `~/.lingmiao/lingmiao.json` 的 serial（或重命名该文件），启动 app，确认正常启动、无 `[daily-refresh]` 错误打断。验证后还原。
- [ ] **AC4 网络不可用容错**：断网后把 mtime 改到昨天，启动 app，确认 app 正常启动，日志出现 `[daily-refresh] 拉取 common_configs 失败`，旧 `common_configs.json` 内容保留。
- [ ] **AC5 token 轮换热重启**：acemcp 在跑（`lsof -iTCP:34988 -sTCP:LISTEN` 有进程）+ 远端 token 已变 + mtime 改到昨天，启动 app，确认 34988 进程 PID 变化（被重启）、`http://127.0.0.1:34988` 可访问、日志出现 `acemcp 凭证已更新并重启`。
- [ ] **AC6 凭证未变不打断**：token 未变 + mtime 改到昨天 + acemcp 在跑，启动 app，确认 34988 进程 PID **不变**（未被打断）。
- [ ] **AC7 未运行不主动起**：acemcp 未运行 + token 已变 + mtime 改到昨天，启动 app，确认不会拉起 34988 进程；之后在 nezha 点开「代码索引」面板，`ensure_acemcp_running` 能用新 `settings.toml` 正常启动。

---

## Self-Review

**1. Spec coverage（spec 各节 → 任务映射）：**
- 第 2 节「触发与每天首次判定」 → Task 1（mtime 判定）+ Task 6（setup 调度）+ Task 5（serial 为空跳过）✅
- 第 3 节「刷新流程含热重启」 → Task 5（编排：基线→拉取→比对→重启）+ Task 4（reload_acemcp_if_running 的「未变不重启/没跑不起」分支）✅
- 第 4 节「kill_port」 → Task 3 ✅
- 第 5 节「错误处理」 → Task 5（全程 eprintln 不抛断）；「测试」 → Task 1/2/3 单测 + Task 6 回归 ✅
- 第 6 节「涉及文件」 → 三文件均覆盖（common_config / dev_tools / lib）✅
- 第 7 节「验收标准 AC1-7」 → Task 7 逐项 ✅

**2. Placeholder scan：** 无 TBD/TODO；每个代码步骤均含完整可编译代码；命令均含预期输出。✅

**3. Type consistency：**
- `current_acemcp_credentials() -> (String, String)`：Task 2 定义为 `pub(crate)`，Task 5 以 `crate::dev_tools::current_acemcp_credentials()` 调用 ✅
- `reload_acemcp_if_running(old: &(String,String), new_base_url: &str, new_token: &str) -> Result<bool, String>`：Task 4 定义，Task 5 以 `(&old, &new.0, &new.1)` 调用，类型匹配 ✅
- `acemcp_creds_changed(&(String,String), &(String,String)) -> bool`：Task 2 定义，Task 4 内部以 `(old, &new)` 调用 ✅
- `needs_daily_refresh(Option<SystemTime>, DateTime<Local>) -> bool`：Task 1 定义，Task 5 以 `(mtime, chrono::Local::now())` 调用 ✅
- `kill_port(ACEMCP_PORT)`：Task 3 定义 `kill_port(u16)`，Task 4 调用 ✅
- `run_daily_refresh()`：Task 5 定义 `pub(crate) async`，Task 6 以 `.await` 调用 ✅

无不一致。计划完成。

