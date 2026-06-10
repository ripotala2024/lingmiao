# 记忆管理改走 aib 自带 claude-mem 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 nezha「记忆管理」按钮指向 aib 插件自带的 claude-mem worker，并让环境初始化停止安装、自动卸载官版 `claude-mem@thedotmack`。

**Architecture:** 三域改动全在 nezha 后端。域 A 改 `dev_tools.rs`：worker-cli.js 路径从官版缓存重定向到 aib 插件缓存，端口从硬编码 37777 改为读 `~/.claude-mem/settings.json` 回退 `37700+uid%100`。域 B 改 `lingmiao_init.rs` 常量，移除官版插件与市场。域 C 在同步流程末尾新增「清理过时插件」步骤（卸载 + 移除市场 + 删插件缓存，不动数据目录）。前端 `DevToolPanel.tsx` 不改。

**Tech Stack:** Rust（Tauri 2 后端）、`cargo +stable test`、`serde_json`、`std::fs`。

**设计文档：** `docs/superpowers/specs/2026-06-10-memory-aib-self-hosted-design.md`

---

## 文件结构

| 文件 | 改动 | 责任 |
|------|------|------|
| `src-tauri/src/dev_tools.rs` | 修改 | 域 A：`claude_mem_port()` 端口解析 + `locate_claude_mem_cli()` 路径重定向 + `ensure_claude_mem_running` 用动态端口 |
| `src-tauri/src/lingmiao_init.rs` | 修改 | 域 B：常量移除官版；域 C：`uninstall_legacy_claude_mem()` 清理逻辑 + 接入 `sync_marketplaces_inner` |

> 约定：`cargo` 命令一律加 `+stable`（本项目默认 nightly 会因 pathfinder_simd 编译失败）。所有命令在 `src-tauri/` 目录下执行。

---

## Task 1: 端口动态解析（域 A2）

**Files:**
- Modify: `src-tauri/src/dev_tools.rs:5`（删除 `CLAUDE_MEM_PORT` 常量，新增 `claude_mem_port()` + 可注入 uid 的纯函数 `claude_mem_port_fallback`）
- Test: 同文件 `#[cfg(test)]` 模块

- [ ] **Step 1: 写失败测试**

在 `dev_tools.rs` 末尾追加测试模块：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_port_fallback_formula() {
        // uid%100 公式：37700 + (uid % 100)
        assert_eq!(claude_mem_port_fallback(Some(501)), 37701);
        assert_eq!(claude_mem_port_fallback(Some(577)), 37777);
        assert_eq!(claude_mem_port_fallback(Some(600)), 37700);
        // 无 uid（Windows）回退固定 37777
        assert_eq!(claude_mem_port_fallback(None), 37777);
    }

    #[test]
    fn test_port_from_settings_json() {
        let json = serde_json::json!({ "CLAUDE_MEM_WORKER_PORT": "37701" });
        assert_eq!(parse_port_from_settings(&json), Some(37701));
        // 数字型也接受
        let json2 = serde_json::json!({ "CLAUDE_MEM_WORKER_PORT": 37705 });
        assert_eq!(parse_port_from_settings(&json2), Some(37705));
        // 缺失 -> None
        let json3 = serde_json::json!({ "OTHER": "x" });
        assert_eq!(parse_port_from_settings(&json3), None);
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml port_ 2>&1 | tail -20`
Expected: 编译失败，`claude_mem_port_fallback` / `parse_port_from_settings` 未定义。

- [ ] **Step 3: 实现端口解析函数**

将 `dev_tools.rs:5` 的 `const CLAUDE_MEM_PORT: u16 = 37777;` 替换为：

```rust
/// 从 settings.json 的 CLAUDE_MEM_WORKER_PORT 解析端口（支持字符串/数字两种 JSON 形态）。
fn parse_port_from_settings(v: &serde_json::Value) -> Option<u16> {
    let p = v.get("CLAUDE_MEM_WORKER_PORT")?;
    if let Some(s) = p.as_str() {
        s.parse::<u16>().ok()
    } else {
        p.as_u64().and_then(|n| u16::try_from(n).ok())
    }
}

/// 无 settings 时的端口回退：有 uid 用 37700+uid%100，无 uid（Windows）固定 37777。
fn claude_mem_port_fallback(uid: Option<u32>) -> u16 {
    match uid {
        Some(u) => 37700 + (u % 100) as u16,
        None => 37777,
    }
}

/// 解析 aib 自带 claude-mem worker 端口：
/// 1) 优先读 ~/.claude-mem/settings.json 的 CLAUDE_MEM_WORKER_PORT
/// 2) 回退 37700 + uid%100（与 worker 默认公式一致）；无 uid 回退 37777
fn claude_mem_port() -> u16 {
    if let Some(home) = crate::platform::home_dir() {
        let path = home.join(".claude-mem").join("settings.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(port) = parse_port_from_settings(&v) {
                    return port;
                }
            }
        }
    }
    #[cfg(unix)]
    let uid = Some(unsafe { libc::getuid() } as u32);
    #[cfg(not(unix))]
    let uid = None;
    claude_mem_port_fallback(uid)
}
```

> **依赖**：`#[cfg(unix)]` 分支用 `libc::getuid()`。已确认 `src-tauri/Cargo.toml:39` 含 `libc = "0.2"`，无需新增依赖。`crate::platform::home_dir()` 返回 `Option<PathBuf>`（定义于 `src-tauri/src/platform/mod.rs:18`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml port_ 2>&1 | tail -20`
Expected: `test_port_fallback_formula` 与 `test_port_from_settings_json` 均 PASS。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/dev_tools.rs src-tauri/Cargo.toml
git commit -m "feat(dev_tools): claude-mem 端口改为读 settings.json 回退 uid 公式"
```

## Task 2: worker-cli.js 路径重定向 + 端口接入（域 A1）

**Files:**
- Modify: `src-tauri/src/dev_tools.rs:136-175`（`ensure_claude_mem_running` 用 `claude_mem_port()`）
- Modify: `src-tauri/src/dev_tools.rs:178-202`（`locate_claude_mem_cli` 改指向 aib 缓存）
- Test: 同文件 `#[cfg(test)]` 模块

- [ ] **Step 1: 写失败测试**

`locate_claude_mem_cli` 现签名无参，无法单测目录逻辑。先抽出可注入根目录的纯函数 `locate_worker_cli_in(aib_cache_root)`，测它。在测试模块追加：

```rust
#[test]
fn test_locate_worker_cli_in_aib_cache() {
    use std::fs;
    let root = std::env::temp_dir().join(format!("lingmiao_aib_cli_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    // 构造 aib 缓存树：<root>/<version>/mcp/claude-mem/scripts/worker-cli.js
    let v2417 = root.join("2.4.17").join("mcp").join("claude-mem").join("scripts");
    let v2418 = root.join("2.4.18").join("mcp").join("claude-mem").join("scripts");
    fs::create_dir_all(&v2417).unwrap();
    fs::create_dir_all(&v2418).unwrap();
    fs::write(v2417.join("worker-cli.js"), "// old").unwrap();
    fs::write(v2418.join("worker-cli.js"), "// new").unwrap();

    // 取字典序末位（最新版本 2.4.18）
    let cli = locate_worker_cli_in(&root).unwrap();
    assert_eq!(cli, v2418.join("worker-cli.js"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_locate_worker_cli_missing() {
    let nope = std::env::temp_dir().join("lingmiao_no_aib_xyz_987");
    let _ = std::fs::remove_dir_all(&nope);
    assert!(locate_worker_cli_in(&nope).is_err());
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml locate_worker 2>&1 | tail -20`
Expected: 编译失败，`locate_worker_cli_in` 未定义。

- [ ] **Step 3: 重写 `locate_claude_mem_cli`**

将 `dev_tools.rs:177-202` 的旧 `locate_claude_mem_cli` 整体替换为：

```rust
/// 在给定 aib 缓存根目录下定位最新版本的 worker-cli.js。
/// 结构：<aib_cache_root>/<version>/mcp/claude-mem/scripts/worker-cli.js
fn locate_worker_cli_in(aib_cache_root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !aib_cache_root.exists() {
        return Err("未检测到 aib 插件，记忆服务随 aib 自带，请确认 aib 已安装".into());
    }
    let mut versions: Vec<_> = std::fs::read_dir(aib_cache_root)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .collect();
    versions.sort(); // 字典序末位 = 最新版本（与原 thedotmack 逻辑一致）
    let latest = versions.last().ok_or("aib 缓存无版本目录")?;
    let cli = latest
        .join("mcp")
        .join("claude-mem")
        .join("scripts")
        .join("worker-cli.js");
    if !cli.exists() {
        return Err(format!("未找到 aib 自带记忆服务的 worker-cli.js: {}", cli.display()));
    }
    Ok(cli)
}

/// 定位 ~/.claude/plugins/cache/lingmiaoai/aib/<最新版本>/mcp/claude-mem/scripts/worker-cli.js
fn locate_claude_mem_cli() -> Result<std::path::PathBuf, String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let aib_cache_root = home
        .join(".claude")
        .join("plugins")
        .join("cache")
        .join("lingmiaoai")
        .join("aib");
    locate_worker_cli_in(&aib_cache_root)
}
```

- [ ] **Step 4: `ensure_claude_mem_running` 改用动态端口**

将 `dev_tools.rs:136-175` 内所有 `CLAUDE_MEM_PORT` 引用改为 `claude_mem_port()`。函数开头加 `let port = claude_mem_port();`，后续 `url`/`port_in_use`/`wait_port`/`ServiceStatus.port` 全部用 `port`：

```rust
#[tauri::command]
pub async fn ensure_claude_mem_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let port = claude_mem_port();
        let url = format!("http://127.0.0.1:{port}");
        if port_in_use(port) {
            return Ok(ServiceStatus { running: true, port, url, message: "已在运行".into() });
        }
        let cli = locate_claude_mem_cli()?;
        let runner = if which_ok("bun") { "bun" } else { "node" };
        let _ = run_shell_wait(&format!("{runner} \"{}\" stop", cli.display()), 10);
        let start = run_shell_wait(&format!("{runner} \"{}\" start", cli.display()), 30);
        if !start {
            return Ok(ServiceStatus { running: false, port, url, message: "worker 启动失败".into() });
        }
        let running = wait_port(port, 20);
        Ok(ServiceStatus {
            running, port, url,
            message: if running { "启动成功".into() } else { "启动超时，请检查".into() },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml locate_worker 2>&1 | tail -20`
Expected: `test_locate_worker_cli_in_aib_cache` 与 `test_locate_worker_cli_missing` PASS。

- [ ] **Step 6: 编译全量确认无残留引用**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -15`
Expected: 编译成功，无 `CLAUDE_MEM_PORT` 未定义错误。

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "fix(dev_tools): 记忆管理 worker-cli 路径重定向到 aib 自带缓存"
```

## Task 3: 初始化移除官版 claude-mem（域 B）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:27`（`MARKETPLACES` 移除 thedotmack）
- Modify: `src-tauri/src/lingmiao_init.rs:42`（`INSTALL_PLUGINS` 移除 `claude-mem@thedotmack`）
- Modify: `src-tauri/src/lingmiao_init.rs:880,890`（`test_merge_plugin_status` 换中性样例）

- [ ] **Step 1: 修测试样例（先改测试，保持可编译可验证）**

将 `lingmiao_init.rs:873-893` 的 `test_merge_plugin_status` 中 `claude-mem@thedotmack`
替换为中性占位名 `example-skills@anthropic-agent-skills`：

```rust
    fn test_merge_plugin_status() {
        let installed = serde_json::json!({
            "plugins": {
                "aib@lingmiaoai": [{ "installPath": "/x/aib/2.4.16", "version": "2.4.16", "lastUpdated": "2026-06-04T09:25:30Z" }]
            }
        });
        let settings = serde_json::json!({
            "enabledPlugins": { "aib@lingmiaoai": true, "example-skills@anthropic-agent-skills": false }
        });
        let plugins = super::merge_plugin_status(&installed, &settings);
        let aib = plugins.iter().find(|p| p.name == "aib@lingmiaoai").unwrap();
        assert!(aib.installed && aib.enabled);
        assert_eq!(aib.version, "2.4.16");
        assert!(aib.is_default); // 在 INSTALL_PLUGINS 内
        // example-skills 不在 installed -> installed=false
        let other = plugins
            .iter()
            .find(|p| p.name == "example-skills@anthropic-agent-skills")
            .unwrap();
        assert!(!other.installed && !other.enabled);
    }
```

- [ ] **Step 2: 移除常量项**

`lingmiao_init.rs:42` 从 `INSTALL_PLUGINS` 删除整行 `"claude-mem@thedotmack",`。

`lingmiao_init.rs:27` 从 `MARKETPLACES` 删除整行
`("thedotmack", "https://github.com/thedotmack/claude-mem.git"),`。

- [ ] **Step 3: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml merge_plugin 2>&1 | tail -15`
Expected: `test_merge_plugin_status` PASS。

- [ ] **Step 4: 编译确认无残留引用**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -15`
Expected: 编译成功。`grep -n 'claude-mem@thedotmack\|thedotmack.*claude-mem.git' src-tauri/src/lingmiao_init.rs` 应只剩 Task 4 将新增的卸载逻辑（此步暂时应为空，除测试中孤儿样例外）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "chore(init): 移除官版 claude-mem@thedotmack 安装与市场（记忆已随 aib 自带）"
```

## Task 4: 自动卸载官版 claude-mem + 清缓存（域 C）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（新增 `legacy_cleanup_satisfied` 纯函数 + `uninstall_legacy_claude_mem` + 接入 `sync_marketplaces_inner`）
- Test: 同文件 `#[cfg(test)]` 模块

- [ ] **Step 1: 写失败测试（语义满足判定纯函数）**

卸载/移除官版时若本就不存在，CLI 报错但语义已满足，应视为成功。复用 `disable_already_satisfied`
即可（其规则已覆盖 not found/not installed/does not exist）。新增针对清理场景的整合判定测试，
放入测试模块：

```rust
    #[test]
    fn test_legacy_cleanup_satisfied_reuses_disable_rule() {
        // 不存在视为满足
        assert!(super::legacy_cleanup_satisfied("Plugin is not installed"));
        assert!(super::legacy_cleanup_satisfied("error: not found"));
        // 真实失败不满足
        assert!(!super::legacy_cleanup_satisfied("network timeout"));
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml legacy_cleanup 2>&1 | tail -15`
Expected: 编译失败，`legacy_cleanup_satisfied` 未定义。

- [ ] **Step 3: 实现清理函数**

在 `lingmiao_init.rs` 的 `disable_already_satisfied`（约 line 354）附近新增：

```rust
/// 清理过时插件时的「语义已满足」判定：本就不存在/未安装均视为成功。复用 disable 规则。
pub(crate) fn legacy_cleanup_satisfied(stderr: &str) -> bool {
    disable_already_satisfied(stderr)
}

/// 卸载官版 claude-mem@thedotmack：uninstall 插件 + remove 市场 + 删插件缓存。
/// 绝不触碰 ~/.claude-mem/ 数据目录。返回 (ok, detail)。
fn uninstall_legacy_claude_mem() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    // 1) 卸载插件
    let un = run_shell("claude plugin uninstall claude-mem@thedotmack");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    // 2) 移除市场源
    let rm = run_shell("claude plugin marketplace remove thedotmack");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    // 3) 删插件缓存目录（不动数据目录 ~/.claude-mem/）
    if let Some(root) = plugin_cache_root() {
        let dir = root.join("thedotmack").join("claude-mem");
        if dir.exists() {
            match std::fs::remove_dir_all(&dir) {
                Ok(_) => notes.push("插件缓存已清除".into()),
                Err(e) => { ok = false; notes.push(format!("清缓存失败：{e}")); }
            }
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}
```

- [ ] **Step 4: 接入同步流程**

在 `sync_marketplaces_inner` 的 `for plugin in DISABLE_PLUGINS` 循环之后、最终 `emit("完成")`
之前（约 line 339），插入清理步骤。**不计入 summary 统计**（类比现有「清理旧版本缓存」）：

```rust
    // 清理过时官版 claude-mem（记忆已随 aib 自带）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_claude_mem();
        emit(
            app,
            "lingmiao-market-progress",
            "清理过时插件 claude-mem@thedotmack",
            ok,
            &detail,
        );
    }
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml legacy_cleanup 2>&1 | tail -15`
Expected: `test_legacy_cleanup_satisfied_reuses_disable_rule` PASS。

- [ ] **Step 6: 编译 + 全量测试**

Run: `cargo +stable build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -15`
Expected: 编译成功。

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -25`
Expected: 全部测试 PASS（含 dev_tools、lingmiao_init 各测）。

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): 同步时自动卸载官版 claude-mem 并清插件缓存"
```

## Task 5: 手动验收（无法单测的真实行为）

**Files:** 无（人工/运行时验证）

> 这些步骤依赖真实 worker 进程与 Claude CLI，不写自动化测试，由实现者手动确认。

- [ ] **Step 1: 记忆管理按钮可用**

启动 `pnpm tauri dev`，点右侧工具条「记忆管理」（Brain 图标）。
Expected：worker 已运行 → 直接嵌 iframe（指向真实端口，本机为 37701）；
未运行 → 自动 stop+start 后嵌入；aib 缺失 → 显示「未检测到 aib 插件…」错误。

- [ ] **Step 2: 端口一致性核对**

Run: `lsof -nP -iTCP -sTCP:LISTEN | grep -E '377[0-9][0-9]'`
对照 `~/.claude-mem/settings.json` 的 `CLAUDE_MEM_WORKER_PORT`，确认 iframe URL 端口与实际监听端口一致。

- [ ] **Step 3: 初始化不再装官版**

触发环境初始化同步，观察进度事件：不应出现「安装 claude-mem@thedotmack」步骤；
应出现「清理过时插件 claude-mem@thedotmack」步骤。

- [ ] **Step 4: 数据零丢失**

Run: `ls ~/.claude-mem/claude-mem.db` 确认同步前后数据库文件仍在、大小未异常归零。

## Self-Review 结论

- **Spec 覆盖**：域 A1（Task 2）、A2（Task 1）、B（Task 3）、C（Task 4）、数据安全（Task 4 Step 3 + Task 5 Step 4）、错误处理（Task 2 Step 3 错误文案 + Task 4 语义满足）、测试（Task 1/2/3/4 各含单测）全部有对应任务。
- **占位符**：无 TBD/TODO，所有代码步骤含完整代码。
- **类型一致**：`claude_mem_port()`/`parse_port_from_settings`/`claude_mem_port_fallback`/`locate_worker_cli_in`/`locate_claude_mem_cli`/`legacy_cleanup_satisfied`/`uninstall_legacy_claude_mem` 命名在各任务间一致；`ServiceStatus` 字段（running/port/url/message）与现有定义一致；`run_shell`/`emit`/`plugin_cache_root`/`disable_already_satisfied` 均为现有符号。

## 注意事项

- 所有 `cargo` 命令必须加 `+stable`（项目默认 nightly 会因 pathfinder_simd 编译失败）。
- 前端 `DevToolPanel.tsx` 不改：它已正确消费 `{running, url, message}`。
- 务必不要删除或迁移 `~/.claude-mem/`（共享数据目录）。
- 测试用临时目录均以 `std::process::id()` 区分，跑完清理，沿用 `test_find_orphan_version_dirs` 既有风格。
