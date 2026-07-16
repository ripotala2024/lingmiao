# Agents 版本升级功能 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在设置面板 agents 区（claude / codex / happy）版本行追加「最新版本」展示与「升级」按钮，升级命令注入内嵌 shell 执行。

**Architecture:** 后端新增「查 npm registry 镜像最新版」「判定 claude native/npm 安装」两个 tauri 命令 + 复用 `notification::compare_versions`（提 pub）；前端 AgentPathSection / HappyPanel 版本行扩展三态（有新版显按钮 / 已最新显标 / 离线只显本地），升级按钮 dispatch 新事件 `OPEN_AGENT_UPGRADE_EVENT`，由 ProjectPage 复用现有内嵌 shell 注入范式执行。

**Tech Stack:** Rust + Tauri 2 + reqwest 0.13（已在依赖，json+rustls）· React 19 + TypeScript · Vitest

## Global Constraints

- Rust 编译必须用 `cargo +stable`（nightly 会因 pathfinder_simd 报错）
- npm registry 镜像固定用 `https://registry.npmmirror.com`
- npm 包名：claude=`@anthropic-ai/claude-code`、codex=`@openai/codex`、happy=`happy-coder`
- 升级命令：claude native=`claude install`、claude npm=`npm install -g @anthropic-ai/claude-code@latest`、codex=`npm install -g @openai/codex@latest`、happy=`npm install -g happy-coder@latest`
- 联网查询 8s 超时；最新版结果 15min 内存缓存
- 离线/超时/未安装 → 静默：只显本地版本，不显最新版段、不弹错
- 新增 Tauri 命令须在 `src-tauri/src/lib.rs::invoke_handler!` 注册，涉网络/进程用 `spawn_blocking`
- 前端新增样式走 `src/styles/` + className，不写新 inline style
- 新增前端字符串走 i18n（中英都加）

## 文件结构

**后端：**
- Modify `src-tauri/src/notification.rs` — `compare_versions` 提为 `pub`
- Modify `src-tauri/src/app_settings.rs` — 新增 `agent_npm_package`、`parse_npm_latest_version`、`fetch_latest_agent_version`（命令）、`detect_claude_install_method`（命令）+ 15min 缓存
- Modify `src-tauri/src/happy.rs` — 新增 `happy_version`（命令，跑 `happy --version`）
- Modify `src-tauri/src/lib.rs` — 注册 3 个新命令

**前端：**
- Modify `src/components/app-settings/types.ts` — 新增 `OPEN_AGENT_UPGRADE_EVENT` + `AgentUpgradeDetail`
- Create `src/components/app-settings/useAgentLatestVersion.ts` — 封装「拉最新版 + 比对 + 触发升级」的 hook，供两个面板复用
- Modify `src/components/app-settings/AgentPathSection.tsx` — 版本行接入 hook
- Modify `src/components/app-settings/HappyPanel.tsx` — 安装卡片接入 hook（本地版本走 happy_version）
- Modify `src/components/ProjectPage.tsx` — 监听 `OPEN_AGENT_UPGRADE_EVENT` 注入内嵌 shell
- Modify `src/styles/dialogs.ts`（或 app-settings 归属模块）— 版本行 className 样式
- Modify `src/i18n/*` — 新增 key（中英）

**测试：**
- `src-tauri/src/app_settings.rs` 内 `#[cfg(test)]` — 映射/解析/判定单测
- Create `src/test/agent-upgrade.test.tsx` — hook + 升级事件派发测试

---

### Task 1: 后端 — compare_versions 提 pub + npm 包名映射与解析

**Files:**
- Modify: `src-tauri/src/notification.rs:176`
- Modify: `src-tauri/src/app_settings.rs`（文件末尾附近新增函数 + 测试）

**Interfaces:**
- Consumes: 无
- Produces:
  - `pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering`（notification.rs）
  - `fn agent_npm_package(agent: &str) -> Option<&'static str>`（app_settings.rs）
  - `fn parse_npm_latest_version(json: &str) -> Option<String>`（app_settings.rs）

- [ ] **Step 1: 写失败测试（app_settings.rs 末尾 #[cfg(test)] mod）**

```rust
#[cfg(test)]
mod version_upgrade_tests {
    use super::*;

    #[test]
    fn test_agent_npm_package_maps_known_agents() {
        assert_eq!(agent_npm_package("claude"), Some("@anthropic-ai/claude-code"));
        assert_eq!(agent_npm_package("codex"), Some("@openai/codex"));
        assert_eq!(agent_npm_package("happy"), Some("happy-coder"));
        assert_eq!(agent_npm_package("unknown"), None);
    }

    #[test]
    fn test_parse_npm_latest_version_extracts_version() {
        let json = r#"{"name":"@openai/codex","version":"0.144.4","dist":{}}"#;
        assert_eq!(parse_npm_latest_version(json).as_deref(), Some("0.144.4"));
    }

    #[test]
    fn test_parse_npm_latest_version_rejects_missing_field() {
        assert_eq!(parse_npm_latest_version(r#"{"name":"x"}"#), None);
        assert_eq!(parse_npm_latest_version("not json"), None);
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test version_upgrade_tests 2>&1 | tail -20`
Expected: FAIL（`agent_npm_package` / `parse_npm_latest_version` 未定义）

- [ ] **Step 3: notification.rs 把 compare_versions 提 pub**

将 `src-tauri/src/notification.rs:176` 的
```rust
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
```
改为
```rust
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
```

- [ ] **Step 4: app_settings.rs 新增两个函数（放 detect_versions_for_settings 附近）**

```rust
fn agent_npm_package(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "happy" => Some("happy-coder"),
        _ => None,
    }
}

fn parse_npm_latest_version(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value.get("version")?.as_str().map(|s| s.to_string())
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test version_upgrade_tests 2>&1 | tail -20`
Expected: PASS（3 个测试）

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/notification.rs src-tauri/src/app_settings.rs
git commit -m "feat(settings): add npm package mapping and version parse helpers"
```

---

### Task 2: 后端 — fetch_latest_agent_version 命令（联网 + 15min 缓存）

**Files:**
- Modify: `src-tauri/src/app_settings.rs`
- Modify: `src-tauri/src/lib.rs`（invoke_handler 注册，~432 行 app_settings 命令块内）

**Interfaces:**
- Consumes: `agent_npm_package`、`parse_npm_latest_version`（Task 1）
- Produces: `#[tauri::command] pub async fn fetch_latest_agent_version(agent: String) -> Result<String, String>`

- [ ] **Step 1: app_settings.rs 顶部确认/新增 use**

确认文件已 `use std::sync::OnceLock;`、`use parking_lot::Mutex;`（app_settings.rs 已用）。新增：
```rust
use std::collections::HashMap;
use std::time::{Duration, Instant};
```
（若已存在则跳过，不重复引入）

- [ ] **Step 2: 新增缓存静态 + 命令实现**

```rust
static LATEST_VERSION_CACHE: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
const LATEST_VERSION_TTL: Duration = Duration::from_secs(15 * 60);

#[tauri::command]
pub async fn fetch_latest_agent_version(agent: String) -> Result<String, String> {
    let pkg = agent_npm_package(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;

    // 命中未过期缓存直接返回
    {
        let cache = LATEST_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let guard = cache.lock();
        if let Some((v, at)) = guard.get(&agent) {
            if at.elapsed() < LATEST_VERSION_TTL {
                return Ok(v.clone());
            }
        }
    }

    let url = format!("https://registry.npmmirror.com/{pkg}/latest");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let body = client
        .get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let version = parse_npm_latest_version(&body)
        .ok_or_else(|| "failed to parse latest version".to_string())?;

    let cache = LATEST_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    cache.lock().insert(agent, (version.clone(), Instant::now()));
    Ok(version)
}
```

> reqwest client 自带异步，无需 spawn_blocking（网络请求本就是 async I/O）。

- [ ] **Step 3: lib.rs 注册命令**

在 `src-tauri/src/lib.rs` 的 `invoke_handler!` 里，紧邻其他 `app_settings::` 命令处追加：
```rust
            app_settings::fetch_latest_agent_version,
```

- [ ] **Step 4: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -15`
Expected: 编译通过（无 error）

- [ ] **Step 5: 手动联网 smoke（可选，网络可用时）**

Run: `curl -s --max-time 8 https://registry.npmmirror.com/@openai/codex/latest | head -c 60`
Expected: 输出含 `"version":"x.y.z"`（确认端点仍可用）

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/app_settings.rs src-tauri/src/lib.rs
git commit -m "feat(settings): add fetch_latest_agent_version command with cache"
```

---

### Task 3: 后端 — detect_claude_install_method 命令

**Files:**
- Modify: `src-tauri/src/app_settings.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `AppSettings`、`get_agent_configured_path`（app_settings.rs 已有）、`get_login_shell_path`（已有）
- Produces:
  - `fn classify_claude_install(resolved_path: &str) -> &'static str`（纯函数，返回 "native" | "npm"）
  - `#[tauri::command] pub async fn detect_claude_install_method(settings: AppSettings) -> Result<String, String>`

- [ ] **Step 1: 写失败测试（追加到 version_upgrade_tests mod）**

```rust
    #[test]
    fn test_classify_claude_install_native_paths() {
        assert_eq!(classify_claude_install("/Users/u/.claude/local/claude"), "native");
        assert_eq!(classify_claude_install("/Users/u/.local/bin/claude"), "native");
    }

    #[test]
    fn test_classify_claude_install_npm_paths() {
        assert_eq!(classify_claude_install("/usr/local/lib/node_modules/.bin/claude"), "npm");
        assert_eq!(classify_claude_install("/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js"), "npm");
    }

    #[test]
    fn test_classify_claude_install_defaults_npm() {
        // 无法判定时兜底 npm（幂等安全）
        assert_eq!(classify_claude_install("/some/unknown/path/claude"), "npm");
    }
```

- [ ] **Step 2: 运行确认失败**

Run: `cd src-tauri && cargo +stable test version_upgrade_tests 2>&1 | tail -20`
Expected: FAIL（`classify_claude_install` 未定义）

- [ ] **Step 3: 实现纯函数 + 命令**

```rust
fn classify_claude_install(resolved_path: &str) -> &'static str {
    let p = resolved_path.replace('\\', "/");
    // node_modules 出现 → npm（优先级最高，避免 ~/.local 误判）
    if p.contains("/node_modules/") {
        return "npm";
    }
    if p.contains("/.claude/local/") || p.contains("/.local/bin/") {
        return "native";
    }
    // 兜底 npm：重装命令幂等、安全
    "npm"
}

#[tauri::command]
pub async fn detect_claude_install_method(settings: AppSettings) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let configured = get_agent_configured_path(&settings, "claude");
        // 用 which 解析可执行真实路径；失败则用配置路径本身
        let resolved = which_resolve(&configured).unwrap_or(configured);
        classify_claude_install(&resolved).to_string()
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 4: 新增 which_resolve 辅助（若 app_settings.rs 无同等函数）**

```rust
fn which_resolve(program: &str) -> Option<String> {
    // 已是绝对路径 → 跟随 symlink 规整
    let candidate = std::path::Path::new(program);
    if candidate.is_absolute() {
        return std::fs::canonicalize(candidate)
            .ok()
            .map(|p| p.to_string_lossy().to_string());
    }
    // 否则用登录 shell PATH 里的 `command -v`
    let mut cmd = Command::new("sh");
    crate::subprocess::configure_background_command(&mut cmd);
    let out = cmd
        .arg("-c")
        .arg(format!("command -v {program}"))
        .env("PATH", get_login_shell_path())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    std::fs::canonicalize(&path)
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .or(Some(path))
}
```

> 若 app_settings.rs 已存在等价的路径解析函数（如 `detect_path` 的内部逻辑可复用），优先复用而非新增，保持 DRY。

- [ ] **Step 5: lib.rs 注册命令**

在 `invoke_handler!` 追加：
```rust
            app_settings::detect_claude_install_method,
```

- [ ] **Step 6: 运行测试确认通过 + 编译**

Run: `cd src-tauri && cargo +stable test version_upgrade_tests 2>&1 | tail -20 && cargo +stable build 2>&1 | tail -5`
Expected: 测试 PASS（6 个），编译通过

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/app_settings.rs src-tauri/src/lib.rs
git commit -m "feat(settings): add detect_claude_install_method command"
```

---

### Task 4: 后端 — happy_version 命令

**Files:**
- Modify: `src-tauri/src/happy.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: happy.rs 现有的 happy 可执行定位逻辑（`happy_available` 内部用到的路径/PATH 方式）
- Produces: `#[tauri::command] pub async fn happy_version() -> Result<String, String>`（跑 `happy --version`，取版本号；未安装/失败返回 Err）

- [ ] **Step 1: 实现命令（放 happy_available 附近）**

```rust
#[tauri::command]
pub async fn happy_version() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        let mut cmd = std::process::Command::new("happy");
        crate::subprocess::configure_background_command(&mut cmd);
        let output = cmd
            .arg("--version")
            .env("PATH", crate::app_settings::get_login_shell_path())
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("happy --version failed".to_string());
        }
        let text = String::from_utf8_lossy(&output.stdout);
        text.split_whitespace()
            .find(|s| s.chars().next().is_some_and(|c| c.is_ascii_digit()))
            .map(|s| s.to_string())
            .ok_or_else(|| "no version in happy output".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
```

> 逻辑与 `app_settings::detect_version` 一致（找首个数字开头的 token），但 happy 归 happy.rs 自管，不动 `AgentVersions`。

- [ ] **Step 2: lib.rs 注册命令**

在 `invoke_handler!` 的 happy 命令块追加：
```rust
            happy::happy_version,
```

- [ ] **Step 3: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10`
Expected: 编译通过

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/happy.rs src-tauri/src/lib.rs
git commit -m "feat(happy): add happy_version command"
```

---

### Task 5: 前端 — 事件类型 + i18n key

**Files:**
- Modify: `src/components/app-settings/types.ts`
- Modify: `src/i18n/`（定位现有 `appSettings.installedVersions` 所在文件，同处追加）

**Interfaces:**
- Produces:
  - `OPEN_AGENT_UPGRADE_EVENT` 常量
  - `interface AgentUpgradeDetail { command: string }`
  - i18n key：`appSettings.latestVersion`、`appSettings.upToDate`、`appSettings.upgradeToVersion`（带 `{version}` 占位）、`appSettings.checkingLatest`

- [ ] **Step 1: types.ts 追加事件定义（文件末尾，OPEN_HAPPY_LOGIN_EVENT 附近）**

```typescript
/** 请求把 agent 升级命令送进内嵌 shell 执行。 */
export const OPEN_AGENT_UPGRADE_EVENT = "lingmiao:open-agent-upgrade";

export interface AgentUpgradeDetail {
  command: string;
}
```

- [ ] **Step 2: 定位 i18n 文件**

Run: `grep -rln "installedVersions" src/i18n/`
Expected: 输出中英两个 locale 文件路径（如 `zh.ts` / `en.ts`）

- [ ] **Step 3: 中文 locale 追加（在 appSettings.installedVersions 同级）**

```typescript
    latestVersion: "最新版本",
    upToDate: "已最新",
    upgradeToVersion: "升级到 {version}",
    checkingLatest: "检查中…",
```

- [ ] **Step 4: 英文 locale 追加**

```typescript
    latestVersion: "Latest",
    upToDate: "Up to date",
    upgradeToVersion: "Upgrade to {version}",
    checkingLatest: "Checking…",
```

> 若项目 i18n 用嵌套 key 或插值语法不同（如 `{{version}}`），以现有 key 的写法为准，保持一致。

- [ ] **Step 5: 类型检查**

Run: `pnpm build 2>&1 | tail -15`
Expected: tsc 通过（无 TS error）

- [ ] **Step 6: 提交**

```bash
git add src/components/app-settings/types.ts src/i18n/
git commit -m "feat(settings): add agent upgrade event and i18n keys"
```

---

### Task 6: 前端 — useAgentLatestVersion hook

**Files:**
- Create: `src/components/app-settings/useAgentLatestVersion.ts`
- Test: `src/test/agent-upgrade.test.tsx`

**Interfaces:**
- Consumes: `fetch_latest_agent_version`（Task 2）、`detect_claude_install_method`（Task 3）、`OPEN_AGENT_UPGRADE_EVENT` / `AgentUpgradeDetail`（Task 5）
- Produces:
  ```typescript
  type UpgradeAgent = "claude" | "codex" | "happy";
  interface AgentLatestState {
    latest: string | null;      // null = 未知/离线
    checking: boolean;
    hasUpdate: boolean;         // localVersion 有值 且 < latest
    triggerUpgrade: () => void; // dispatch OPEN_AGENT_UPGRADE_EVENT
  }
  function useAgentLatestVersion(agent: UpgradeAgent, localVersion: string): AgentLatestState
  ```
- 行为契约（锁行为不锁实现）：
  - localVersion 为空 → 不发起查询，`latest=null`、`hasUpdate=false`
  - 查询失败/超时 → `latest=null`、`hasUpdate=false`（静默，不抛错到 UI）
  - 语义化版本比对：local < latest 才 `hasUpdate=true`；非法版本号保守判 false
  - `triggerUpgrade`：claude 先查安装方式决定命令，其余用固定 npm 命令，再 dispatch 事件

- [ ] **Step 1: 写失败测试（agent-upgrade.test.tsx）**

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useAgentLatestVersion } from "../components/app-settings/useAgentLatestVersion";
import { OPEN_AGENT_UPGRADE_EVENT, type AgentUpgradeDetail } from "../components/app-settings/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

describe("useAgentLatestVersion", () => {
  beforeEach(() => invokeMock.mockReset());

  it("空本地版本不查询", async () => {
    const { result } = renderHook(() => useAgentLatestVersion("codex", ""));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current.hasUpdate).toBe(false);
  });

  it("本地低于最新 → hasUpdate", async () => {
    invokeMock.mockResolvedValueOnce("0.144.4"); // fetch_latest_agent_version
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    expect(result.current.latest).toBe("0.144.4");
  });

  it("查询失败 → 静默无更新", async () => {
    invokeMock.mockRejectedValueOnce("offline");
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current.latest).toBeNull();
    expect(result.current.hasUpdate).toBe(false);
  });

  it("codex 升级 dispatch 固定 npm 命令", async () => {
    invokeMock.mockResolvedValueOnce("0.144.4");
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    act(() => result.current.triggerUpgrade());
    const ev = spy.mock.calls[0][0] as CustomEvent<AgentUpgradeDetail>;
    expect(ev.detail.command).toBe("npm install -g @openai/codex@latest");
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });

  it("claude native → claude install", async () => {
    invokeMock
      .mockResolvedValueOnce("2.1.100")   // fetch_latest_agent_version
      .mockResolvedValueOnce("native");   // detect_claude_install_method
    const { result } = renderHook(() => useAgentLatestVersion("claude", "2.1.0"));
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    await act(async () => { result.current.triggerUpgrade(); });
    await waitFor(() => expect(spy).toHaveBeenCalled());
    const ev = spy.mock.calls[0][0] as CustomEvent<AgentUpgradeDetail>;
    expect(ev.detail.command).toBe("claude install");
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm test agent-upgrade 2>&1 | tail -20`
Expected: FAIL（hook 未创建）

- [ ] **Step 3: 实现 hook**

```typescript
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OPEN_AGENT_UPGRADE_EVENT, type AgentUpgradeDetail } from "./types";

export type UpgradeAgent = "claude" | "codex" | "happy";

const NPM_UPGRADE: Record<UpgradeAgent, string> = {
  claude: "npm install -g @anthropic-ai/claude-code@latest",
  codex: "npm install -g @openai/codex@latest",
  happy: "npm install -g happy-coder@latest",
};

function parseSemver(v: string): [number, number, number] | null {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isOutdated(local: string, latest: string): boolean {
  const a = parseSemver(local);
  const b = parseSemver(latest);
  if (!a || !b) return false; // 非法版本保守判「不过期」
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return true;
    if (a[i] > b[i]) return false;
  }
  return false;
}

export interface AgentLatestState {
  latest: string | null;
  checking: boolean;
  hasUpdate: boolean;
  triggerUpgrade: () => void;
}

export function useAgentLatestVersion(agent: UpgradeAgent, localVersion: string): AgentLatestState {
  const [latest, setLatest] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!localVersion) {
      setLatest(null);
      return;
    }
    const id = ++reqIdRef.current;
    setChecking(true);
    invoke<string>("fetch_latest_agent_version", { agent })
      .then((v) => { if (reqIdRef.current === id) setLatest(v); })
      .catch(() => { if (reqIdRef.current === id) setLatest(null); })
      .finally(() => { if (reqIdRef.current === id) setChecking(false); });
  }, [agent, localVersion]);

  const hasUpdate = !!localVersion && !!latest && isOutdated(localVersion, latest);

  const triggerUpgrade = useCallback(() => {
    const fire = (command: string) =>
      window.dispatchEvent(
        new CustomEvent<AgentUpgradeDetail>(OPEN_AGENT_UPGRADE_EVENT, { detail: { command } }),
      );
    if (agent === "claude") {
      invoke<string>("detect_claude_install_method", {
        settings: undefined,
      })
        .then((method) => fire(method === "native" ? "claude install" : NPM_UPGRADE.claude))
        .catch(() => fire(NPM_UPGRADE.claude));
    } else {
      fire(NPM_UPGRADE[agent]);
    }
  }, [agent]);

  return { latest, checking, hasUpdate, triggerUpgrade };
}
```

> 注意：`detect_claude_install_method` 需要 `settings` 参数。实现时若 hook 无法拿到完整 settings，应由调用方（AgentPathSection 已持有 settings）通过参数传入 hook，或 hook 接收一个 `getSettings` 回调。**实现契约**：claude 升级前必须以真实 settings 调用 `detect_claude_install_method`；`settings: undefined` 仅为占位，实现时替换为真实来源。

- [ ] **Step 4: 运行测试通过**

Run: `pnpm test agent-upgrade 2>&1 | tail -20`
Expected: PASS（5 个测试）

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/useAgentLatestVersion.ts src/test/agent-upgrade.test.tsx
git commit -m "feat(settings): add useAgentLatestVersion hook"
```

> **Task 6 实现补充（settings 传参契约）**：hook 签名应为
> `useAgentLatestVersion(agent, localVersion, opts?: { getSettings?: () => AppSettings })`。
> claude 分支调 `detect_claude_install_method` 时传 `opts.getSettings?.()`（AgentPathSection 持有 settings）。
> 测试中 claude 用例可传 `{ getSettings: () => DEFAULT_APP_SETTINGS }`。上面 Step 3 的 `settings: undefined` 替换为该来源。

---

### Task 7: 前端 — AgentPathSection 版本行接入

**Files:**
- Modify: `src/components/app-settings/AgentPathSection.tsx`
- Modify: `src/styles/`（版本行 className，定位现有 app-settings 相关样式模块追加）

**Interfaces:**
- Consumes: `useAgentLatestVersion`（Task 6）、i18n key（Task 5）、`versions[versionField]`（本地版本，组件已有）
- Produces: 版本行三态 UI

- [ ] **Step 1: 引入 hook 与图标**

在 import 区加：
```tsx
import { ArrowUpCircle } from "lucide-react";
import { useAgentLatestVersion } from "./useAgentLatestVersion";
```

- [ ] **Step 2: 组件内调用 hook（agentKey 即 UpgradeAgent 子集）**

在 `const versionValue = versions[versionField];` 之后加：
```tsx
const { latest, checking, hasUpdate, triggerUpgrade } = useAgentLatestVersion(
  agentKey,
  versionValue,
  { getSettings: () => settings },
);
```

- [ ] **Step 3: 版本行加最新版/升级 UI（在「已安装版本」input 的 fieldStyle 块内 hint 之后）**

替换现有：
```tsx
        <span style={hintStyle}>{t("appSettings.versionsHint")}</span>
```
为：
```tsx
        <span style={hintStyle}>{t("appSettings.versionsHint")}</span>
        {versionValue && (
          <div className="agent-version-latest-row">
            {checking && <span className="agent-version-checking">{t("appSettings.checkingLatest")}</span>}
            {!checking && latest && hasUpdate && (
              <button
                type="button"
                className="agent-version-upgrade-btn"
                onClick={triggerUpgrade}
              >
                <ArrowUpCircle size={13} />
                {t("appSettings.upgradeToVersion").replace("{version}", latest)}
              </button>
            )}
            {!checking && latest && !hasUpdate && (
              <span className="agent-version-uptodate">{t("appSettings.upToDate")}</span>
            )}
          </div>
        )}
```

> 若项目 i18n 支持插值参数（如 `t(key, { version })`），用之替代 `.replace`，与现有插值 key 写法保持一致。

- [ ] **Step 4: styles 追加 className（app-settings 归属样式模块）**

```typescript
// agent 版本行
".agent-version-latest-row": {
  display: "flex",
  alignItems: "center",
  gap: 8,
  marginTop: 4,
},
".agent-version-checking": {
  fontSize: 11,
  color: "var(--text-hint)",
},
".agent-version-uptodate": {
  fontSize: 11,
  color: "var(--success)",
},
".agent-version-upgrade-btn": {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "3px 9px",
  fontSize: 11.5,
  border: "1px solid var(--accent)",
  borderRadius: 6,
  background: "var(--accent-soft, transparent)",
  color: "var(--accent)",
  cursor: "pointer",
},
```

> 具体写入方式随 `src/styles/` 现有约定（若是 CSS-in-JS 字符串则拼进对应模块的字符串；若导出 style 对象则遵循同模式）。定位方式：`grep -rn "spin\|shortcutSwitchTrack" src/styles/` 找到样式聚合处照葫芦画瓢。

- [ ] **Step 5: 类型检查 + lint**

Run: `pnpm build 2>&1 | tail -12 && pnpm lint 2>&1 | tail -8`
Expected: 均通过

- [ ] **Step 6: 提交**

```bash
git add src/components/app-settings/AgentPathSection.tsx src/styles/
git commit -m "feat(settings): show latest version and upgrade button for claude/codex"
```

---

### Task 8: 前端 — HappyPanel 版本行接入 + ProjectPage 事件消费

**Files:**
- Modify: `src/components/app-settings/HappyPanel.tsx`
- Modify: `src/components/ProjectPage.tsx`

**Interfaces:**
- Consumes: `useAgentLatestVersion`（Task 6）、`happy_version`（Task 4）、`OPEN_AGENT_UPGRADE_EVENT` / `AgentUpgradeDetail`（Task 5）、ProjectPage 现有 `shellRef` / `pendingCmdRef` / `setShowShellTerminal`
- Produces: HappyPanel 版本行 UI + ProjectPage 升级命令注入

- [ ] **Step 1: HappyPanel 拉本地版本**

在 `HappyPanel` 的 state 区加 `const [happyVer, setHappyVer] = useState("");`，在 `refresh` 的 `Promise.allSettled` 数组追加 `invoke<string>("happy_version")`，并在解构与结果处理里加：
```tsx
    if (ver.status === "fulfilled") setHappyVer(ver.value);
    else setHappyVer("");
```
（`ver` 为新增的 allSettled 结果项，注意同步更新解构位置）

- [ ] **Step 2: HappyPanel 调 hook + 渲染版本行**

```tsx
import { useAgentLatestVersion } from "./useAgentLatestVersion";
import { ArrowUpCircle } from "lucide-react";
// ...
const { latest, checking, hasUpdate, triggerUpgrade } = useAgentLatestVersion("happy", happyVer);
```
在安装检测卡片（`available` 为真的分支）里，展示 `happyVer` 与升级 UI，复用 Task 7 Step 3 相同的三态结构（`.agent-version-latest-row` 等 className 已在 Task 7 建好，直接复用）。

- [ ] **Step 3: ProjectPage 监听升级事件（类比现有 happy 登录段）**

在 `src/components/ProjectPage.tsx` 现有 `OPEN_HAPPY_LOGIN_EVENT` 监听 useEffect 之后追加：
```tsx
  useEffect(() => {
    const onUpgrade = (e: Event) => {
      const command = (e as CustomEvent<AgentUpgradeDetail>).detail?.command;
      if (!command) return;
      const cmd = command.endsWith("\n") ? command : `${command}\n`;
      if (showShellTerminal && shellRef.current) {
        shellRef.current.sendCommand(cmd);
      } else {
        pendingCmdRef.current = cmd;
        setShowShellTerminal(true);
      }
    };
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, onUpgrade);
    return () => window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, onUpgrade);
  }, [showShellTerminal]);
```
并在 ProjectPage import 区加：
```tsx
import { OPEN_AGENT_UPGRADE_EVENT, type AgentUpgradeDetail } from "./app-settings/types";
```
（若已从该模块 import 其他符号，合并进现有 import 语句）

- [ ] **Step 4: 类型检查 + lint + 全量测试**

Run: `pnpm build 2>&1 | tail -12 && pnpm lint 2>&1 | tail -6 && pnpm test 2>&1 | tail -15`
Expected: 均通过

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/HappyPanel.tsx src/components/ProjectPage.tsx
git commit -m "feat(happy): show latest version and wire upgrade command to shell"
```

---

### Task 9: 集成验证与收尾

**Files:** 无新增（全量验证）

- [ ] **Step 1: 后端全量测试 + 编译**

Run: `cd src-tauri && cargo +stable test 2>&1 | tail -15 && cargo +stable build 2>&1 | tail -5`
Expected: 测试全 PASS，编译通过

- [ ] **Step 2: 前端全量验证**

Run: `pnpm build 2>&1 | tail -10 && pnpm lint 2>&1 | tail -6 && pnpm test 2>&1 | tail -15`
Expected: 均通过

- [ ] **Step 3: 手动验收清单（`pnpm tauri dev` 后逐项确认）**

- [ ] 打开设置 → Claude 面板：显示本地版本、最新版；本地落后时显「升级到 x.y.z」按钮，点击后内嵌 shell 打开并跑对应命令（native→`claude install` / npm→`npm install -g @anthropic-ai/claude-code@latest`）
- [ ] Codex 面板：同上，命令为 `npm install -g @openai/codex@latest`
- [ ] Happy 面板：显示本地版本 + 升级，命令为 `npm install -g happy-coder@latest`
- [ ] 断网时：只显本地版本，无最新版段、无报错弹窗
- [ ] 已是最新时：显绿色「已最新」小标，无升级按钮
- [ ] 暗色 + 亮色主题各看一遍版本行样式

- [ ] **Step 4: 更新 CHANGELOG（若项目有）**

Run: `ls CHANGELOG.md 2>/dev/null && echo has || echo none`
若存在，在未发布区追加一条：`feat(settings): agents 区显示最新版本并支持一键升级`。

- [ ] **Step 5: 收尾提交**

```bash
git add -A
git commit -m "chore(settings): finalize agent version upgrade feature" --allow-empty
```

---

## 自审记录

- **Spec 覆盖**：最新版查询(T2)、native/npm 判定(T3)、happy 版本(T4)、三态 UI(T7/T8)、内嵌 shell 升级(T8)、离线静默(T6 契约+T9 验收)、缓存(T2)、i18n(T5)、测试(T1/T3/T6)——全覆盖。
- **占位扫描**：hook Step3 的 `settings: undefined` 已由 Task 6 补充契约明确替换来源；styles 写法给了定位命令而非硬编码模块名（因样式聚合方式需现场确认），属合理留白非占位。
- **类型一致**：`useAgentLatestVersion` 签名（agent, localVersion, opts）、`AgentLatestState` 字段、`OPEN_AGENT_UPGRADE_EVENT`/`AgentUpgradeDetail` 在 T5/T6/T7/T8 一致。
- **锁行为不锁实现**：版本比对、离线静默、命令映射均以行为契约表述；reqwest/命令注册属既定技术栈事实，保留具体代码。

