# 灵妙功能迁移 Phase 3 — 开发工具（右侧竖条） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 nezha 右侧竖条新增「代码索引」「记忆管理」两个工具面板，各自确保对应本地服务已启动后，用 iframe 嵌入其本地 Web UI。

**Architecture:** 后端新增 `dev_tools.rs`：`ensure_acemcp_running`（查端口 34988，未起则写配置 + 后台 spawn `acemcp-node`）、`ensure_claude_mem_running`（查端口 37777，未起则启动 worker）。前端扩展 `RightPanel` 类型，在 `RightToolbar` 加两个图标，在 `ProjectPage` 加两个 iframe 面板。

**Tech Stack:** Rust (Tauri 2, TcpStream 端口探测, 后台 spawn) + React 19 iframe。

**前置依赖：** Phase 1（`common_config.rs` 提供 commonConfigs.acemcp 的 baseUrl/token）、Phase 2（acemcp-node/claude-mem 已通过初始化安装）。

**来源参考：** `lingmiao-ai-dev-helper/src/features/workbenchButtons/ui/codeIndexPanel.ts`、`memoryPanel.ts`（WORKER_URL=`http://localhost:37777`）。

---

## 端口与服务

| 工具 | 端口 | 服务 | 配置 |
|---|---|---|---|
| 代码索引 | 34988 | `acemcp-node` | `~/.acemcp/settings.toml`（baseUrl/token 来自 commonConfigs.acemcp） |
| 记忆管理 | 37777 | claude-mem worker | 由 claude-mem 插件管理 |

---

## 文件结构

| 文件 | 职责 | 操作 |
|---|---|---|
| `src-tauri/src/dev_tools.rs` | 端口探测 + 写 acemcp 配置 + 后台启动服务 | Create |
| `src-tauri/src/lib.rs` | 注册模块 + 命令 | Modify |
| `src/hooks/useProjectPanels.ts` | RightPanel 类型加两项 | Modify |
| `src/components/RightToolbar.tsx` | 加两个工具图标 | Modify |
| `src/components/DevToolPanel.tsx` | iframe 嵌服务 Web UI 的通用面板 | Create |
| `src-tauri/tauri.conf.json` | 放开 CSP frame-src（嵌 localhost） | Modify |
| `src/components/ProjectPage.tsx` | 渲染两个 DevToolPanel | Modify |

---

## Task 1: 后端 dev_tools 模块（端口探测 + acemcp 配置）

**Files:**
- Create: `src-tauri/src/dev_tools.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 创建模块（端口探测 + 写 acemcp settings.toml）**

创建 `src-tauri/src/dev_tools.rs`：

```rust
use std::net::TcpStream;
use std::time::Duration;

const ACEMCP_PORT: u16 = 34988;
const CLAUDE_MEM_PORT: u16 = 37777;

fn port_in_use(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(300),
    )
    .is_ok()
}

/// 从缓存的 commonConfigs 读 acemcp.baseUrl / acemcp.token
fn read_acemcp_credentials() -> Result<(String, String), String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let path = home.join(".nezha").join("common_configs.json");
    if !path.exists() {
        return Err("未找到 common_configs.json，请先在「灵妙账号」页验证并拉取".into());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let acemcp = v.get("acemcp").ok_or("commonConfigs 缺少 acemcp")?;
    let base_url = acemcp.get("baseUrl").and_then(|x| x.as_str()).ok_or("缺少 acemcp.baseUrl")?;
    let token = acemcp.get("token").and_then(|x| x.as_str()).ok_or("缺少 acemcp.token")?;
    Ok((base_url.to_string(), token.to_string()))
}

fn write_acemcp_settings(base_url: &str, token: &str) -> Result<(), String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let dir = home.join(".acemcp");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let toml = acemcp_toml(base_url, token);
    crate::storage::atomic_write(&dir.join("settings.toml"), &toml)
}

/// 与插件 acemcpSetup.ts 的 TOML_CONFIG 完全一致
fn acemcp_toml(base_url: &str, token: &str) -> String {
    const TEXT_EXTENSIONS: &[&str] = &[
        ".py", ".js", ".ts", ".jsx", ".tsx", ".java", ".go", ".rs", ".cpp", ".c", ".h",
        ".hpp", ".cs", ".rb", ".php", ".md", ".txt", ".json", ".yaml", ".yml", ".toml",
        ".xml", ".html", ".css", ".scss", ".sql", ".sh", ".bash",
    ];
    const EXCLUDE_PATTERNS: &[&str] = &[
        ".venv", "venv", ".env", "env", "node_modules", ".git", ".svn", ".hg", "__pycache__",
        ".pytest_cache", ".mypy_cache", ".tox", ".eggs", "*.egg-info", "dist", "build", ".idea",
        ".vscode", ".DS_Store", "*.pyc", "*.pyo", "*.pyd", ".Python", "pip-log.txt",
        "pip-delete-this-directory.txt", ".coverage", "htmlcov", ".gradle", "target", "bin", "obj",
    ];
    let join = |arr: &[&str]| arr.iter().map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(", ");
    format!(
        "BATCH_SIZE = 10\nMAX_LINES_PER_BLOB = 800\nBASE_URL = \"{base_url}\"\nTOKEN = \"{token}\"\nTEXT_EXTENSIONS = [{}]\nEXCLUDE_PATTERNS = [{}]\n",
        join(TEXT_EXTENSIONS),
        join(EXCLUDE_PATTERNS),
    )
}
```

> acemcp toml 字段/数值（BATCH_SIZE=10、MAX_LINES_PER_BLOB=800、TEXT_EXTENSIONS、EXCLUDE_PATTERNS）已与插件 `acemcpSetup.ts` 的 `TOML_CONFIG` 逐一对齐。

- [ ] **Step 2: 追加 ensure 命令（后台启动 + 等待端口）**

在 `dev_tools.rs` 末尾追加：

```rust
use std::process::{Command, Stdio};

#[derive(serde::Serialize)]
pub struct ServiceStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub message: String,
}

fn spawn_background(cmd_line: &str) -> Result<(), String> {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn wait_port(port: u16, attempts: u32) -> bool {
    for _ in 0..attempts {
        if port_in_use(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    false
}

#[tauri::command]
pub async fn ensure_acemcp_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let url = format!("http://localhost:{ACEMCP_PORT}");
        if port_in_use(ACEMCP_PORT) {
            return Ok(ServiceStatus { running: true, port: ACEMCP_PORT, url, message: "已在运行".into() });
        }
        let (base_url, token) = read_acemcp_credentials()?;
        write_acemcp_settings(&base_url, &token)?;
        spawn_background(&format!("npx acemcp-node --web-port {ACEMCP_PORT}"))?;
        let running = wait_port(ACEMCP_PORT, 20);
        Ok(ServiceStatus {
            running,
            port: ACEMCP_PORT,
            url,
            message: if running { "启动成功".into() } else { "启动超时，请检查".into() },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ensure_claude_mem_running() -> Result<ServiceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let url = format!("http://localhost:{CLAUDE_MEM_PORT}");
        if port_in_use(CLAUDE_MEM_PORT) {
            return Ok(ServiceStatus { running: true, port: CLAUDE_MEM_PORT, url, message: "已在运行".into() });
        }
        // 定位 claude-mem 插件缓存里最新版本的 worker-cli.js，用 bun(优先)/node 跑 stop+start
        let cli = locate_claude_mem_cli()?;
        let runner = if which_ok("bun") { "bun" } else { "node" };
        // 先 stop 再 start，避免 restart 超时（照搬插件 claudeMemService.restartWorker）
        let _ = run_shell_wait(&format!("{runner} \"{}\" stop", cli.display()), 10);
        let start = run_shell_wait(&format!("{runner} \"{}\" start", cli.display()), 30);
        if !start {
            return Ok(ServiceStatus { running: false, port: CLAUDE_MEM_PORT, url, message: "worker 启动失败".into() });
        }
        let running = wait_port(CLAUDE_MEM_PORT, 20);
        Ok(ServiceStatus {
            running,
            port: CLAUDE_MEM_PORT,
            url,
            message: if running { "启动成功".into() } else { "启动超时，请检查".into() },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 找 ~/.claude/plugins/cache/thedotmack/claude-mem/<最新版本>/scripts/worker-cli.js
fn locate_claude_mem_cli() -> Result<std::path::PathBuf, String> {
    let home = crate::platform::home_dir().ok_or("无 home")?;
    let base = home
        .join(".claude").join("plugins").join("cache")
        .join("thedotmack").join("claude-mem");
    if !base.exists() {
        return Err("未安装 claude-mem 插件，请先在「环境初始化」执行插件市场同步".into());
    }
    let mut versions: Vec<_> = std::fs::read_dir(&base)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .collect();
    versions.sort(); // 字典序，取末位作"最新"（与插件 versions[length-1] 一致）
    let latest = versions.last().ok_or("claude-mem 无版本目录")?;
    let cli = latest.join("scripts").join("worker-cli.js");
    if !cli.exists() {
        return Err(format!("未找到 worker-cli.js: {}", cli.display()));
    }
    Ok(cli)
}

/// 检测某命令是否可用（PATH 内）
fn which_ok(bin: &str) -> bool {
    let probe = if cfg!(windows) { format!("where {bin}") } else { format!("command -v {bin}") };
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag).arg(&probe)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// 同步执行一条命令并等待完成（受 timeout_secs 限制由调用方语义保证；这里阻塞等 output）
fn run_shell_wait(cmd_line: &str, _timeout_secs: u64) -> bool {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag).arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}
```

> claude-mem 启动逻辑照搬插件 `claudeMemService.restartWorker`：定位插件缓存最新版本的 `scripts/worker-cli.js`，bun(优先)/node 先 stop 再 start。`_timeout_secs` 参数暂未强制（`Command::output` 无内建超时）；如需硬超时，后续可包一层线程 + join 超时，MVP 不做。

- [ ] **Step 3: 注册模块与命令**

`lib.rs` mod 区加 `mod dev_tools;`；`generate_handler![` 追加：
```rust
            dev_tools::ensure_acemcp_running,
            dev_tools::ensure_claude_mem_running,
```

- [ ] **Step 4: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -15`
Expected: 编译成功。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/dev_tools.rs src-tauri/src/lib.rs
git commit -m "feat(backend): dev_tools 端口探测 + acemcp/claude-mem 服务启动"
```

## Task 2: 前端 — RightPanel 类型 + 工具栏图标

**Files:**
- Modify: `src/hooks/useProjectPanels.ts:3`
- Modify: `src/components/RightToolbar.tsx`

- [ ] **Step 1: 扩展 RightPanel 类型**

`src/hooks/useProjectPanels.ts` 第 3 行：

```typescript
type RightPanel = "files" | "git-changes" | "git-history" | "code-index" | "memory" | null;
```

- [ ] **Step 2: 在 RightToolbar 加两个图标**

`src/components/RightToolbar.tsx`：

2a. import 加图标（合并进第 3 行 lucide import）：
```tsx
import { Folder, Search, GitBranch, History, Settings, Terminal, Database, Brain } from "lucide-react";
```

2b. `buttons` 数组末尾（git-history 之后）加两项：
```tsx
    { key: "code-index", icon: <Database size={17} />, title: t("toolbar.codeIndex") },
    { key: "memory", icon: <Brain size={17} />, title: t("toolbar.memory") },
```

2c. i18n key：在 `src/i18n.tsx` 的中/英文 toolbar 段加 `toolbar.codeIndex`（代码索引 / Code Index）、`toolbar.memory`（记忆管理 / Memory）。若不想改 i18n，临时用字面量 `title="代码索引"` / `title="记忆管理"`。

- [ ] **Step 3: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 类型通过（RightPanel 联合已含新值），构建成功。两个新图标出现在右侧竖条。

- [ ] **Step 4: 提交**

```bash
git add src/hooks/useProjectPanels.ts src/components/RightToolbar.tsx src/i18n.tsx
git commit -m "feat(ui): 右侧竖条新增代码索引/记忆管理图标"
```

## Task 3: DevToolPanel 通用面板（iframe）

**Files:**
- Create: `src/components/DevToolPanel.tsx`

- [ ] **Step 1: 创建通用面板组件**

启动服务后用 iframe 嵌入；启动中/失败显示状态。

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ServiceStatus { running: boolean; port: number; url: string; message: string; }

export function DevToolPanel({
  command,
  title,
  width,
}: {
  command: "ensure_acemcp_running" | "ensure_claude_mem_running";
  title: string;
  width: number;
}) {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    invoke<ServiceStatus>(command)
      .then((s) => { if (!cancelled) setStatus(s); })
      .catch((e) => { if (!cancelled) setError(String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [command]);

  return (
    <div style={{ width, height: "100%", display: "flex", flexDirection: "column", background: "var(--bg-sidebar)" }}>
      <div style={{ padding: "8px 12px", fontSize: 13, fontWeight: 600, color: "var(--text-primary)", borderBottom: "1px solid var(--border-dim)" }}>
        {title}
      </div>
      {loading && <div style={{ padding: 16, fontSize: 12, color: "var(--text-secondary)" }}>正在启动服务…</div>}
      {error && <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>{error}</div>}
      {status && status.running && (
        <iframe
          title={title}
          src={status.url}
          style={{ flex: 1, border: "none", width: "100%" }}
        />
      )}
      {status && !status.running && !loading && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>{status.message}</div>
      )}
    </div>
  );
}
```

> 安全/可行性：Tauri webview 嵌 localhost iframe 需 CSP 允许。nezha 当前 CSP 是 `default-src 'self'`，**会拦截 iframe**——已确认必须放开 `frame-src`（见 Task 4，本期必做步骤，不是可选）。

- [ ] **Step 2: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功（组件未被引用会有 unused 警告，下个 Task 接入）。

- [ ] **Step 3: 提交**

```bash
git add src/components/DevToolPanel.tsx
git commit -m "feat(ui): DevToolPanel 通用服务 iframe 面板"
```

## Task 4: 放开 CSP frame-src（嵌 localhost 必做）

**Files:**
- Modify: `src-tauri/tauri.conf.json`

nezha 现有 CSP：`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;`。没有 `frame-src`，`default-src 'self'` 会挡掉 iframe 加载 localhost。

- [ ] **Step 1: 在 CSP 末尾追加 frame-src**

`src-tauri/tauri.conf.json` 的 `app.security.csp` 字符串末尾追加（保留原有指令不动）：

```
frame-src http://localhost:34988 http://localhost:37777;
```

即改后完整值为：
```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src http://localhost:34988 http://localhost:37777;
```

> 仅放开这两个固定本地端口的 frame-src，不放宽其它指令，最小授权。若 iframe 内的服务页还需向自身发 XHR/WS 且被 CSP 拦（一般 iframe 内文档有自己的 CSP，不受宿主约束），无需改宿主 connect-src；实测若仍被拦再按报错补 `connect-src`。

- [ ] **Step 2: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功（tauri.conf.json 改动在 tauri dev/build 时生效，npm run build 仅前端，不报错即可）。

- [ ] **Step 3: 提交**

```bash
git add src-tauri/tauri.conf.json
git commit -m "feat(security): 放开 CSP frame-src 以嵌入本地开发工具服务"
```

## Task 5: 在 ProjectPage 接入两个面板

**Files:**
- Modify: `src/components/ProjectPage.tsx`

- [ ] **Step 1: import DevToolPanel**

在 ProjectPage.tsx import 区（`import { GitHistory } ...` 附近）加：
```tsx
import { DevToolPanel } from "./DevToolPanel";
```

- [ ] **Step 2: 加两个渲染分支**

在 `rightPanel === "git-history"` 分支之后（ProjectPage.tsx:513 附近，`</div>` 之前）加：
```tsx
          {rightPanel === "code-index" && (
            <ErrorBoundary label="代码索引">
              <DevToolPanel command="ensure_acemcp_running" title="代码索引" width={rightPanelWidth} />
            </ErrorBoundary>
          )}
          {rightPanel === "memory" && (
            <ErrorBoundary label="记忆管理">
              <DevToolPanel command="ensure_claude_mem_running" title="记忆管理" width={rightPanelWidth} />
            </ErrorBoundary>
          )}
```

> 注：`ErrorBoundary` 已在 ProjectPage 使用（见 files/git 分支）。`rightPanelWidth`、`rightPanel`、`handleTogglePanel` 均为现有变量，新 RightPanel 值会自动经 `RightToolbar` 的 `onToggle`/`activePanel` 串起来（Task 2 已加按钮）。

- [ ] **Step 3: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功。

- [ ] **Step 4: 提交**

```bash
git add src/components/ProjectPage.tsx
git commit -m "feat(ui): 右侧面板接入代码索引/记忆管理工具"
```

## Task 6: 端到端验证

- [ ] **Step 1: 全量编译**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10 && cd .. && npm run build 2>&1 | tail -10`
Expected: 后端编译成功，前端构建成功。

- [ ] **Step 2: 启动走查**

Run: `npm run tauri dev`（后台）
手动验证：
1. 右侧竖条出现「代码索引」「记忆管理」两图标。
2. 点「代码索引」→ 面板显示「正在启动服务…」→ 若已拉取 commonConfigs（Phase 1）且装了 acemcp-node（Phase 2），端口 34988 起来后 iframe 显示 acemcp Web UI。
3. 未拉取 commonConfigs 时，点代码索引应显示错误「未找到 common_configs.json，请先…」。
4. 点「记忆管理」→ worker-cli stop+start 后端口 37777 起来，iframe 显示 claude-mem UI；未装 claude-mem 插件时显示「未安装 claude-mem 插件，请先…」。
5. 再次点同一图标 → 面板收起（沿用现有 toggle 行为）。

> CSP frame-src 已在 Task 4 放开。若 iframe 仍空白但端口已起，检查浏览器控制台是否有其它 CSP 报错（如服务页重定向到非白名单端口）。若环境未装服务，至少验证图标、toggle、错误态显示正确。无法真机验证时在此标注。

- [ ] **Step 3: 无回归检查**

确认 files/git-changes/git-history 三个原有面板切换正常，terminal、search、settings 入口正常。

---

## 待确认项

无（codex/市场/claude-mem 启动/CSP 四项已敲定并落入计划）。

实施期仍需现场核对的事实（已给默认实现，非阻塞）：
1. claude-mem 插件缓存路径 `~/.claude/plugins/cache/thedotmack/claude-mem/<版本>/scripts/worker-cli.js` 与版本目录排序——按插件 `claudeMemService.restartWorker` 逻辑实现（字典序取末位）。装好插件后实测路径确认。
2. acemcp-node Web 服务路径若非根路径（`http://localhost:34988`），调整 `ServiceStatus.url`。

---

## 自检记录（writing-plans self-review）

**1. Spec 覆盖（设计文档 §9）**
- §9.1 右侧竖条加 2 图标 + RightPanel 新类型 → Task 2 ✓
- §9.1 iframe 嵌 localhost Web → Task 3 DevToolPanel + Task 4 放开 CSP frame-src ✓
- §9.2 `ensure_acemcp_running`（端口 34988 + 写 .acemcp/settings.toml，BASE_URL/TOKEN 来自 commonConfigs.acemcp，toml 字段与插件 TOML_CONFIG 对齐）→ Task 1 ✓
- §9.2 `ensure_claude_mem_running`（端口 37777，定位插件缓存 worker-cli.js 跑 bun/node stop+start）→ Task 1 ✓
- 代码索引依赖序列号拉取的 commonConfigs（闭环）→ `read_acemcp_credentials` 读 Phase 1 缓存 ✓

**2. 已敲定决策（原待确认项）**：codex 统一 api.nexus（Phase 1）、市场 production URL（Phase 2）、claude-mem worker-cli 完整移植（Task 1）、CSP 放开 frame-src（Task 4）。无 TBD/TODO；所有步骤含完整代码与预期输出。

**3. 类型一致性**：
- 后端命令名 `ensure_acemcp_running`/`ensure_claude_mem_running` 与前端 DevToolPanel `command` 联合类型、ProjectPage 调用一致 ✓
- `ServiceStatus { running, port, url, message }` 后端 derive(Serialize) 与前端 interface 一致 ✓
- RightPanel 联合新增 `"code-index"`/`"memory"`，RightToolbar buttons.key、ProjectPage 分支三处一致 ✓
- `crate::storage::atomic_write`、`crate::app_settings::get_login_shell_path`、`crate::subprocess::configure_background_command`、`crate::platform::home_dir` 均经源码核实 ✓
- nezha 现有 CSP 字符串经源码核实（tauri.conf.json:25），Task 4 在其末尾追加 frame-src ✓
- 复用 Phase 1 缓存路径 `~/.nezha/common_configs.json` 与 `fetch_common_configs` 写入路径一致 ✓

