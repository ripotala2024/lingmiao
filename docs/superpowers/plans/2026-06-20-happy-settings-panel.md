# Happy 设置面板 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在应用设置对话框 agents 分区新增 Happy 面板，集中管理 happy 的安装检查、登录、daemon 状态与环境变量配置。

**Architecture:** 后端在 `app_settings.rs` 给 `AppSettings` 加两个 URL 字段（注入 happy 子进程的 `extra_env`），在 `happy.rs` 新增 `happy_auth_status` / `happy_auth_logout` 两个命令并改 `resolve_server_url` 优先级；前端新增 `HappyPanel` 挂到设置对话框 agents 分区，登录复用 `open_shell` 并经全局事件跨组件开 shell + 关弹窗。

**Tech Stack:** Rust + Tauri 2（后端命令、`spawn_blocking`），React 19 + TypeScript（前端面板），vitest（前端测试），cargo test（后端测试）。

**参考 spec:** `docs/superpowers/specs/2026-06-20-happy-settings-panel-design.md`

## 文件结构

后端（`src-tauri/src/`）：
- `app_settings.rs` — `AppSettings` 加 `happy_server_url` / `happy_webapp_url`；`Default`、`normalize_settings`、`load_settings_unlocked` 同步；happy 分支注入 `extra_env`。
- `happy.rs` — 新增 `HappyAuthStatus` 结构 + `happy_auth_status` / `happy_auth_logout` 命令；改 `resolve_server_url` 优先读 settings。
- `lib.rs` — invoke_handler 注册两个新命令。

前端（`src/`）：
- `components/app-settings/types.ts` — `NavKey` 加 `"happy"`；`AppSettings` 接口加两字段；新增 `HappyAuthStatus` 接口；新增 `OPEN_HAPPY_LOGIN_EVENT` 常量。
- `components/app-settings/HappyPanel.tsx` — 新建面板组件。
- `components/AppSettingsDialog.tsx` — 注册导航项 + 渲染分支。
- `components/SidebarFooterActions.tsx` — 登录事件触发后关闭设置弹窗。
- `components/ProjectPage.tsx` — 监听登录事件，开 shell 跑 `happy auth login`。
- `i18n.tsx` — `appSettings.happy.*` 中英 key。
- `styles/panels.ts` — happy env 输入行样式（复用 hooksPanel 系列为主）。
- `test/happy-panel.test.tsx` — 前端测试。

---

## Task 1: 后端 — AppSettings 加两个 URL 字段

**Files:**
- Modify: `src-tauri/src/app_settings.rs`（`AppSettings` struct ~45-61、`Default` ~63-75、`normalize_settings` ~319-333、`load_settings_unlocked` 的初始化块 ~342-350）

- [ ] **Step 1: 写失败测试**

在 `app_settings.rs` 末尾 `#[cfg(test)] mod tests` 中（若无则新建）加：

```rust
#[test]
fn normalize_keeps_happy_urls_trimmed() {
    let s = AppSettings {
        happy_server_url: "  https://my.server  ".to_string(),
        happy_webapp_url: "  ".to_string(),
        ..AppSettings::default()
    };
    let n = normalize_settings(s);
    assert_eq!(n.happy_server_url, "https://my.server");
    assert_eq!(n.happy_webapp_url, ""); // 纯空白 → 空串
}
```

- [ ] **Step 2: 运行测试，确认编译失败**

Run: `cd src-tauri && cargo +stable test normalize_keeps_happy_urls_trimmed`
Expected: 编译失败（`AppSettings` 无 `happy_server_url` 字段）。

- [ ] **Step 3: 加字段到 struct 与 Default**

`AppSettings` struct 末尾（`claude_fable5_mode` 之后）加：

```rust
    #[serde(default)]
    pub happy_server_url: String,
    #[serde(default)]
    pub happy_webapp_url: String,
```

`impl Default for AppSettings` 的 `Self { ... }` 末尾加：

```rust
            happy_server_url: String::new(),
            happy_webapp_url: String::new(),
```

- [ ] **Step 4: normalize_settings 与初始化块同步**

`normalize_settings` 返回的 `AppSettings { ... }` 末尾加：

```rust
        happy_server_url: settings.happy_server_url.trim().to_string(),
        happy_webapp_url: settings.happy_webapp_url.trim().to_string(),
```

`load_settings_unlocked` 中 `normalize_settings(AppSettings { ... })` 初始化块末尾加：

```rust
            happy_server_url: String::new(),
            happy_webapp_url: String::new(),
```

- [ ] **Step 5: 运行测试，确认通过**

Run: `cd src-tauri && cargo +stable test normalize_keeps_happy_urls_trimmed`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/app_settings.rs
git commit -m "feat(happy): AppSettings 增 happy_server_url/webapp_url 字段"
```

---

## Task 2: 后端 — happy 分支注入 extra_env

**Files:**
- Modify: `src-tauri/src/app_settings.rs`（`get_agent_launch_spec_from_settings` ~315-317，需改为按 agent 追加 happy env）

说明：现有 `get_agent_launch_spec_from_settings` 仅转调 `resolve_agent_launch_spec_from_path`。happy 的 URL 不属于路径解析，单独在此追加，spawn/resume 两路（pty.rs 685/946 的 `extra_env` 循环）自动带上。

- [ ] **Step 1: 写失败测试**

`app_settings.rs` 测试模块加：

```rust
#[test]
fn happy_launch_spec_injects_nonempty_urls() {
    let s = AppSettings {
        happy_server_url: "https://srv".to_string(),
        happy_webapp_url: "".to_string(),
        ..AppSettings::default()
    };
    let spec = get_agent_launch_spec_from_settings(&s, "happy");
    assert!(spec
        .extra_env
        .iter()
        .any(|(k, v)| k == "HAPPY_SERVER_URL" && v == "https://srv"));
    // 空串不注入
    assert!(!spec.extra_env.iter().any(|(k, _)| k == "HAPPY_WEBAPP_URL"));
}
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `cd src-tauri && cargo +stable test happy_launch_spec_injects_nonempty_urls`
Expected: FAIL（extra_env 为空，断言不通过）。

- [ ] **Step 3: 改 get_agent_launch_spec_from_settings**

```rust
fn get_agent_launch_spec_from_settings(settings: &AppSettings, agent: &str) -> AgentLaunchSpec {
    let mut spec =
        resolve_agent_launch_spec_from_path(agent, &get_agent_configured_path(settings, agent));
    if agent == "happy" {
        if !settings.happy_server_url.is_empty() {
            spec.extra_env
                .push(("HAPPY_SERVER_URL".to_string(), settings.happy_server_url.clone()));
        }
        if !settings.happy_webapp_url.is_empty() {
            spec.extra_env
                .push(("HAPPY_WEBAPP_URL".to_string(), settings.happy_webapp_url.clone()));
        }
    }
    spec
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `cd src-tauri && cargo +stable test happy_launch_spec_injects_nonempty_urls`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/app_settings.rs
git commit -m "feat(happy): spawn happy 时注入配置的 SERVER/WEBAPP URL"
```

---

## Task 3: 后端 — resolve_server_url 优先读 settings

**Files:**
- Modify: `src-tauri/src/happy.rs`（`resolve_server_url` ~245-253，`HAPPY_DEFAULT_SERVER_URL` ~16）

目标优先级：settings.happy_server_url 非空 → shell env `HAPPY_SERVER_URL` 非空 → 默认。把可测的取值逻辑抽成纯函数 `pick_server_url(settings_url, env_url)`，便于单测。

- [ ] **Step 1: 写失败测试**

`happy.rs` 的 `#[cfg(test)] mod tests` 中加：

```rust
#[test]
fn server_url_prefers_settings_then_env_then_default() {
    assert_eq!(pick_server_url("https://s", "https://e"), "https://s");
    assert_eq!(pick_server_url("", "https://e"), "https://e");
    assert_eq!(pick_server_url("", ""), HAPPY_DEFAULT_SERVER_URL);
}
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `cd src-tauri && cargo +stable test server_url_prefers_settings`
Expected: FAIL（`pick_server_url` 未定义）。

- [ ] **Step 3: 抽纯函数并改 resolve_server_url**

替换 `resolve_server_url`：

```rust
/// 取值优先级：settings 非空 → shell env 非空 → 默认。纯函数便于单测。
fn pick_server_url(settings_url: &str, env_url: &str) -> String {
    if !settings_url.trim().is_empty() {
        return settings_url.trim().to_string();
    }
    if !env_url.trim().is_empty() {
        return env_url.trim().to_string();
    }
    HAPPY_DEFAULT_SERVER_URL.to_string()
}

/// serverUrl：settings 优先于 shell 环境，最后回退官方地址。
fn resolve_server_url() -> String {
    let settings_url = crate::app_settings::load_settings_internal().happy_server_url;
    let env_url = crate::platform::login_shell_env()
        .iter()
        .find(|(k, _)| k == "HAPPY_SERVER_URL")
        .map(|(_, v)| v.clone())
        .unwrap_or_default();
    pick_server_url(&settings_url, &env_url)
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `cd src-tauri && cargo +stable test server_url_prefers_settings`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "feat(happy): resolve_server_url 优先读 settings 配置"
```

---

## Task 4: 后端 — happy_auth_status 命令 + 输出解析

**Files:**
- Modify: `src-tauri/src/happy.rs`（新增 `HappyAuthStatus` 结构、`parse_auth_status` 纯函数、`happy_auth_status` 命令）

`happy auth status` 已登录时输出（实测）：
```
✓ Already authenticated
  Machine ID: 40da70d3-afc4-4254-8906-576897339fda
  Host: SiriusdeMacBook-Pro.local
```
未登录时不含 "Machine ID"。解析逻辑：含 "Machine ID:" 即视为已登录，并抽取 machine_id / host；否则 logged_in=false。容错：拿不到字段降级为 None，不报错。

- [ ] **Step 1: 写失败测试**

`happy.rs` 测试模块加：

```rust
#[test]
fn parse_auth_status_logged_in() {
    let out = "✓ Already authenticated\n  Machine ID: mid-123\n  Host: my-host.local\n";
    let s = parse_auth_status(out);
    assert!(s.logged_in);
    assert_eq!(s.machine_id.as_deref(), Some("mid-123"));
    assert_eq!(s.host.as_deref(), Some("my-host.local"));
}

#[test]
fn parse_auth_status_logged_out() {
    let s = parse_auth_status("Not authenticated. Run 'happy auth login'.\n");
    assert!(!s.logged_in);
    assert!(s.machine_id.is_none());
}
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `cd src-tauri && cargo +stable test parse_auth_status`
Expected: FAIL（`parse_auth_status` / `HappyAuthStatus` 未定义）。

- [ ] **Step 3: 实现结构、解析函数与命令**

`happy.rs` 加（放在 `HappySession` 结构附近）：

```rust
#[derive(Debug, Serialize, PartialEq)]
pub struct HappyAuthStatus {
    pub logged_in: bool,
    pub machine_id: Option<String>,
    pub host: Option<String>,
}

/// 解析 `happy auth status` 输出：含 "Machine ID:" 即已登录。容错抽字段。
fn parse_auth_status(output: &str) -> HappyAuthStatus {
    let field = |label: &str| -> Option<String> {
        output.lines().find_map(|line| {
            let trimmed = line.trim();
            trimmed
                .strip_prefix(label)
                .map(|rest| rest.trim().to_string())
                .filter(|v| !v.is_empty())
        })
    };
    let machine_id = field("Machine ID:");
    HappyAuthStatus {
        logged_in: machine_id.is_some(),
        host: field("Host:"),
        machine_id,
    }
}

#[tauri::command]
pub async fn happy_auth_status() -> Result<HappyAuthStatus, String> {
    tokio::task::spawn_blocking(|| {
        let happy = crate::platform::detect_path("happy");
        if happy.is_empty() {
            return HappyAuthStatus { logged_in: false, machine_id: None, host: None };
        }
        let out = std::process::Command::new(&happy)
            .args(["auth", "status"])
            .env("PATH", crate::platform::login_shell_path())
            .output();
        match out {
            Ok(o) => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&o.stdout),
                    String::from_utf8_lossy(&o.stderr)
                );
                parse_auth_status(&text)
            }
            Err(_) => HappyAuthStatus { logged_in: false, machine_id: None, host: None },
        }
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `cd src-tauri && cargo +stable test parse_auth_status`
Expected: PASS（两个用例）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "feat(happy): 新增 happy_auth_status 命令与输出解析"
```

---

## Task 5: 后端 — happy_auth_logout 命令 + 注册

**Files:**
- Modify: `src-tauri/src/happy.rs`（新增 `happy_auth_logout`）
- Modify: `src-tauri/src/lib.rs`（invoke_handler 注册 ~220-224 区）

logout 无需解析输出，跑成功即可。`happy auth logout` 会自行停 daemon。

- [ ] **Step 1: 实现 happy_auth_logout**

`happy.rs` 加：

```rust
#[tauri::command]
pub async fn happy_auth_logout() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        let happy = crate::platform::detect_path("happy");
        if happy.is_empty() {
            return Err("happy 未安装".to_string());
        }
        let status = std::process::Command::new(&happy)
            .args(["auth", "logout"])
            .env("PATH", crate::platform::login_shell_path())
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("happy auth logout 失败".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 2: 注册到 invoke_handler**

`lib.rs` 的 `happy::happy_stop_session,` 行后加：

```rust
            happy::happy_auth_status,
            happy::happy_auth_logout,
```

- [ ] **Step 3: 编译验证**

Run: `cd src-tauri && cargo +stable build`
Expected: 编译通过，无警告关于未注册命令。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/happy.rs src-tauri/src/lib.rs
git commit -m "feat(happy): 新增 happy_auth_logout 命令并注册"
```

---

## Task 6: 前端 — types.ts 扩展（NavKey / AppSettings / HappyAuthStatus / 事件常量）

**Files:**
- Modify: `src/components/app-settings/types.ts`（`NavKey` ~4-18、`AppSettings` ~38-46、事件常量 ~73-75）

- [ ] **Step 1: NavKey 加 happy**

`NavKey` 联合类型加一项（放在 `"codex"` 后）：

```typescript
  | "happy"
```

- [ ] **Step 2: AppSettings 接口加两字段**

`AppSettings` 接口末尾（`claude_fable5_mode` 后）加：

```typescript
  happy_server_url: string;
  happy_webapp_url: string;
```

- [ ] **Step 3: 新增 HappyAuthStatus 接口与登录事件常量**

`types.ts` 末尾加：

```typescript
export interface HappyAuthStatus {
  logged_in: boolean;
  machine_id: string | null;
  host: string | null;
}

/** HappyPanel 请求开 shell 跑 happy 登录；detail.force 决定是否带 --force。 */
export const OPEN_HAPPY_LOGIN_EVENT = "lingmiao:open-happy-login";
```

- [ ] **Step 4: 类型检查**

Run: `pnpm exec tsc --noEmit`
Expected: 仅因 HappyPanel 尚未创建而无新增 AppSettings 相关报错（types 自洽）。

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/types.ts
git commit -m "feat(happy): 前端类型加 happy 设置字段与登录事件"
```

---

## Task 7: 前端 — i18n 文案

**Files:**
- Modify: `src/i18n.tsx`（英文块与中文块各加一组 `appSettings.happy.*`）

注意 i18n.tsx 是单文件中英双块。英文块与中文块都要加同名 key，否则缺翻译。

- [ ] **Step 1: 英文块加 key**

在英文块（含 `"appSettings.hooks": "Hook Integration"` 的对象）内加：

```typescript
    "appSettings.happy": "Happy",
    "appSettings.happy.description": "Check Happy installation, login, daemon, and configure environment variables.",
    "appSettings.happy.installed": "Happy is installed: {path}",
    "appSettings.happy.notInstalled": "Happy not found. See https://happy.engineering to install.",
    "appSettings.happy.loggedIn": "Logged in",
    "appSettings.happy.loggedOut": "Not logged in",
    "appSettings.happy.machineId": "Machine ID: {id}",
    "appSettings.happy.host": "Host: {host}",
    "appSettings.happy.login": "Log in",
    "appSettings.happy.relogin": "Re-authenticate",
    "appSettings.happy.logout": "Log out",
    "appSettings.happy.logoutConfirm": "Log out of Happy? This clears local credentials and stops the daemon.",
    "appSettings.happy.daemonRunning": "Daemon running (port {port})",
    "appSettings.happy.daemonStopped": "Daemon stopped",
    "appSettings.happy.startDaemon": "Start daemon",
    "appSettings.happy.refresh": "Refresh",
    "appSettings.happy.serverUrl": "HAPPY_SERVER_URL",
    "appSettings.happy.webappUrl": "HAPPY_WEBAPP_URL",
    "appSettings.happy.urlPlaceholder": "Leave empty for default",
    "appSettings.happy.save": "Save",
    "appSettings.happy.saved": "Saved",
```

- [ ] **Step 2: 中文块加同名 key**

在中文块（含 `"appSettings.hooks": "Hook 集成"` 的对象）内加：

```typescript
    "appSettings.happy": "Happy",
    "appSettings.happy.description": "检查 Happy 安装、登录、daemon 状态，并配置环境变量。",
    "appSettings.happy.installed": "Happy 已安装：{path}",
    "appSettings.happy.notInstalled": "未找到 Happy。安装指引见 https://happy.engineering",
    "appSettings.happy.loggedIn": "已登录",
    "appSettings.happy.loggedOut": "未登录",
    "appSettings.happy.machineId": "Machine ID：{id}",
    "appSettings.happy.host": "主机：{host}",
    "appSettings.happy.login": "登录",
    "appSettings.happy.relogin": "重新登录",
    "appSettings.happy.logout": "登出",
    "appSettings.happy.logoutConfirm": "确定登出 Happy？将清除本地凭据并停止 daemon。",
    "appSettings.happy.daemonRunning": "Daemon 运行中（端口 {port}）",
    "appSettings.happy.daemonStopped": "Daemon 未运行",
    "appSettings.happy.startDaemon": "启动 daemon",
    "appSettings.happy.refresh": "刷新",
    "appSettings.happy.serverUrl": "HAPPY_SERVER_URL",
    "appSettings.happy.webappUrl": "HAPPY_WEBAPP_URL",
    "appSettings.happy.urlPlaceholder": "留空则使用默认值",
    "appSettings.happy.save": "保存",
    "appSettings.happy.saved": "已保存",
```

- [ ] **Step 3: 类型检查**

Run: `pnpm exec tsc --noEmit`
Expected: PASS（i18n 仍自洽）。

- [ ] **Step 4: 提交**

```bash
git add src/i18n.tsx
git commit -m "feat(happy): 设置面板 i18n 文案（中英）"
```

---

## Task 8: 前端 — happy env 输入行样式

**Files:**
- Modify: `src/styles/panels.ts`（在 hooksPanel 样式块附近追加 happy 专用键）

复用 hooksPanel 系列为主，仅 env 输入行需新样式。

- [ ] **Step 1: 加样式键**

`panels.ts` 中 hooksPanel 系列定义之后加（与现有键同级，注意对象命名空间——按文件现有写法追加键值）：

```typescript
  happyEnvRow: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 4,
    marginTop: 8,
  },
  happyEnvLabel: {
    fontSize: 11,
    fontWeight: 600,
    color: "var(--text-secondary)",
    fontFamily: "var(--font-mono, monospace)",
  },
  happyEnvInput: {
    padding: "6px 8px",
    fontSize: 12,
    border: "1px solid var(--border)",
    borderRadius: 4,
    background: "var(--bg-input, var(--bg-secondary))",
    color: "var(--text-primary)",
    outline: "none",
  },
  happySavedHint: {
    fontSize: 11,
    color: "var(--accent-success, #2ea043)",
    marginLeft: 8,
  },
```

- [ ] **Step 2: 类型检查**

Run: `pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add src/styles/panels.ts
git commit -m "feat(happy): 设置面板 env 输入行样式"
```

---

## Task 9: 前端 — HappyPanel 组件 + 测试

**Files:**
- Create: `src/components/app-settings/HappyPanel.tsx`
- Create: `src/test/happy-panel.test.tsx`

行为契约（锁行为）：
- 挂载时并发查 `happy_available` / `happy_auth_status` / `happy_daemon_status`，并从 `load_app_settings` 读两个 URL 填充输入框。
- 未安装：显示 notInstalled，登录/daemon/保存按钮 disabled。
- 已登录：显示 machine_id / host；未登录：显示 loggedOut。
- daemon 有端口：显示 daemonRunning(port)；否则 daemonStopped + 启动按钮。
- 「登录」/「重新登录」：派发 `OPEN_HAPPY_LOGIN_EVENT`（detail.force 区分），不直接调后端。
- 「登出」：`window.confirm` 通过后调 `happy_auth_logout`，再 refresh。
- 「保存」：读当前 settings，合并两个 URL 后 `save_app_settings`，显示 saved 提示。

- [ ] **Step 1: 写失败测试**

`src/test/happy-panel.test.tsx`：

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappyPanel } from "../components/app-settings/HappyPanel";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

function wireInvoke(opts: {
  available?: boolean;
  loggedIn?: boolean;
  port?: number | null;
  serverUrl?: string;
  webappUrl?: string;
}) {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "happy_available":
        return Promise.resolve(opts.available ?? true);
      case "happy_auth_status":
        return Promise.resolve({
          logged_in: opts.loggedIn ?? true,
          machine_id: opts.loggedIn === false ? null : "mid-1",
          host: opts.loggedIn === false ? null : "host-1",
        });
      case "happy_daemon_status":
        return Promise.resolve(opts.port ?? null);
      case "load_app_settings":
        return Promise.resolve({
          happy_server_url: opts.serverUrl ?? "",
          happy_webapp_url: opts.webappUrl ?? "",
        });
      case "save_app_settings":
        return Promise.resolve();
      case "happy_auth_logout":
        return Promise.resolve();
      default:
        return Promise.resolve();
    }
  });
}

describe("HappyPanel", () => {
  beforeEach(() => invokeMock.mockReset());

  it("已安装且已登录时展示登录信息", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.loggedIn/)).toBeTruthy());
    expect(screen.getByText(/appSettings\.happy\.daemonRunning/)).toBeTruthy();
  });

  it("未安装时禁用保存按钮", async () => {
    wireInvoke({ available: false });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.notInstalled/)).toBeTruthy());
    const save = screen.getByText(/appSettings\.happy\.save/).closest("button")!;
    expect(save.disabled).toBe(true);
  });

  it("登录按钮派发 OPEN_HAPPY_LOGIN_EVENT", async () => {
    wireInvoke({ available: true, loggedIn: false });
    const spy = vi.fn();
    window.addEventListener("lingmiao:open-happy-login", spy);
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.login/)).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.login/).closest("button")!);
    expect(spy).toHaveBeenCalledTimes(1);
    window.removeEventListener("lingmiao:open-happy-login", spy);
  });

  it("保存写入两个 URL", async () => {
    wireInvoke({ available: true, loggedIn: true, serverUrl: "https://s" });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByDisplayValue("https://s")).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.save/).closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "save_app_settings",
        expect.objectContaining({
          settings: expect.objectContaining({ happy_server_url: "https://s" }),
        }),
      ),
    );
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm test happy-panel`
Expected: FAIL（HappyPanel 模块不存在）。

- [ ] **Step 3: 实现 HappyPanel**

`src/components/app-settings/HappyPanel.tsx`：

```typescript
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CheckCircle2, XCircle, RefreshCw } from "lucide-react";
import { useI18n } from "../../i18n";
import s from "../../styles";
import type { AppSettings, HappyAuthStatus } from "./types";
import { OPEN_HAPPY_LOGIN_EVENT } from "./types";

function StatusIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
  ) : (
    <XCircle size={14} color="var(--text-hint)" />
  );
}

export function HappyPanel() {
  const { t } = useI18n();
  const [available, setAvailable] = useState(true);
  const [path, setPath] = useState("");
  const [auth, setAuth] = useState<HappyAuthStatus | null>(null);
  const [daemonPort, setDaemonPort] = useState<number | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [webappUrl, setWebappUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const refresh = useCallback(async () => {
    const [avail, status, port, settings] = await Promise.allSettled([
      invoke<boolean | string>("happy_available"),
      invoke<HappyAuthStatus>("happy_auth_status"),
      invoke<number | null>("happy_daemon_status"),
      invoke<AppSettings>("load_app_settings"),
    ]);
    if (avail.status === "fulfilled") {
      // happy_available 返回 bool；某些版本可能回 path 字符串，统一转布尔
      setAvailable(!!avail.value);
      setPath(typeof avail.value === "string" ? avail.value : "");
    }
    if (status.status === "fulfilled") setAuth(status.value);
    setDaemonPort(port.status === "fulfilled" ? port.value : null);
    if (settings.status === "fulfilled") {
      setServerUrl(settings.value.happy_server_url ?? "");
      setWebappUrl(settings.value.happy_webapp_url ?? "");
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const triggerLogin = (force: boolean) => {
    window.dispatchEvent(new CustomEvent(OPEN_HAPPY_LOGIN_EVENT, { detail: { force } }));
  };

  const logout = useCallback(async () => {
    if (!window.confirm(t("appSettings.happy.logoutConfirm"))) return;
    setBusy(true);
    try {
      await invoke("happy_auth_logout");
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [refresh, t]);

  const startDaemon = useCallback(async () => {
    setBusy(true);
    try {
      const port = await invoke<number>("happy_daemon_ensure");
      setDaemonPort(port);
    } catch {
      setDaemonPort(null);
    } finally {
      setBusy(false);
    }
  }, []);

  const save = useCallback(async () => {
    setBusy(true);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, happy_server_url: serverUrl.trim(), happy_webapp_url: webappUrl.trim() },
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setBusy(false);
    }
  }, [serverUrl, webappUrl]);

  const loggedIn = !!auth?.logged_in;
  const disabled = busy || !available;

  return (
    <div style={s.hooksPanelBody}>
      <div>
        <label style={s.hooksPanelLabel}>{t("appSettings.happy")}</label>
        <p style={s.hooksPanelHint}>{t("appSettings.happy.description")}</p>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={available} />
          <span>
            {available
              ? t("appSettings.happy.installed", { path: path || "happy" })
              : t("appSettings.happy.notInstalled")}
          </span>
        </div>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={loggedIn} />
          <span>{loggedIn ? t("appSettings.happy.loggedIn") : t("appSettings.happy.loggedOut")}</span>
        </div>
        {loggedIn && auth?.machine_id ? (
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span>{t("appSettings.happy.machineId", { id: auth.machine_id })}</span>
          </div>
        ) : null}
        {loggedIn && auth?.host ? (
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span>{t("appSettings.happy.host", { host: auth.host })}</span>
          </div>
        ) : null}
        <div style={s.hooksPanelActions}>
          <button
            style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
            disabled={disabled}
            onClick={() => triggerLogin(false)}
          >
            {loggedIn ? t("appSettings.happy.relogin") : t("appSettings.happy.login")}
          </button>
          <button
            style={
              disabled || !loggedIn
                ? { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled }
                : s.hooksPanelDangerBtn
            }
            disabled={disabled || !loggedIn}
            onClick={logout}
          >
            {t("appSettings.happy.logout")}
          </button>
        </div>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={daemonPort != null} />
          <span>
            {daemonPort != null
              ? t("appSettings.happy.daemonRunning", { port: daemonPort })
              : t("appSettings.happy.daemonStopped")}
          </span>
        </div>
        <div style={s.hooksPanelActions}>
          <button
            style={
              disabled || daemonPort != null
                ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
                : s.hooksPanelPrimaryBtn
            }
            disabled={disabled || daemonPort != null}
            onClick={startDaemon}
          >
            {t("appSettings.happy.startDaemon")}
          </button>
          <button style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={refresh}>
            <RefreshCw size={12} />
            {t("appSettings.happy.refresh")}
          </button>
        </div>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.happyEnvRow}>
          <label style={s.happyEnvLabel}>{t("appSettings.happy.serverUrl")}</label>
          <input
            style={s.happyEnvInput}
            value={serverUrl}
            placeholder={t("appSettings.happy.urlPlaceholder")}
            onChange={(e) => setServerUrl(e.target.value)}
          />
        </div>
        <div style={s.happyEnvRow}>
          <label style={s.happyEnvLabel}>{t("appSettings.happy.webappUrl")}</label>
          <input
            style={s.happyEnvInput}
            value={webappUrl}
            placeholder={t("appSettings.happy.urlPlaceholder")}
            onChange={(e) => setWebappUrl(e.target.value)}
          />
        </div>
        <div style={s.hooksPanelActions}>
          <button
            style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
            disabled={disabled}
            onClick={save}
          >
            {t("appSettings.happy.save")}
          </button>
          {saved ? <span style={s.happySavedHint}>{t("appSettings.happy.saved")}</span> : null}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm test happy-panel`
Expected: PASS（4 个用例）。

- [ ] **Step 5: 提交**

```bash
git add src/components/app-settings/HappyPanel.tsx src/test/happy-panel.test.tsx
git commit -m "feat(happy): HappyPanel 组件与测试"
```

---

## Task 10: 前端 — 注册导航项与渲染分支

**Files:**
- Modify: `src/components/AppSettingsDialog.tsx`（import ~22-33、`NAV_ITEMS` ~36-63、渲染分支 ~227-235）

- [ ] **Step 1: import HappyPanel 与 logo**

`AppSettingsDialog.tsx` 顶部 import 区加：

```typescript
import { HappyPanel } from "./app-settings/HappyPanel";
import happyLogo from "../assets/happy.svg";
```

- [ ] **Step 2: NAV_ITEMS 加 happy 项**

在 codex 项（`{ key: "codex", ... }`）之后插入：

```typescript
  { key: "happy", labelKey: "appSettings.happy", section: "agents", logo: happyLogo },
```

- [ ] **Step 3: 加渲染分支**

在 `activeNav === "skills" ? (...)` 之前（或任一 lingmiao 分支前），加：

```typescript
          ) : activeNav === "happy" ? (
            <HappyPanel key="happy" />
```

- [ ] **Step 4: 类型检查 + 构建**

Run: `pnpm build`
Expected: tsc 通过，vite 打包成功。

- [ ] **Step 5: 提交**

```bash
git add src/components/AppSettingsDialog.tsx
git commit -m "feat(happy): 设置对话框注册 Happy 面板"
```

---

## Task 11: 前端 — 登录事件跨组件接线（开 shell + 关弹窗）

**Files:**
- Modify: `src/components/SidebarFooterActions.tsx`（监听事件关闭设置弹窗 ~48-52）
- Modify: `src/components/ProjectPage.tsx`（监听事件开 shell 跑登录命令；复用 `pendingCmdRef` / `showShellTerminal` ~179-267）

设计：HappyPanel 派发 `OPEN_HAPPY_LOGIN_EVENT` → SidebarFooterActions 收到后关设置弹窗；ProjectPage 收到后把 `happy auth login [--force]` 命令送进 shell（复用 make target 已有的 pending 机制）。

- [ ] **Step 1: SidebarFooterActions 监听事件关弹窗**

替换原 import 行为：

```typescript
import { OPEN_APP_SETTINGS_EVENT, OPEN_HAPPY_LOGIN_EVENT } from "./app-settings/types";
```

在现有监听 OPEN_APP_SETTINGS_EVENT 的 `useEffect` 之后加：

```typescript
  useEffect(() => {
    const close = () => setShowAppSettings(false);
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, close);
    return () => window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, close);
  }, []);
```

- [ ] **Step 2: ProjectPage 监听事件开 shell 跑登录**

import 区加：

```typescript
import { OPEN_HAPPY_LOGIN_EVENT } from "./app-settings/types";
```

在 `handleShellReady` 定义附近加 effect（复用已存在的 `pendingCmdRef` / `setShowShellTerminal` / `shellRef`）：

```typescript
  useEffect(() => {
    const onLogin = (e: Event) => {
      const force = (e as CustomEvent<{ force?: boolean }>).detail?.force;
      const cmd = force ? "happy auth login --force\n" : "happy auth login\n";
      if (showShellTerminal && shellRef.current) {
        shellRef.current.sendCommand(cmd);
      } else {
        pendingCmdRef.current = cmd;
        setShowShellTerminal(true);
      }
    };
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, onLogin);
    return () => window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, onLogin);
  }, [showShellTerminal]);
```

- [ ] **Step 3: 构建验证**

Run: `pnpm build`
Expected: PASS。

- [ ] **Step 4: 手动验证接线（GUI）**

`pnpm tauri dev`，打开设置 → Happy → 点登录：预期设置弹窗关闭、底部 shell 终端打开并自动输入 `happy auth login`。

- [ ] **Step 5: 提交**

```bash
git add src/components/SidebarFooterActions.tsx src/components/ProjectPage.tsx
git commit -m "feat(happy): 登录复用内嵌 shell 并自动关设置弹窗"
```

---

## Task 12: 全量回归与文档

**Files:**
- Modify: `AGENTS.md`（happy 模块说明补充设置面板，可选）

- [x] **Step 1: 后端全量测试**

Run: `cd src-tauri && cargo +stable test`
Expected: 全绿，含 Task 1-4 新增用例。
结果：161 通过（157 lib + 4 config_upload），0 失败。clippy 无 happy 新代码告警。

- [x] **Step 2: 前端测试 + 构建**

Run: `pnpm test && pnpm build`
Expected: 全绿（含 happy-panel 4 用例），构建成功。
结果：79 通过（12 文件，含 happy-panel 5 用例），`pnpm build` 成功（仅既有 chunk 体积告警）。

- [x] **Step 3: lint**

Run: `pnpm lint`
Expected: 无新增错误。
结果：0 errors（16 个既有 warning 集中在 encrypt-config.ts，与 happy 无关）。tsc --noEmit 全程零错误。

- [ ] **Step 4: 三端自测（GUI）** — 待人工

`pnpm tauri dev` 验证：安装状态正确；登录态与 `happy auth status` 一致；daemon 启动按钮生效；两个 URL 保存后重开设置仍在；配置 SERVER_URL 后会话面板连对应 backend。

- [x] **Step 5: 更新 AGENTS.md**

happy 模块描述补一句：设置面板 agents 分区新增 Happy 面板（安装/登录/daemon/env）。

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "docs(happy): AGENTS.md 补充设置面板说明"
```

---

## 完成标准

- 设置对话框 agents 分区出现 Happy 面板，四卡片功能均可用。
- 配置的 `HAPPY_SERVER_URL` 同时影响 happy 子进程与 nezha 列会话的 backend。
- `HAPPY_WEBAPP_URL` 注入 happy 子进程。
- 登录复用内嵌 shell，登出有二次确认。
- `cargo +stable test` / `pnpm test` / `pnpm build` / `pnpm lint` 全绿。
