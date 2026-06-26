# Happy 设置面板 daemon 三态控制与环境变量默认值 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 happy daemon 启动失败，补全 daemon 启动/关闭/重启三态控制，并将环境变量默认值改为 nexus 且主动补配、在 UI 显示实际生效值。

**Architecture:** 后端 `happy.rs` 新增 daemon stop/restart 命令与 URL resolve 函数，所有 happy 进程 spawn 统一携带 `PATH` 与 resolve 后的 server/webapp env；`app_settings.rs` 注入逻辑改为始终注入 resolve 值；前端 `HappyPanel.tsx` daemon 卡片按状态切换按钮，URL 输入框 placeholder 显示生效值。

**Tech Stack:** Rust + Tauri 2（后端），React 19 + TypeScript（前端），cargo +stable（后端测试），Vitest（前端测试）。

## Global Constraints

- 后端测试命令一律 `cargo +stable test`（默认 nightly 会因 pathfinder_simd 报错）。
- 内置默认 server URL：`https://happy-api.nexus.lingmiaoai.com`（精确值，verbatim）。
- 内置默认 webapp URL：`https://happy.nexus.lingmiaoai.com`（精确值，verbatim）。
- URL resolve 优先级链：`settings 非空 → shell env 非空 → nexus 内置默认`。
- 所有 happy 进程 spawn 必须携带 `.env("PATH", crate::platform::login_shell_path())`。
- 新增 Tauri 命令必须在 `lib.rs` 的 `invoke_handler!` 列表注册。
- 阻塞操作（进程 spawn、文件 I/O）必须包 `tokio::task::spawn_blocking`。
- i18n 文案 en + zh 两套对称新增。
- 无数据 schema 变更，无新依赖。

## File Structure

- `src-tauri/src/happy.rs` — 改默认常量、新增 webapp resolve、抽 `pick_url`、新增 daemon stop/restart 与 effective_urls 命令、修 ensure 的 PATH + env 注入。
- `src-tauri/src/app_settings.rs` — `get_agent_launch_spec_from_settings` 注入逻辑改为始终注入 resolve 值。
- `src-tauri/src/lib.rs` — 注册 3 个新命令。
- `src/components/app-settings/types.ts` — 新增 `HappyEffectiveUrls` 类型。
- `src/components/app-settings/HappyPanel.tsx` — daemon 三态按钮 + placeholder 显示生效值。
- `src/i18n.tsx` — 新增 stopDaemon / restartDaemon 文案。

---

## Task 1: 默认 URL 改 nexus + 通用 pick_url + webapp resolve

**Files:**
- Modify: `src-tauri/src/happy.rs:16`（默认常量）、`:319-339`（pick/resolve 函数）、`:599-603`（受影响单测）

**Interfaces:**
- Produces:
  - `const HAPPY_DEFAULT_SERVER_URL: &str = "https://happy-api.nexus.lingmiaoai.com"`
  - `const HAPPY_DEFAULT_WEBAPP_URL: &str = "https://happy.nexus.lingmiaoai.com"`
  - `pub fn resolve_server_url() -> String`（改为 pub）
  - `pub fn resolve_webapp_url() -> String`（新增，读 `HAPPY_WEBAPP_URL` shell env + settings.happy_webapp_url）
  - `fn pick_url(settings_url: &str, env_url: &str, default_url: &str) -> String`（通用优先级）

- [ ] **Step 1: 改默认常量为 nexus 并新增 webapp 默认常量**

`happy.rs:16` 替换：

```rust
/// happy CLI 缺省 backend 地址（nexus 自建）。
const HAPPY_DEFAULT_SERVER_URL: &str = "https://happy-api.nexus.lingmiaoai.com";
/// happy webapp 缺省地址（nexus 自建）。
const HAPPY_DEFAULT_WEBAPP_URL: &str = "https://happy.nexus.lingmiaoai.com";
```

- [ ] **Step 2: 抽通用 pick_url，改造 resolve_server_url 为 pub，新增 resolve_webapp_url**

`happy.rs` 替换原 `pick_server_url`（L320-328）与 `resolve_server_url`（L331-339）整段为：

```rust
/// 取值优先级：settings 非空 → shell env 非空 → 默认。纯函数便于单测。
fn pick_url(settings_url: &str, env_url: &str, default_url: &str) -> String {
    if !settings_url.trim().is_empty() {
        return settings_url.trim().to_string();
    }
    if !env_url.trim().is_empty() {
        return env_url.trim().to_string();
    }
    default_url.to_string()
}

fn shell_env_value(key: &str) -> String {
    crate::platform::login_shell_env()
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

/// serverUrl：settings 优先于 shell 环境，最后回退 nexus 默认。
pub fn resolve_server_url() -> String {
    let settings_url = crate::app_settings::load_settings_internal().happy_server_url;
    pick_url(&settings_url, &shell_env_value("HAPPY_SERVER_URL"), HAPPY_DEFAULT_SERVER_URL)
}

/// webappUrl：settings 优先于 shell 环境，最后回退 nexus 默认。
pub fn resolve_webapp_url() -> String {
    let settings_url = crate::app_settings::load_settings_internal().happy_webapp_url;
    pick_url(&settings_url, &shell_env_value("HAPPY_WEBAPP_URL"), HAPPY_DEFAULT_WEBAPP_URL)
}
```

- [ ] **Step 3: 更新受影响的现有单测并新增 pick_url/webapp 单测**

`happy.rs` 测试模块中，原 `server_url_prefers_settings_then_env_then_default`（L598-603）替换为：

```rust
    #[test]
    fn pick_url_prefers_settings_then_env_then_default() {
        assert_eq!(pick_url("https://s", "https://e", "https://d"), "https://s");
        assert_eq!(pick_url("", "https://e", "https://d"), "https://e");
        assert_eq!(pick_url("  ", "  ", "https://d"), "https://d");
    }

    #[test]
    fn default_urls_point_to_nexus() {
        assert_eq!(HAPPY_DEFAULT_SERVER_URL, "https://happy-api.nexus.lingmiaoai.com");
        assert_eq!(HAPPY_DEFAULT_WEBAPP_URL, "https://happy.nexus.lingmiaoai.com");
    }
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test happy:: 2>&1 | tail -20`
Expected: PASS，含 `pick_url_prefers_settings_then_env_then_default`、`default_urls_point_to_nexus`

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "feat(happy): 默认 URL 改 nexus，抽通用 pick_url 并新增 webapp resolve"
```

---

## Task 2: 修复 daemon 启动失败 + 统一 happy spawn env

**Files:**
- Modify: `src-tauri/src/happy.rs:96-108`（ensure spawn）

**Interfaces:**
- Consumes: `resolve_server_url()`、`resolve_webapp_url()`（Task 1）
- Produces: `fn happy_spawn_env() -> Vec<(String, String)>`（PATH + resolve 后的 server/webapp，供 daemon 各 spawn 复用）

- [ ] **Step 1: 新增 happy_spawn_env 辅助函数**

`happy.rs` 在 `happy_daemon_ensure` 之前新增：

```rust
/// happy 子进程统一环境：登录 shell 的 PATH + resolve 后的 server/webapp URL。
/// 保证 GUI 启动（PATH 不含 nvm）也能找到 node，且未配机器也连到 nexus。
fn happy_spawn_env() -> Vec<(String, String)> {
    vec![
        ("PATH".to_string(), crate::platform::login_shell_path().to_string()),
        ("HAPPY_SERVER_URL".to_string(), resolve_server_url()),
        ("HAPPY_WEBAPP_URL".to_string(), resolve_webapp_url()),
    ]
}
```

- [ ] **Step 2: 修改 ensure 的 daemon start spawn，注入 env**

`happy.rs:100-108` 的 spawn 块替换为：

```rust
    tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&happy);
        cmd.arg("daemon").arg("start");
        for (k, v) in happy_spawn_env() {
            cmd.env(k, v);
        }
        cmd.spawn()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
```

- [ ] **Step 3: 运行后端编译与测试**

Run: `cd src-tauri && cargo +stable test happy:: 2>&1 | tail -15`
Expected: 编译通过，happy 测试 PASS（spawn 逻辑无新单测，靠编译 + 后续手动验收）

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "fix(happy): daemon ensure 补 PATH 与 nexus env 注入，修启动失败"
```

---

## Task 3: 新增 happy_daemon_stop / happy_daemon_restart 命令

**Files:**
- Modify: `src-tauri/src/happy.rs`（在 `happy_daemon_ensure` 之后新增两命令）

**Interfaces:**
- Consumes: `happy_spawn_env()`（Task 2）、`read_daemon_state()`、`pid_alive()`、`happy_daemon_ensure()`（现有）
- Produces:
  - `#[tauri::command] pub async fn happy_daemon_stop() -> Result<(), String>`
  - `#[tauri::command] pub async fn happy_daemon_restart() -> Result<u16, String>`

- [ ] **Step 1: 实现 happy_daemon_stop**

`happy.rs` 在 `happy_daemon_ensure` 函数之后新增：

```rust
/// 停止 daemon（会话保持存活）。daemon 本就未运行时也视为成功。
#[tauri::command]
pub async fn happy_daemon_stop() -> Result<(), String> {
    let happy = tokio::task::spawn_blocking(|| crate::platform::detect_path("happy"))
        .await
        .map_err(|e| e.to_string())?;
    if happy.is_empty() {
        return Err("happy 未安装".into());
    }
    let status = tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&happy);
        cmd.arg("daemon").arg("stop");
        for (k, v) in happy_spawn_env() {
            cmd.env(k, v);
        }
        cmd.status()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("happy daemon stop 失败".into())
    }
}
```

- [ ] **Step 2: 实现 happy_daemon_restart（stop → 轮询退出 → ensure）**

`happy.rs` 紧接 stop 之后新增：

```rust
/// 重启 daemon：先 stop，轮询确认旧进程退出（最多 ~3s），再 ensure 拉起返回新 port。
#[tauri::command]
pub async fn happy_daemon_restart() -> Result<u16, String> {
    use std::time::{Duration, Instant};
    happy_daemon_stop().await?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let still_alive = tokio::task::spawn_blocking(|| {
            read_daemon_state().map(|s| pid_alive(s.pid)).unwrap_or(false)
        })
        .await
        .map_err(|e| e.to_string())?;
        if !still_alive {
            break;
        }
        if Instant::now() > deadline {
            return Err("daemon 停止超时".into());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    happy_daemon_ensure().await
}
```

- [ ] **Step 3: 编译确认**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10`
Expected: 编译通过（命令依赖外部 happy CLI，不做端到端单测）

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "feat(happy): 新增 daemon stop/restart 命令"
```

---

## Task 4: happy_effective_urls 命令

**Files:**
- Modify: `src-tauri/src/happy.rs`（新增命令 + 返回结构体）

**Interfaces:**
- Consumes: `resolve_server_url()`、`resolve_webapp_url()`（Task 1）
- Produces:
  - `#[derive(Serialize)] pub struct HappyEffectiveUrls { pub server_url: String, pub webapp_url: String }`
  - `#[tauri::command] pub async fn happy_effective_urls() -> Result<HappyEffectiveUrls, String>`

- [ ] **Step 1: 新增返回结构体与命令**

`happy.rs` 在 resolve 函数附近新增：

```rust
#[derive(Debug, Serialize, PartialEq)]
pub struct HappyEffectiveUrls {
    pub server_url: String,
    pub webapp_url: String,
}

/// 返回 resolve 后实际生效的 server/webapp URL，供 UI 展示为 placeholder。
#[tauri::command]
pub async fn happy_effective_urls() -> Result<HappyEffectiveUrls, String> {
    tokio::task::spawn_blocking(|| HappyEffectiveUrls {
        server_url: resolve_server_url(),
        webapp_url: resolve_webapp_url(),
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 2: 新增结构体序列化单测**

`happy.rs` 测试模块新增：

```rust
    #[test]
    fn effective_urls_serializes_snake_case() {
        let u = HappyEffectiveUrls {
            server_url: "https://s".into(),
            webapp_url: "https://w".into(),
        };
        let j = serde_json::to_string(&u).unwrap();
        assert!(j.contains("\"server_url\":\"https://s\""));
        assert!(j.contains("\"webapp_url\":\"https://w\""));
    }
```

- [ ] **Step 3: 运行测试**

Run: `cd src-tauri && cargo +stable test happy::tests::effective_urls 2>&1 | tail -10`
Expected: PASS

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/happy.rs
git commit -m "feat(happy): 新增 happy_effective_urls 命令"
```

---

## Task 5: lib.rs 注册 3 个新命令

**Files:**
- Modify: `src-tauri/src/lib.rs:224-230`（happy 命令列表）

**Interfaces:**
- Consumes: `happy_daemon_stop`、`happy_daemon_restart`、`happy_effective_urls`（Task 3、4）

- [ ] **Step 1: 在 invoke_handler! 的 happy 段追加注册**

`lib.rs` 在 `happy::happy_daemon_ensure,` 行之后追加三行：

```rust
            happy::happy_daemon_stop,
            happy::happy_daemon_restart,
            happy::happy_effective_urls,
```

- [ ] **Step 2: 编译确认全部命令注册无误**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10`
Expected: 编译通过，无 unused command 警告

- [ ] **Step 3: 提交**

```bash
git add src-tauri/src/lib.rs
git commit -m "feat(happy): 注册 daemon stop/restart 与 effective_urls 命令"
```

---

## Task 6: app_settings 注入逻辑改为始终注入 resolve 值

**Files:**
- Modify: `src-tauri/src/app_settings.rs:344-359`（`get_agent_launch_spec_from_settings`）
- Modify: `src-tauri/src/app_settings.rs:716-723`（受影响单测 `webapp 空不注入`）

**Interfaces:**
- Consumes: `crate::happy::resolve_server_url()`、`crate::happy::resolve_webapp_url()`（Task 1）

- [ ] **Step 1: 改 happy 分支为始终注入 resolve 值**

`app_settings.rs:347-357` 的 happy 注入块替换为：

```rust
    if agent == "happy" {
        // 始终注入 resolve 后的值（settings→shell env→nexus 默认），
        // 保证未配机器也连到 nexus；shell env 已配别处时 resolve 链优先用它。
        spec.extra_env
            .push(("HAPPY_SERVER_URL".to_string(), crate::happy::resolve_server_url()));
        spec.extra_env
            .push(("HAPPY_WEBAPP_URL".to_string(), crate::happy::resolve_webapp_url()));
    }
```

- [ ] **Step 2: 更新受影响的现有单测**

原断言「webapp 空 → 不注入 HAPPY_WEBAPP_URL」已不成立。定位 `app_settings.rs:716-723` 该测试（含 `assert!(!spec.extra_env.iter().any(|(k, _)| k == "HAPPY_WEBAPP_URL"))`），替换断言为：

```rust
        // 始终注入两个 URL（空配置回退 nexus 默认）。
        assert!(spec.extra_env.iter().any(|(k, _)| k == "HAPPY_SERVER_URL"));
        assert!(spec.extra_env.iter().any(|(k, _)| k == "HAPPY_WEBAPP_URL"));
```

> 注：若该测试函数名/结构与此不符，按「happy 注入」相关测试就近修正，保留其余断言。

- [ ] **Step 3: 运行测试**

Run: `cd src-tauri && cargo +stable test app_settings:: 2>&1 | tail -20`
Expected: PASS

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/app_settings.rs
git commit -m "feat(happy): happy 子进程始终注入 resolve 后的 server/webapp URL"
```

---

## Task 7: 前端类型 — HappyEffectiveUrls

**Files:**
- Modify: `src/components/app-settings/types.ts`（在 `HappyAuthStatus` 附近新增）

**Interfaces:**
- Produces: `export interface HappyEffectiveUrls { server_url: string; webapp_url: string }`

- [ ] **Step 1: 新增接口**

`types.ts` 在 `HappyAuthStatus` 接口之后新增：

```typescript
/** happy_effective_urls 返回：resolve 后实际生效的 URL，用于输入框 placeholder。 */
export interface HappyEffectiveUrls {
  server_url: string;
  webapp_url: string;
}
```

- [ ] **Step 2: 类型检查**

Run: `pnpm exec tsc --noEmit 2>&1 | tail -10`
Expected: 无新增错误

- [ ] **Step 3: 提交**

```bash
git add src/components/app-settings/types.ts
git commit -m "feat(happy): 前端新增 HappyEffectiveUrls 类型"
```

---

## Task 8: i18n 新增 stopDaemon / restartDaemon 文案

**Files:**
- Modify: `src/i18n.tsx`（en 段 L74 附近、zh 段 L634 附近）

**Interfaces:**
- Produces: 文案键 `appSettings.happy.stopDaemon`、`appSettings.happy.restartDaemon`

- [ ] **Step 1: en 段新增（在 `"appSettings.happy.startDaemon": "Start daemon",` 之后）**

```typescript
    "appSettings.happy.stopDaemon": "Stop daemon",
    "appSettings.happy.restartDaemon": "Restart daemon",
```

- [ ] **Step 2: zh 段新增（在 `"appSettings.happy.startDaemon"` 的中文条目之后）**

```typescript
    "appSettings.happy.stopDaemon": "关闭 daemon",
    "appSettings.happy.restartDaemon": "重启 daemon",
```

> 定位：zh 段 startDaemon 键在 daemonStopped（L635 附近）之后。两套键名必须一致。

- [ ] **Step 3: 类型检查**

Run: `pnpm exec tsc --noEmit 2>&1 | tail -10`
Expected: 无新增错误

- [ ] **Step 4: 提交**

```bash
git add src/i18n.tsx
git commit -m "feat(happy): 新增 daemon 关闭/重启 i18n 文案"
```

---

## Task 9: HappyPanel daemon 三态按钮 + placeholder 显示生效值

**Files:**
- Modify: `src/components/app-settings/HappyPanel.tsx`
- Test: `src/test/happy-panel.test.tsx`

**Interfaces:**
- Consumes: `happy_daemon_stop`、`happy_daemon_restart`、`happy_effective_urls`（后端）、`HappyEffectiveUrls`（Task 7）、i18n stopDaemon/restartDaemon（Task 8）

- [ ] **Step 1: import 类型与新增 state**

`HappyPanel.tsx` 顶部 import 增加 `HappyEffectiveUrls`：

```typescript
import type { AppSettings, HappyAuthStatus, HappyEffectiveUrls } from "./types";
```

组件内新增 state（在 `webappUrl` state 之后）：

```typescript
  const [effectiveUrls, setEffectiveUrls] = useState<HappyEffectiveUrls | null>(null);
```

- [ ] **Step 2: refresh 拉取 effective urls**

`refresh` 的 `Promise.allSettled` 数组追加一项，并在解构与赋值处同步处理：

```typescript
    const [avail, status, port, settings, urls] = await Promise.allSettled([
      invoke<boolean | string>("happy_available"),
      invoke<HappyAuthStatus>("happy_auth_status"),
      invoke<number | null>("happy_daemon_status"),
      invoke<AppSettings>("load_app_settings"),
      invoke<HappyEffectiveUrls>("happy_effective_urls"),
    ]);
```

在 settings 赋值块之后追加：

```typescript
    if (urls.status === "fulfilled") setEffectiveUrls(urls.value);
```

- [ ] **Step 3: 新增 stopDaemon / restartDaemon 回调**

在 `startDaemon` useCallback 之后新增：

```typescript
  const stopDaemon = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      await invoke("happy_daemon_stop");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const restartDaemon = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      const port = await invoke<number>("happy_daemon_restart");
      setDaemonPort(port);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);
```

- [ ] **Step 4: daemon 卡片按钮改三态**

`HappyPanel.tsx` 的 daemon 卡片 `<div style={s.hooksPanelActions}>` 块（原含 startDaemon + refresh 两按钮）替换为：

```tsx
        <div style={s.hooksPanelActions}>
          {daemonPort == null ? (
            <button
              style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
              disabled={disabled}
              onClick={startDaemon}
            >
              {t("appSettings.happy.startDaemon")}
            </button>
          ) : (
            <>
              <button
                style={disabled ? { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelDangerBtn}
                disabled={disabled}
                onClick={stopDaemon}
              >
                {t("appSettings.happy.stopDaemon")}
              </button>
              <button
                style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
                disabled={disabled}
                onClick={restartDaemon}
              >
                {t("appSettings.happy.restartDaemon")}
              </button>
            </>
          )}
          <button style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={refresh}>
            <RefreshCw size={12} />
            {t("appSettings.happy.refresh")}
          </button>
        </div>
```

- [ ] **Step 5: 两个 URL 输入框 placeholder 改为生效值**

`server-url` input 的 `placeholder` 改为：

```tsx
            placeholder={effectiveUrls?.server_url || t("appSettings.happy.urlPlaceholder")}
```

`webapp-url` input 的 `placeholder` 改为：

```tsx
            placeholder={effectiveUrls?.webapp_url || t("appSettings.happy.urlPlaceholder")}
```

- [ ] **Step 6: 扩展测试桩 wireInvoke 支持 effective_urls / stop / restart**

`happy-panel.test.tsx` 的 `wireInvoke` opts 增加字段并补桩。opts 类型追加：

```typescript
  effectiveServer?: string;
  effectiveWebapp?: string;
```

`switch` 内追加 case（在 `happy_auth_logout` 之后）：

```typescript
      case "happy_effective_urls":
        return Promise.resolve({
          server_url: opts.effectiveServer ?? "https://happy-api.nexus.lingmiaoai.com",
          webapp_url: opts.effectiveWebapp ?? "https://happy.nexus.lingmiaoai.com",
        });
      case "happy_daemon_stop":
        return Promise.resolve();
      case "happy_daemon_restart":
        return Promise.resolve((opts.port ?? 8765) + 1);
```

- [ ] **Step 7: 新增三态按钮与 placeholder 测试**

`happy-panel.test.tsx` 的 describe 内追加：

```typescript
  it("daemon 运行中展示关闭与重启按钮", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.stopDaemon/)).toBeTruthy());
    expect(screen.getByText(/appSettings\.happy\.restartDaemon/)).toBeTruthy();
    expect(screen.queryByText(/appSettings\.happy\.startDaemon/)).toBeNull();
  });

  it("daemon 未运行只展示启动按钮", async () => {
    wireInvoke({ available: true, loggedIn: true, port: null });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.startDaemon/)).toBeTruthy());
    expect(screen.queryByText(/appSettings\.happy\.stopDaemon/)).toBeNull();
  });

  it("关闭按钮调用 happy_daemon_stop", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.stopDaemon/)).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.stopDaemon/).closest("button")!);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("happy_daemon_stop"));
  });

  it("URL 输入框 placeholder 显示生效值", async () => {
    wireInvoke({
      available: true,
      loggedIn: true,
      effectiveServer: "https://happy-api.nexus.lingmiaoai.com",
    });
    render(<HappyPanel />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText("https://happy-api.nexus.lingmiaoai.com")).toBeTruthy(),
    );
  });
```

- [ ] **Step 8: 运行前端测试 + lint + build**

```bash
pnpm test happy-panel 2>&1 | tail -20
pnpm lint 2>&1 | tail -10
pnpm build 2>&1 | tail -10
```
Expected: 测试全 PASS，lint 无新增错误，build 成功

- [ ] **Step 9: 提交**

```bash
git add src/components/app-settings/HappyPanel.tsx src/test/happy-panel.test.tsx
git commit -m "feat(happy): daemon 三态按钮与 URL placeholder 显示生效值"
```

---

## Task 10: 全量验证与 CHANGELOG

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1: 后端全量测试**

Run: `cd src-tauri && cargo +stable test 2>&1 | tail -20`
Expected: 全 PASS

- [ ] **Step 2: 前端全量测试 + lint + build**

```bash
pnpm test 2>&1 | tail -20
pnpm lint 2>&1 | tail -10
pnpm build 2>&1 | tail -10
```
Expected: 全 PASS / 无新增错误 / build 成功

- [ ] **Step 3: 手动验收（需真实 happy 环境，记录结果）**

1. daemon 关闭态点「启动」能成功拉起（验证 PATH 修复）。
2. daemon 运行态展示「关闭」「重启」「刷新」，操作有效。
3. 两个 URL 输入框留空时 placeholder 显示 nexus 生效值。

> 若环境不具备真实 happy，明确声明此步跳过，不算通过。

- [ ] **Step 4: 更新 CHANGELOG**

`CHANGELOG.md` 顶部新增条目：

```markdown
### 修复 / 新增
- happy 设置：修复 daemon 关闭态启动失败（spawn 补 PATH 注入）。
- happy 设置：daemon 控制补全启动/关闭/重启三态。
- happy 设置：环境变量默认值改为 nexus 并对未配机器主动补配；输入框 placeholder 显示实际生效 URL。
```

- [ ] **Step 5: 提交**

```bash
git add CHANGELOG.md
git commit -m "docs: 更新 CHANGELOG 记录 happy daemon 控制与环境变量改动"
```

## 自测覆盖映射

- spec 第 1 块（daemon 启动修复）→ Task 2
- spec 第 2 块（三态控制）→ Task 3、5、8、9
- spec 第 3 块（默认值 nexus + 补配 + 显示生效值）→ Task 1、4、6、7、9
- daemon 也注入 nexus → Task 2（happy_spawn_env）、Task 3（stop/restart 复用）
- 全量验证 → Task 10
