# 代码索引页面操作按钮 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在「代码索引」页面顶部加三个按钮——刷新设置、重启服务、清空索引。

**Architecture:** 后端 `dev_tools.rs` 新增 3 个 Tauri 命令（复用现有 `read/write_acemcp_settings`、`kill_port`、`spawn_background`、`wait_port`、`fetch_common_configs`），在 `lib.rs` 注册。前端抽出 `CodeIndexPanel` 包裹原 `DevToolPanel`（新增 `reloadKey` prop），`ProjectPage` 的 code-index 挂载点改用它；清空索引走 Radix `AlertDialog` 二次确认。

**Tech Stack:** Rust + Tauri 2 / React 19 + TypeScript / Radix UI / Vitest + Testing Library。

## Global Constraints

- Rust 编译统一带 `+stable`：`cargo +stable test` / `cargo +stable build`（默认 nightly 会因 pathfinder_simd 报错）。
- 新 Tauri 命令必须在 `lib.rs` 的 `invoke_handler!` 列表注册，否则前端 invoke 失败。
- 涉及文件 I/O / 进程启动的命令必须包 `tokio::task::spawn_blocking`，不阻塞 Tauri 主线程。
- acemcp web 端口固定 `34988`（`ACEMCP_PORT`）。
- 清空索引路径固定推导为 `home/.acemcp/data`，不接受外部路径参数（防目录穿越）；只删目录内文件，保留 `data/` 目录本身，不碰同级 `settings.toml`。
- 交互原语优先用已装的 Radix UI（`@radix-ui/react-*`）+ `lucide-react` 图标，禁止原生 `<dialog>`/`<select>`。
- 不引入新依赖；中英文案在 `src/i18n.tsx` 两套都补。

## 文件结构

| 文件 | 职责 |
|------|------|
| `src-tauri/src/dev_tools.rs` | 新增 `clear_acemcp_data_dir` 纯函数 + 3 命令 + 2 返回结构 + 单测 |
| `src-tauri/src/lib.rs` | 注册 3 个命令 |
| `src/components/CodeIndexPanel.tsx` | 新建：按钮条 + 确认框 + 包裹 DevToolPanel |
| `src/components/DevToolPanel.tsx` | 新增 `reloadKey?: number` prop |
| `src/components/ProjectPage.tsx` | code-index 挂载点改用 CodeIndexPanel |
| `src/i18n.tsx` | 新增 `codeIndex.*` 文案键（中英） |
| `src/test/code-index-panel.test.tsx` | 新建前端测试 |
| `CHANGELOG.md` | 记录行为变更 |

---

### Task 1: 后端 `clear_acemcp_data_dir` 纯函数 + 单测

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`（在 `kill_port` 后、`#[cfg(test)]` 前新增函数；测试加到 `mod tests`）

**Interfaces:**
- Produces: `fn clear_acemcp_data_dir(data_dir: &std::path::Path) -> Result<usize, String>` — 删除 `data_dir` 内全部文件（含子目录），保留 `data_dir` 本身；目录不存在返回 `Ok(0)`；返回删除的文件/目录条目数。

- [ ] **Step 1: 写失败测试**

加到 `dev_tools.rs` 的 `mod tests`：

```rust
#[test]
fn test_clear_acemcp_data_dir_removes_files_keeps_dir() {
    use std::fs;
    let root = std::env::temp_dir().join(format!("acemcp_clear_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("projects.json"), "{}").unwrap();
    fs::write(data.join("failed_blobs.json"), "[]").unwrap();
    fs::write(data.join("projects.json.bak.123"), "{}").unwrap();
    // 同级配置不应被删
    fs::write(root.join("settings.toml"), "x").unwrap();

    let n = clear_acemcp_data_dir(&data).unwrap();
    assert_eq!(n, 3, "应删除 data 内 3 个文件");
    assert!(data.exists(), "data 目录本身保留");
    assert_eq!(fs::read_dir(&data).unwrap().count(), 0, "data 内已清空");
    assert!(root.join("settings.toml").exists(), "同级 settings.toml 不动");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn test_clear_acemcp_data_dir_missing_ok() {
    let nope = std::env::temp_dir().join("acemcp_clear_missing_xyz");
    let _ = std::fs::remove_dir_all(&nope);
    assert_eq!(clear_acemcp_data_dir(&nope.join("data")).unwrap(), 0);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test --lib clear_acemcp_data_dir`
Expected: 编译失败 `cannot find function clear_acemcp_data_dir`

- [ ] **Step 3: 实现 `clear_acemcp_data_dir`**

加到 `dev_tools.rs`（`kill_port` 函数之后，`#[cfg(test)]` 之前）：

```rust
/// 清空 acemcp 本地索引数据目录：删除 data_dir 内全部条目（文件/子目录），
/// 但保留 data_dir 目录本身。目录不存在视为已清空，返回删除条目数。
/// 路径由调用方固定推导（home/.acemcp/data），不接受外部传入，防目录穿越。
fn clear_acemcp_data_dir(data_dir: &std::path::Path) -> Result<usize, String> {
    if !data_dir.exists() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for entry in std::fs::read_dir(data_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_dir() {
            std::fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
        } else {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        removed += 1;
    }
    Ok(removed)
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test --lib clear_acemcp_data_dir`
Expected: 2 个测试 PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "feat(dev_tools): clear_acemcp_data_dir 清空索引数据纯函数 + 单测"
```

---

### Task 2: 三个 Tauri 命令 + 返回结构

**Files:**
- Modify: `src-tauri/src/dev_tools.rs`（在 `ServiceStatus` 结构后加两个返回结构；命令加在 `ensure_claude_mem_running` 之后、`mod tests` 之前）

**Interfaces:**
- Consumes: `clear_acemcp_data_dir`（Task 1）；现有 `read_acemcp_credentials`、`write_acemcp_settings`、`current_acemcp_credentials`、`reload_acemcp_if_running`、`kill_port`、`spawn_background`、`wait_port`、`ACEMCP_PORT`、`ServiceStatus`；`common_config::load_lingmiao_credentials`、`common_config::fetch_common_configs`。
- Produces 命令（前端 invoke 名）：
  - `refresh_acemcp_settings() -> Result<RefreshResult, String>`，`RefreshResult { changed: bool, restarted: bool, message: String }`
  - `restart_acemcp() -> Result<ServiceStatus, String>`
  - `clear_acemcp_index() -> Result<ClearResult, String>`，`ClearResult { cleared: usize, message: String }`

- [ ] **Step 1: 加返回结构**

`dev_tools.rs` 中 `ServiceStatus` 定义之后追加：

```rust
#[derive(serde::Serialize)]
pub struct RefreshResult {
    pub changed: bool,
    pub restarted: bool,
    pub message: String,
}

#[derive(serde::Serialize)]
pub struct ClearResult {
    pub cleared: usize,
    pub message: String,
}
```

- [ ] **Step 2: 实现 `refresh_acemcp_settings`**

加在 `ensure_claude_mem_running` 之后。先远程拉取再刷写，凭证变且在跑则热重启：

```rust
#[tauri::command]
pub async fn refresh_acemcp_settings() -> Result<RefreshResult, String> {
    let serial = match crate::common_config::load_lingmiao_credentials().await {
        Ok(c) if !c.serial.is_empty() => c.serial,
        Ok(_) => return Err("未配置序列号，请先在「灵妙账号」页验证并拉取".into()),
        Err(e) => return Err(format!("读取凭证失败: {e}")),
    };
    let old = current_acemcp_credentials();
    crate::common_config::fetch_common_configs(serial)
        .await
        .map_err(|e| format!("拉取 common_configs 失败: {e}"))?;
    let new = current_acemcp_credentials();
    let restarted = tokio::task::spawn_blocking(move || {
        reload_acemcp_if_running(&old, &new.0, &new.1)
    })
    .await
    .map_err(|e| e.to_string())??;
    let changed = restarted; // reload 仅在凭证变化时才重启
    Ok(RefreshResult {
        changed,
        restarted,
        message: if restarted {
            "设置已刷新，服务已重启".into()
        } else {
            "设置已刷新".into()
        },
    })
}
```

> 注：`reload_acemcp_if_running` 内部已在凭证未变时写 settings.toml 并返回 `Ok(false)`；凭证变但进程没跑也返回 `Ok(false)`。这里 `changed` 直接复用 `restarted` 语义即可（仅"变化且重启了"才提示重启）。

- [ ] **Step 3: 加「等端口释放」辅助函数**

现有 `wait_port` 是等端口开始监听，重启/清空需要反向——等端口释放。加在 `wait_port` 之后：

```rust
/// 轮询等待端口释放（不再被监听），最多 attempts 次、每次 200ms。
fn wait_port_free(port: u16, attempts: u32) -> bool {
    for _ in 0..attempts {
        if !port_in_use(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    !port_in_use(port)
}
```

- [ ] **Step 4: 实现 `restart_acemcp`**

```rust
#[tauri::command]
pub async fn restart_acemcp() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let url = format!("http://127.0.0.1:{ACEMCP_PORT}");
        let _ = kill_port(ACEMCP_PORT); // 没在跑也不报错
        if !wait_port_free(ACEMCP_PORT, 25) {
            return Ok(ServiceStatus {
                running: port_in_use(ACEMCP_PORT),
                port: ACEMCP_PORT,
                url,
                message: "端口未释放，重启失败".into(),
            });
        }
        spawn_background(&format!("npx acemcp-node --web-port {ACEMCP_PORT}"))?;
        let running = wait_port(ACEMCP_PORT, 20);
        Ok(ServiceStatus {
            running,
            port: ACEMCP_PORT,
            url,
            message: if running { "重启成功".into() } else { "重启超时，请检查".into() },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 5: 实现 `clear_acemcp_index`**

先停服务、等端口释放，再删 `home/.acemcp/data` 内文件；不自动重启：

```rust
#[tauri::command]
pub async fn clear_acemcp_index() -> Result<ClearResult, String> {
    tokio::task::spawn_blocking(|| {
        let home = crate::platform::home_dir().ok_or("无 home")?;
        let data_dir = home.join(".acemcp").join("data");
        let _ = kill_port(ACEMCP_PORT);
        if !wait_port_free(ACEMCP_PORT, 25) {
            return Err("端口未释放，无法安全清空，请稍后重试".into());
        }
        let cleared = clear_acemcp_data_dir(&data_dir)?;
        Ok(ClearResult {
            cleared,
            message: format!("已清空 {cleared} 项，重开页面将重新索引"),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 6: 加 `wait_port_free` 单测**

`mod tests` 内追加（未占用端口应立即判定为已释放）：

```rust
#[test]
fn test_wait_port_free_on_unused_port() {
    // 选一个大概率空闲的高端口
    assert!(wait_port_free(59999, 1));
}
```

- [ ] **Step 7: 运行后端测试**

Run: `cd src-tauri && cargo +stable test --lib dev_tools`
Expected: 全部 PASS（含 Task 1 两个 + 本步 + 既有 `test_acemcp_creds_changed`、`test_kill_port_cmd`）

- [ ] **Step 8: 提交**

```bash
git add src-tauri/src/dev_tools.rs
git commit -m "feat(dev_tools): refresh/restart/clear acemcp 三命令 + wait_port_free"
```

---

### Task 3: 在 `lib.rs` 注册三命令

**Files:**
- Modify: `src-tauri/src/lib.rs`（`invoke_handler!` 列表，约 290-291 行 `dev_tools::ensure_*` 附近）

**Interfaces:**
- Consumes: Task 2 的三个命令。

- [ ] **Step 1: 注册命令**

把 `lib.rs` 中：

```rust
            dev_tools::ensure_acemcp_running,
            dev_tools::ensure_claude_mem_running,
```

替换为：

```rust
            dev_tools::ensure_acemcp_running,
            dev_tools::ensure_claude_mem_running,
            dev_tools::refresh_acemcp_settings,
            dev_tools::restart_acemcp,
            dev_tools::clear_acemcp_index,
```

- [ ] **Step 2: 编译验证**

Run: `cd src-tauri && cargo +stable build`
Expected: 编译成功，无未注册命令警告

- [ ] **Step 3: 提交**

```bash
git add src-tauri/src/lib.rs
git commit -m "feat(lib): 注册 acemcp 刷新/重启/清空命令"
```

---

### Task 4: `DevToolPanel` 新增 `reloadKey` prop

**Files:**
- Modify: `src/components/DevToolPanel.tsx`

**Interfaces:**
- Produces: `DevToolPanel` 新增可选 prop `reloadKey?: number`；变化时强制 iframe 重挂（key 含 reloadKey）。

- [ ] **Step 1: 加 prop 与 iframe key**

把 props 解构与 iframe 改为：

```tsx
export function DevToolPanel({
  command,
  title,
  width,
  visible = true,
  reloadKey = 0,
}: {
  command: "ensure_acemcp_running" | "ensure_claude_mem_running";
  title: string;
  width?: number;
  visible?: boolean;
  /** 父级递增此值强制 iframe 重新加载（用于操作后刷新页面） */
  reloadKey?: number;
}) {
```

iframe 加 `key`：

```tsx
        <iframe
          key={`${command}-${reloadKey}`}
          title={title}
          src={status.url}
          style={{ flex: 1, border: "none", width: "100%" }}
        />
```

- [ ] **Step 2: 类型检查**

Run: `pnpm build`
Expected: tsc 通过（reloadKey 可选，现有调用不受影响）

- [ ] **Step 3: 提交**

```bash
git add src/components/DevToolPanel.tsx
git commit -m "feat(DevToolPanel): reloadKey prop 支持强制 iframe 重载"
```

---

### Task 5: i18n 文案（中英）

**Files:**
- Modify: `src/i18n.tsx`（en 约 527 行、zh 约 1059 行的 `toolbar.codeIndex` 之后各插入一组键）

**Interfaces:**
- Produces 文案键：`codeIndex.refresh`、`codeIndex.restart`、`codeIndex.clear`、`codeIndex.clearConfirmTitle`、`codeIndex.clearConfirmBody`、`codeIndex.confirm`、`codeIndex.cancel`、`codeIndex.working`。

- [ ] **Step 1: 英文键（en，`"toolbar.codeIndex": "Code Index",` 行之后）**

```tsx
    "codeIndex.refresh": "Refresh Settings",
    "codeIndex.restart": "Restart Service",
    "codeIndex.clear": "Clear Index",
    "codeIndex.clearConfirmTitle": "Clear code index?",
    "codeIndex.clearConfirmBody": "This stops the service and removes the local index. Re-indexing is required afterward.",
    "codeIndex.working": "Working…",
```

- [ ] **Step 2: 中文键（zh，`"toolbar.codeIndex": "代码索引",` 行之后）**

```tsx
    "codeIndex.refresh": "刷新设置",
    "codeIndex.restart": "重启服务",
    "codeIndex.clear": "清空索引",
    "codeIndex.clearConfirmTitle": "确认清空代码索引？",
    "codeIndex.clearConfirmBody": "将停止服务并清除本地索引，之后需要重新索引。",
    "codeIndex.working": "处理中…",
```

- [ ] **Step 3: 类型检查**

Run: `pnpm build`
Expected: tsc 通过（若 i18n key 为联合类型，确保两套键完全一致）

- [ ] **Step 4: 提交**

```bash
git add src/i18n.tsx
git commit -m "i18n(code-index): 刷新/重启/清空 按钮与确认文案（中英）"
```

---

### Task 6: `CodeIndexPanel` 组件

**Files:**
- Create: `src/components/CodeIndexPanel.tsx`

**Interfaces:**
- Consumes: Task 2 命令（`refresh_acemcp_settings`→`RefreshResult`、`restart_acemcp`→`ServiceStatus`、`clear_acemcp_index`→`ClearResult`）；Task 4 的 `DevToolPanel` `reloadKey`；Task 5 文案键；`useI18n`。确认框用 `window.confirm`（项目既有约定，禁止引入新 Radix 依赖）。
- Produces: `export function CodeIndexPanel({ title, visible }: { title: string; visible?: boolean })`。

- [ ] **Step 1: 创建组件**

```tsx
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import { DevToolPanel } from "./DevToolPanel";

type Busy = "refresh" | "restart" | "clear" | null;

export function CodeIndexPanel({ title, visible = true }: { title: string; visible?: boolean }) {
  const { t } = useI18n();
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const run = async (kind: Exclude<Busy, null>, cmd: string, reloadAfter: boolean) => {
    if (busy) return;
    setBusy(kind);
    setNotice(null);
    try {
      const r = await invoke<{ message?: string }>(cmd);
      setNotice({ kind: "ok", text: r?.message ?? "完成" });
      if (reloadAfter) setReloadKey((k) => k + 1);
    } catch (e) {
      setNotice({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const onClear = () => {
    if (busy) return;
    if (!window.confirm(`${t("codeIndex.clearConfirmTitle")}\n${t("codeIndex.clearConfirmBody")}`)) return;
    void run("clear", "clear_acemcp_index", false);
  };

  return (
    <div style={{ width: "100%", height: "100%", display: visible ? "flex" : "none", flexDirection: "column" }}>
      <div style={{ display: "flex", gap: 8, padding: "6px 10px", borderBottom: "1px solid var(--border-dim)", alignItems: "center" }}>
        <button disabled={!!busy} onClick={() => run("refresh", "refresh_acemcp_settings", true)}>
          <RefreshCw size={13} /> {busy === "refresh" ? t("codeIndex.working") : t("codeIndex.refresh")}
        </button>
        <button disabled={!!busy} onClick={() => run("restart", "restart_acemcp", true)}>
          <RotateCcw size={13} /> {busy === "restart" ? t("codeIndex.working") : t("codeIndex.restart")}
        </button>
        <button disabled={!!busy} onClick={onClear}>
          <Trash2 size={13} /> {busy === "clear" ? t("codeIndex.working") : t("codeIndex.clear")}
        </button>
        {notice && (
          <span style={{ fontSize: 12, marginLeft: 8, color: notice.kind === "err" ? "var(--text-error, #f85149)" : "var(--text-secondary)" }}>
            {notice.text}
          </span>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <DevToolPanel command="ensure_acemcp_running" title={title} visible={visible} reloadKey={reloadKey} />
      </div>
    </div>
  );
}
```

> 样式：示例用内联 style 保持自洽；落地时按 AGENTS.md 把按钮条样式抽到 `src/styles/panels`（或 `common`）。按钮用 `<button>` 是普通触发器（非下拉/对话框原语），符合规范。

- [ ] **Step 2: 类型检查**

Run: `pnpm build`
Expected: tsc 通过

- [ ] **Step 3: 提交**

```bash
git add src/components/CodeIndexPanel.tsx
git commit -m "feat(CodeIndexPanel): 代码索引页按钮条（刷新/重启/清空）"
```

---

### Task 7: `ProjectPage` 挂载点改用 `CodeIndexPanel`

**Files:**
- Modify: `src/components/ProjectPage.tsx`（约 528-536 行 code-index 分支；顶部加 import）

**Interfaces:**
- Consumes: Task 6 的 `CodeIndexPanel`。

- [ ] **Step 1: 加 import**

在 ProjectPage 现有组件 import 区加：

```tsx
import { CodeIndexPanel } from "./CodeIndexPanel";
```

- [ ] **Step 2: 替换挂载分支**

把：

```tsx
              {mountedTools.has("code-index") && (
                <ErrorBoundary label="代码索引">
                  <DevToolPanel
                    command="ensure_acemcp_running"
                    title={t("toolbar.codeIndex")}
                    visible={mainTool === "code-index"}
                  />
                </ErrorBoundary>
              )}
```

替换为：

```tsx
              {mountedTools.has("code-index") && (
                <ErrorBoundary label="代码索引">
                  <CodeIndexPanel
                    title={t("toolbar.codeIndex")}
                    visible={mainTool === "code-index"}
                  />
                </ErrorBoundary>
              )}
```

> 记忆面板分支（`ensure_claude_mem_running`）保持不变。

- [ ] **Step 3: 类型检查**

Run: `pnpm build`
Expected: tsc 通过；若 `DevToolPanel` 因 ProjectPage 不再直接使用而出现未用 import，删除该 import。

- [ ] **Step 4: 提交**

```bash
git add src/components/ProjectPage.tsx
git commit -m "feat(ProjectPage): 代码索引挂载点改用 CodeIndexPanel"
```

---

### Task 8: `CodeIndexPanel` 前端测试

**Files:**
- Create: `src/test/code-index-panel.test.tsx`

**Interfaces:**
- Consumes: `CodeIndexPanel`（Task 6）；mock `@tauri-apps/api/core` 的 `invoke`、`window.confirm`。

- [ ] **Step 1: 写测试**

参照项目既有 `marketplace-panel.test.tsx` 的 mock 模式：

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { CodeIndexPanel } from "../components/CodeIndexPanel";

describe("CodeIndexPanel", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "ensure_acemcp_running")
        return Promise.resolve({ running: true, port: 34988, url: "http://127.0.0.1:34988", message: "已在运行" });
      if (cmd === "refresh_acemcp_settings")
        return Promise.resolve({ changed: true, restarted: true, message: "设置已刷新，服务已重启" });
      if (cmd === "restart_acemcp")
        return Promise.resolve({ running: true, port: 34988, url: "", message: "重启成功" });
      if (cmd === "clear_acemcp_index")
        return Promise.resolve({ cleared: 3, message: "已清空 3 项，重开页面将重新索引" });
      return Promise.resolve(null);
    });
  });

  it("渲染三个按钮", () => {
    render(<CodeIndexPanel title="代码索引" />);
    expect(screen.getByText("刷新设置")).toBeTruthy();
    expect(screen.getByText("重启服务")).toBeTruthy();
    expect(screen.getByText("清空索引")).toBeTruthy();
  });

  it("点刷新设置调 refresh_acemcp_settings 并显示结果", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<CodeIndexPanel title="代码索引" />);
    await userEvent.click(screen.getByText("刷新设置"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("refresh_acemcp_settings"));
    await waitFor(() => expect(screen.getByText("设置已刷新，服务已重启")).toBeTruthy());
  });

  it("清空索引经 confirm 确认后才调命令", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<CodeIndexPanel title="代码索引" />);
    await userEvent.click(screen.getByText("清空索引"));
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("clear_acemcp_index"));
    await waitFor(() => expect(screen.getByText(/已清空 3 项/)).toBeTruthy());
    confirmSpy.mockRestore();
  });

  it("confirm 取消则不调清空命令", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<CodeIndexPanel title="代码索引" />);
    await userEvent.click(screen.getByText("清空索引"));
    expect(invokeMock).not.toHaveBeenCalledWith("clear_acemcp_index");
    confirmSpy.mockRestore();
  });
});
```

- [ ] **Step 2: 运行测试**

Run: `pnpm test -- code-index-panel`
Expected: 4 个测试 PASS

- [ ] **Step 3: 提交**

```bash
git add src/test/code-index-panel.test.tsx
git commit -m "test(CodeIndexPanel): 三按钮渲染/刷新/清空确认 测试"
```

---

### Task 9: CHANGELOG + 全量验证

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1: 记录变更**

在 CHANGELOG.md 顶部未发布段落加（按项目既有格式）：

```markdown
### 新增
- 代码索引页面新增三个操作按钮：刷新设置（远程拉取 common_configs 并刷写 ~/.acemcp/settings.toml，凭证变化时热重启）、重启服务（重启 34988 的 acemcp web 服务）、清空索引（二次确认后停服务并清空 ~/.acemcp/data，需重新索引）。
```

- [ ] **Step 2: 后端全量测试**

Run: `cd src-tauri && cargo +stable test --lib dev_tools`
Expected: 全部 PASS

- [ ] **Step 3: 前端构建 + 测试 + lint**

Run: `pnpm build && pnpm test && pnpm lint`
Expected: tsc/构建通过，测试全绿，lint 无新增错误

- [ ] **Step 4: 提交**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): 代码索引页 刷新/重启/清空 按钮"
```

- [ ] **Step 5: 完成前自检**

REQUIRED SUB-SKILL: 调用 /aib:superpowers-verification-before-completion 做完成前核对（构建、测试、lint、手动验证项是否覆盖）。

> 手动验证（dev 环境，`pnpm tauri dev`）：打开代码索引页 → 三按钮可见 → 刷新设置后 iframe 重载、提示成功 → 重启服务后页面重连 → 清空索引弹确认、确认后提示已清空、重开页面触发重新索引。

---

## 风险与回滚

- **清空索引不可逆**：删除 `~/.acemcp/data` 内索引文件后需重新索引（耗时）。已用二次确认兜底；只删 data 内文件、不碰 settings.toml/daemon.json/log。
- **端口未释放**：重启/清空在 5s 内端口未释放则返回错误、不强行继续，避免端口冲突或删到运行中文件。
- **远程拉取失败**：`fetch_common_configs` 失败时保留旧 `common_configs.json`（沿用 `run_daily_refresh` 语义），不损坏本地配置。
- 回滚：本功能为纯新增（新组件、新命令、可选 prop），如需撤回逐 commit revert 即可，不影响既有 code-index/memory 面板。
