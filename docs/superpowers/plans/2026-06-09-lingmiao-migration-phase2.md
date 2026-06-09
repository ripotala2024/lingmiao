# 灵妙功能迁移 Phase 2 — 系统初始化 + 插件市场 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在设置弹框新增「灵妙体系」组，提供分步系统初始化（npm 包 / 插件市场 / agent-browser / claude-mem / RTK / LSP）与插件市场管理两页。

**Architecture:** 后端新增 `marketplace.rs`（封装 `claude plugin` 命令）与 `system_init.rs`（分步执行 shell 命令，进度经 Tauri event 推前端）。前端在 `AppSettingsDialog` 加 `lingmiao` section（含「环境初始化」「插件市场」两页）。所有 shell 调用复用 nezha 的 `get_login_shell_path()` 注入登录环境 PATH。

**Tech Stack:** Rust (Tauri 2, std::process::Command, app.emit) + React 19 + TypeScript。

**前置依赖：** Phase 1 已完成（`common_config.rs` 提供序列号 / commonConfigs；`AppSettingsDialog` 已有 account 页与 NavSection 模式）。

**来源参考：** `lingmiao-ai-dev-helper/src/features/systemInit/`（`constants.ts`、`claudeMarketplaceManager.ts`、`packageInstaller.ts`、`rtkInstaller.ts`）。

---

## 命令模板（来自插件 constants.ts，原样复用）

```
claude plugin marketplace list
claude plugin marketplace add {url}
claude plugin marketplace update {marketplace}
claude plugin install {plugin}
claude plugin uninstall {plugin}
claude plugin disable {plugin}
claude plugin enable {plugin}
```

## 清单（设计文档 §8 定稿）

- npm 包：`@anthropic-ai/claude-code`、`@openai/codex`、`happy`、`acemcp-node`、`typescript-language-server`+`typescript`（npm -g）、`python-lsp-server`（pip）
- 市场（8）：lingmiaoai、anthropic-agent-skills、claude-plugins-official、claude-code-lsps、ui-ux-pro-max-skill、thedotmack、openai-codex、claude-hud(github:jarrodwatts/claude-hud)
- 安装插件（9）：aib@lingmiaoai、document-skills@anthropic-agent-skills、pyright-lsp@claude-plugins-official、typescript-lsp@claude-plugins-official、frontend-design@claude-plugins-official、ui-ux-pro-max@ui-ux-pro-max-skill、claude-mem@thedotmack、codex@openai-codex、claude-hud@claude-hud
- 禁用：example-skills@anthropic-agent-skills

---

## 文件结构

| 文件 | 职责 | 操作 |
|---|---|---|
| `src-tauri/src/lingmiao_init.rs` | 市场/插件清单常量 + shell 执行助手 + 分步初始化命令 | Create |
| `src-tauri/src/lib.rs` | 注册模块 + 命令 | Modify |
| `src/components/app-settings/types.ts` | 加 NavKey/NavSection | Modify |
| `src/components/app-settings/LingmiaoMarketplacePanel.tsx` | 插件市场页 | Create |
| `src/components/app-settings/LingmiaoInitPanel.tsx` | 环境初始化分步页 | Create |
| `src/components/AppSettingsDialog.tsx` | 注册 lingmiao section 两页 | Modify |

> 设计文档把后端拆成 `system_init.rs` + `marketplace.rs` 两模块；本计划合并为单文件 `lingmiao_init.rs`（共享清单常量与 shell 助手，避免跨模块重复）。若后续过大再拆分。

---

## Task 1: 后端 shell 执行助手 + 清单常量

**Files:**
- Create: `src-tauri/src/lingmiao_init.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 创建模块骨架（清单常量 + run_shell 助手）**

创建 `src-tauri/src/lingmiao_init.rs`：

```rust
use serde::Serialize;
use std::process::{Command, Stdio};

/// (市场名, 添加用 URL/repo)
pub const MARKETPLACES: &[(&str, &str)] = &[
    ("lingmiaoai", "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git"),
    ("anthropic-agent-skills", "https://github.com/anthropics/skills.git"),
    ("claude-plugins-official", "https://github.com/anthropics/claude-plugins-official.git"),
    ("claude-code-lsps", "https://github.com/Piebald-AI/claude-code-lsps.git"),
    ("ui-ux-pro-max-skill", "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git"),
    ("thedotmack", "https://github.com/thedotmack/claude-mem.git"),
    ("openai-codex", "https://github.com/openai/codex-plugin-cc.git"),
    ("claude-hud", "jarrodwatts/claude-hud"),
];

pub const INSTALL_PLUGINS: &[&str] = &[
    "aib@lingmiaoai",
    "document-skills@anthropic-agent-skills",
    "pyright-lsp@claude-plugins-official",
    "typescript-lsp@claude-plugins-official",
    "frontend-design@claude-plugins-official",
    "ui-ux-pro-max@ui-ux-pro-max-skill",
    "claude-mem@thedotmack",
    "codex@openai-codex",
    "claude-hud@claude-hud",
];

pub const DISABLE_PLUGINS: &[&str] = &["example-skills@anthropic-agent-skills"];

pub const NPM_PACKAGES: &[&str] = &[
    "@anthropic-ai/claude-code",
    "@openai/codex",
    "happy",
    "acemcp-node",
];

#[derive(Serialize, Clone)]
pub struct CmdResult {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// 在登录 shell 环境下同步执行一条命令，返回结果（不抛错，由调用方判断 ok）
fn run_shell(cmd_line: &str) -> CmdResult {
    let shell = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(shell);
    crate::subprocess::configure_background_command(&mut cmd);
    cmd.arg(flag)
        .arg(cmd_line)
        .env("PATH", crate::app_settings::get_login_shell_path())
        .stdin(Stdio::null());
    match cmd.output() {
        Ok(out) => CmdResult {
            ok: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        },
        Err(e) => CmdResult { ok: false, stdout: String::new(), stderr: e.to_string() },
    }
}
```

- [ ] **Step 2: 注册模块到 lib.rs**

在 `src-tauri/src/lib.rs` 的 mod 区加（`mod lingmiao_apply;` 之后）：

```rust
mod lingmiao_init;
```

- [ ] **Step 3: 编译验证（含 dead_code 警告可接受）**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -15`
Expected: 编译成功（未使用常量/函数的 warning 正常，下个 Task 会用到）。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 灵妙初始化清单常量 + shell 执行助手"
```

## Task 2: 插件市场管理命令

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: 追加市场/插件命令**

在 `lingmiao_init.rs` 末尾追加。每个命令把单条 shell 结果或汇总返回前端，进度逐条经 event 推送：

```rust
use serde::Deserialize;
use tauri::Emitter;

#[derive(Serialize, Clone)]
struct StepProgress {
    label: String,
    ok: bool,
    detail: String,
}

fn emit(app: &tauri::AppHandle, event: &str, label: &str, ok: bool, detail: &str) {
    let _ = app.emit(
        event,
        StepProgress { label: label.to_string(), ok, detail: detail.to_string() },
    );
}

/// 列出已添加市场（返回原始 stdout，前端解析展示）
#[tauri::command]
pub async fn lingmiao_marketplace_list() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| run_shell("claude plugin marketplace list"))
        .await
        .map_err(|e| e.to_string())
}

/// 添加/更新全部市场 + 安装默认插件 + 禁用清单。进度事件名 "lingmiao-market-progress"
#[tauri::command]
pub async fn lingmiao_sync_marketplaces(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        for (name, url) in MARKETPLACES {
            let add = run_shell(&format!("claude plugin marketplace add {url}"));
            // add 已存在会失败，紧接着 update 兜底
            let _ = add;
            let upd = run_shell(&format!("claude plugin marketplace update {name}"));
            emit(&app, "lingmiao-market-progress", &format!("市场 {name}"), upd.ok || add.ok,
                 if upd.ok { &upd.stdout } else { &upd.stderr });
        }
        for plugin in INSTALL_PLUGINS {
            let r = run_shell(&format!("claude plugin install {plugin}"));
            emit(&app, "lingmiao-market-progress", &format!("安装 {plugin}"), r.ok,
                 if r.ok { &r.stdout } else { &r.stderr });
        }
        for plugin in DISABLE_PLUGINS {
            let r = run_shell(&format!("claude plugin disable {plugin}"));
            emit(&app, "lingmiao-market-progress", &format!("禁用 {plugin}"), r.ok,
                 if r.ok { &r.stdout } else { &r.stderr });
        }
        emit(&app, "lingmiao-market-progress", "完成", true, "全部市场与插件同步结束");
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct PluginAction {
    pub plugin: String,
    pub action: String, // install | uninstall | enable | disable
}

#[tauri::command]
pub async fn lingmiao_plugin_action(req: PluginAction) -> Result<CmdResult, String> {
    let allowed = ["install", "uninstall", "enable", "disable"];
    if !allowed.contains(&req.action.as_str()) {
        return Err(format!("不支持的操作: {}", req.action));
    }
    // plugin 名只允许 [A-Za-z0-9._@-]，防命令注入
    if !req.plugin.chars().all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c)) {
        return Err("插件名非法".to_string());
    }
    let line = format!("claude plugin {} {}", req.action, req.plugin);
    tokio::task::spawn_blocking(move || run_shell(&line))
        .await
        .map_err(|e| e.to_string())
}
```

> 安全：`lingmiao_plugin_action` 的 plugin 来自前端，已做字符白名单校验防注入（遵守 AGENTS.md）。`lingmiao_sync_marketplaces` 的 url/name 来自后端常量，可信。

- [ ] **Step 2: 注册 3 个命令**

在 `lib.rs` 的 `generate_handler![` 追加：

```rust
            lingmiao_init::lingmiao_marketplace_list,
            lingmiao_init::lingmiao_sync_marketplaces,
            lingmiao_init::lingmiao_plugin_action,
```

- [ ] **Step 3: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -15`
Expected: 编译成功。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 插件市场同步与单插件操作命令"
```

## Task 3: 分步系统初始化命令

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`
- Modify: `src-tauri/src/lib.rs`

每个初始化步骤一个独立命令（支持单步执行），各自返回 `CmdResult`。前端「一键全跑」依次调用。

- [ ] **Step 1: 追加各步骤命令**

在 `lingmiao_init.rs` 末尾追加：

```rust
const RTK_INSTALL_SCRIPT_URL: &str =
    "https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh";

/// 步骤：清理 ~/.claude 的 git 残留
#[tauri::command]
pub async fn lingmiao_init_cleanup_git() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let home = match crate::platform::home_dir() {
            Some(h) => h,
            None => return CmdResult { ok: false, stdout: String::new(), stderr: "无 home".into() },
        };
        let claude = home.join(".claude");
        let mut detail = String::new();
        for p in [claude.join(".git"), claude.join(".gitignore")] {
            if p.exists() {
                let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                detail.push_str(&format!("removed {}\n", p.display()));
            }
        }
        CmdResult { ok: true, stdout: detail, stderr: String::new() }
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：检测+安装 npm 全局包（逐个 npm install -g，已存在则 npm update -g）
#[tauri::command]
pub async fn lingmiao_init_npm_packages(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        for pkg in NPM_PACKAGES {
            let check = run_shell(&format!("npm list -g {pkg} --depth=0"));
            let line = if check.ok && check.stdout.contains(pkg) {
                format!("npm update -g {pkg}")
            } else {
                format!("npm install -g {pkg}")
            };
            let r = run_shell(&line);
            emit(&app, "lingmiao-init-progress", &format!("npm {pkg}"), r.ok,
                 if r.ok { &r.stdout } else { &r.stderr });
        }
        emit(&app, "lingmiao-init-progress", "npm 全局包", true, "完成");
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：agent-browser（npm 安装 + 下载 Chromium）
#[tauri::command]
pub async fn lingmiao_init_agent_browser() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        let install = run_shell("npm install -g agent-browser");
        if !install.ok {
            return install;
        }
        run_shell("agent-browser install")
    })
    .await
    .map_err(|e| e.to_string())
}

/// 步骤：RTK Token 压缩 CLI（curl 安装脚本）
#[tauri::command]
pub async fn lingmiao_init_rtk() -> Result<CmdResult, String> {
    let line = format!("curl -fsSL {RTK_INSTALL_SCRIPT_URL} | sh");
    tokio::task::spawn_blocking(move || run_shell(&line))
        .await
        .map_err(|e| e.to_string())
}

/// 步骤：LSP 环境（TS LSP via npm + python-lsp-server via pip）
#[tauri::command]
pub async fn lingmiao_init_lsp(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let ts = run_shell("npm install -g typescript-language-server typescript");
        emit(&app, "lingmiao-init-progress", "TypeScript LSP", ts.ok,
             if ts.ok { &ts.stdout } else { &ts.stderr });
        let py = run_shell("pip install python-lsp-server");
        emit(&app, "lingmiao-init-progress", "Python LSP", py.ok,
             if py.ok { &py.stdout } else { &py.stderr });
    })
    .await
    .map_err(|e| e.to_string())
}
```

> 注：claude-mem 记忆系统的「安装插件」已含在 Task 2 的 INSTALL_PLUGINS（`claude-mem@thedotmack`）；其本地 worker 服务的启动归 Phase 3（开发工具）。故此处初始化步骤不重复装 claude-mem 插件。

- [ ] **Step 2: 注册 5 个命令**

在 `lib.rs` 的 `generate_handler![` 追加：

```rust
            lingmiao_init::lingmiao_init_cleanup_git,
            lingmiao_init::lingmiao_init_npm_packages,
            lingmiao_init::lingmiao_init_agent_browser,
            lingmiao_init::lingmiao_init_rtk,
            lingmiao_init::lingmiao_init_lsp,
```

- [ ] **Step 3: 加纯函数测试（plugin 名校验）**

在 `lingmiao_init.rs` 末尾追加测试，验证命令注入防护：

```rust
#[cfg(test)]
mod tests {
    fn valid_plugin(name: &str) -> bool {
        name.chars().all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c))
    }

    #[test]
    fn test_plugin_name_validation() {
        assert!(valid_plugin("aib@lingmiaoai"));
        assert!(valid_plugin("claude-hud@claude-hud"));
        assert!(!valid_plugin("foo; rm -rf /"));
        assert!(!valid_plugin("a && b"));
    }
}
```

> 注：测试内复制校验逻辑（与 `lingmiao_plugin_action` 内联校验一致），因原逻辑是内联表达式而非独立函数。若实施时把校验抽成 `pub(crate) fn is_valid_plugin_name`，测试改为直接调用它，避免重复。

- [ ] **Step 4: 编译 + 测试**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10 && cargo +stable test --lib lingmiao_init`
Expected: 编译成功，`test_plugin_name_validation ... ok`。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(backend): 分步系统初始化命令（git/npm/browser/rtk/lsp）"
```

## Task 4: 前端 — 注册「灵妙体系」section 与两页

**Files:**
- Modify: `src/components/app-settings/types.ts`
- Modify: `src/components/AppSettingsDialog.tsx`

- [ ] **Step 1: 扩展 NavKey 与 NavSection**

`src/components/app-settings/types.ts`：

NavKey 末尾加两项：
```typescript
export type NavKey = "general" | "theme" | "fonts" | "shortcuts" | "skills" | "about" | "claude" | "codex" | "account" | "lingmiao-init" | "lingmiao-market";
```

NavSection 加 `lingmiao`：
```typescript
export type NavSection = "application" | "agents" | "lingmiao" | "about";
```

- [ ] **Step 2: 在 AppSettingsDialog 注册 section 与导航项**

`src/components/AppSettingsDialog.tsx`：

2a. import 区加：
```tsx
import { LingmiaoInitPanel } from "./app-settings/LingmiaoInitPanel";
import { LingmiaoMarketplacePanel } from "./app-settings/LingmiaoMarketplacePanel";
import { Boxes, Store } from "lucide-react";
```

2b. `NAV_ITEMS` 在 about 项之前插入两项：
```tsx
  { key: "lingmiao-init", labelKey: "环境初始化", section: "lingmiao", icon: Boxes },
  { key: "lingmiao-market", labelKey: "插件市场", section: "lingmiao", icon: Store },
```

2c. `SECTION_ORDER` 加 `lingmiao`（在 agents 与 about 之间）：
```tsx
const SECTION_ORDER: NavSection[] = ["application", "agents", "lingmiao", "about"];
```

2d. 渲染分支：在 `activeNav === "account" ?` 分支之后加：
```tsx
          ) : activeNav === "lingmiao-init" ? (
            <LingmiaoInitPanel key="lingmiao-init" />
          ) : activeNav === "lingmiao-market" ? (
            <LingmiaoMarketplacePanel key="lingmiao-market" />
```

> 注：若 `AppSettingsDialog` 对 section 有 label 显示（如分组标题），需为 `lingmiao` section 补一个标题文案「灵妙体系」。实施时查 SECTION_ORDER 的渲染处确认是否需要。

- [ ] **Step 3: 临时占位编译验证**

先建两个最小占位组件以便编译（下个 Task 替换为完整实现）：

Create `src/components/app-settings/LingmiaoInitPanel.tsx`:
```tsx
export function LingmiaoInitPanel() {
  return <div key="lingmiao-init" style={{ padding: 20 }}>环境初始化</div>;
}
```
Create `src/components/app-settings/LingmiaoMarketplacePanel.tsx`:
```tsx
export function LingmiaoMarketplacePanel() {
  return <div key="lingmiao-market" style={{ padding: 20 }}>插件市场</div>;
}
```

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功，设置弹框出现「灵妙体系」组两页。

- [ ] **Step 4: 提交**

```bash
git add src/components/app-settings/types.ts src/components/AppSettingsDialog.tsx src/components/app-settings/LingmiaoInitPanel.tsx src/components/app-settings/LingmiaoMarketplacePanel.tsx
git commit -m "feat(ui): 注册灵妙体系 section（环境初始化 + 插件市场）"
```

## Task 5: 插件市场页完整实现

**Files:**
- Modify: `src/components/app-settings/LingmiaoMarketplacePanel.tsx`

- [ ] **Step 1: 替换为完整实现**

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface CmdResult { ok: boolean; stdout: string; stderr: string; }
interface StepProgress { label: string; ok: boolean; detail: string; }

export function LingmiaoMarketplacePanel() {
  const [list, setList] = useState<string>("");
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<StepProgress[]>([]);

  const refresh = () => {
    invoke<CmdResult>("lingmiao_marketplace_list")
      .then((r) => setList(r.stdout || r.stderr))
      .catch((e) => setList(String(e)));
  };

  useEffect(() => {
    refresh();
    const un = listen<StepProgress>("lingmiao-market-progress", (e) => {
      setProgress((p) => [...p, e.payload]);
    });
    return () => { un.then((f) => f()); };
  }, []);

  const sync = async () => {
    setSyncing(true);
    setProgress([]);
    try {
      await invoke("lingmiao_sync_marketplaces");
      refresh();
    } catch (e) {
      setProgress((p) => [...p, { label: "错误", ok: false, detail: String(e) }]);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div key="lingmiao-market" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>插件市场</div>
      <button onClick={sync} disabled={syncing} style={{ padding: "6px 14px", alignSelf: "flex-start" }}>
        {syncing ? "同步中…" : "更新全部市场 + 同步插件"}
      </button>

      {progress.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflow: "auto" }}>
          {progress.map((p, i) => (
            <div key={i} style={{ fontSize: 12, color: p.ok ? "var(--text-success, #3fb950)" : "var(--text-error, #f85149)" }}>
              {p.ok ? "✓" : "✗"} {p.label}
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginTop: 8 }}>已添加市场</div>
      <pre style={{ fontSize: 11, background: "var(--bg-sidebar)", padding: 10, borderRadius: 6, overflow: "auto", maxHeight: 240, color: "var(--text-primary)" }}>
        {list || "（点击上方按钮同步）"}
      </pre>
    </div>
  );
}
```

> 注：`@tauri-apps/api/event` 的 `listen` 在本项目其它组件已用过（grep `listen(` 确认 import 路径）。事件名 `lingmiao-market-progress` 与后端 Task 2 一致。

- [ ] **Step 2: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功。

- [ ] **Step 3: 提交**

```bash
git add src/components/app-settings/LingmiaoMarketplacePanel.tsx
git commit -m "feat(ui): 插件市场页（同步 + 进度 + 列表）"
```

## Task 6: 环境初始化分步页完整实现

**Files:**
- Modify: `src/components/app-settings/LingmiaoInitPanel.tsx`

- [ ] **Step 1: 替换为完整实现**

每步一行，可单步执行，也可「一键全跑」。步骤与后端命令一一对应。

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface CmdResult { ok: boolean; stdout: string; stderr: string; }
type Status = "idle" | "running" | "ok" | "error";

interface Step {
  key: string;
  label: string;
  command: string;          // tauri 命令名
  emitsProgress?: boolean;  // true=经事件推进度，无单一 CmdResult 返回
}

const STEPS: Step[] = [
  { key: "git", label: "Git 残留清理", command: "lingmiao_init_cleanup_git" },
  { key: "npm", label: "npm 全局包", command: "lingmiao_init_npm_packages", emitsProgress: true },
  { key: "market", label: "插件市场 + 默认插件", command: "lingmiao_sync_marketplaces", emitsProgress: true },
  { key: "browser", label: "agent-browser", command: "lingmiao_init_agent_browser" },
  { key: "rtk", label: "RTK Token 压缩", command: "lingmiao_init_rtk" },
  { key: "lsp", label: "LSP 环境", command: "lingmiao_init_lsp", emitsProgress: true },
];

export function LingmiaoInitPanel() {
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [runningAll, setRunningAll] = useState(false);

  useEffect(() => {
    const handlers = ["lingmiao-init-progress", "lingmiao-market-progress"].map((ev) =>
      listen<{ label: string; ok: boolean; detail: string }>(ev, (e) => {
        setLogs((l) => [...l, `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}`]);
      })
    );
    return () => { handlers.forEach((h) => h.then((f) => f())); };
  }, []);

  const runStep = async (step: Step): Promise<boolean> => {
    setStatus((s) => ({ ...s, [step.key]: "running" }));
    try {
      if (step.emitsProgress) {
        await invoke(step.command);
        setStatus((s) => ({ ...s, [step.key]: "ok" }));
        return true;
      }
      const r = await invoke<CmdResult>(step.command);
      setStatus((s) => ({ ...s, [step.key]: r.ok ? "ok" : "error" }));
      setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${step.label}: ${r.ok ? r.stdout.slice(0, 200) : r.stderr.slice(0, 200)}`]);
      return r.ok;
    } catch (e) {
      setStatus((s) => ({ ...s, [step.key]: "error" }));
      setLogs((l) => [...l, `✗ ${step.label}: ${e}`]);
      return false;
    }
  };

  const runAll = async () => {
    setRunningAll(true);
    setLogs([]);
    for (const step of STEPS) {
      await runStep(step);
    }
    setRunningAll(false);
  };

  const dot = (st: Status) =>
    st === "ok" ? "#3fb950" : st === "error" ? "#f85149" : st === "running" ? "#d29922" : "var(--border-dim)";

  return (
    <div key="lingmiao-init" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>环境初始化</div>
        <button onClick={runAll} disabled={runningAll} style={{ padding: "6px 14px" }}>
          {runningAll ? "执行中…" : "一键全跑"}
        </button>
      </div>

      {STEPS.map((step) => (
        <div key={step.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: dot(status[step.key] ?? "idle") }} />
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{step.label}</span>
          <button onClick={() => runStep(step)} disabled={runningAll || status[step.key] === "running"} style={{ padding: "4px 10px", fontSize: 12 }}>
            执行
          </button>
        </div>
      ))}

      {logs.length > 0 && (
        <pre style={{ fontSize: 11, background: "var(--bg-sidebar)", padding: 10, borderRadius: 6, overflow: "auto", maxHeight: 260, color: "var(--text-primary)" }}>
          {logs.join("\n")}
        </pre>
      )}
    </div>
  );
}
```

- [ ] **Step 2: 构建验证**

Run: `npm run build 2>&1 | tail -10`
Expected: 构建成功。

- [ ] **Step 3: 提交**

```bash
git add src/components/app-settings/LingmiaoInitPanel.tsx
git commit -m "feat(ui): 环境初始化分步页（单步 + 一键全跑 + 日志）"
```

## Task 7: 端到端验证

- [ ] **Step 1: 全量编译 + 测试**

Run: `cd src-tauri && cargo +stable test --lib lingmiao_init && cd .. && npm run build 2>&1 | tail -10`
Expected: Rust 测试 pass，前端构建成功。

- [ ] **Step 2: 启动走查**

Run: `npm run tauri dev`（后台）
手动验证：
1. 设置弹框出现「灵妙体系」组，含「环境初始化」「插件市场」两页。
2. 插件市场页 → 点「更新全部市场 + 同步插件」→ 进度逐条出现，结束后市场列表刷新（需联网 + 已装 claude CLI）。
3. 环境初始化页 → 单步点「执行」各步骤状态点变色；「一键全跑」依次执行并输出日志。
4. 「Git 残留清理」执行后 `~/.claude/.git` 不存在（若原本有）。

> 若环境缺 claude CLI / 网络受限，至少验证 UI 渲染、单步可点击、错误态正确显示红点+日志。无法真机联网验证时在此标注。

- [ ] **Step 3: 无回归检查**

确认 Phase 1 的 account 页、agents 子页一键应用按钮仍正常。

---

## 待确认项

1. ~~lingmiaoai 市场 URL~~ **已敲定**：`MARKETPLACES` 里 lingmiaoai 用 production URL `https://cnb.cool/lingmiaoai/lingmiao-marketplace.git`（development 渠道为 `cnb.cool/lingmiaoai.com/CC/lingmiao-marketplace.git`，本期不做渠道切换；将来如需，加下拉 + 后端 channel 参数）。
2. **agent-browser 安装命令**：用 `npm install -g agent-browser` + `agent-browser install`（来自插件 systemInitPanel.ts:1208）。若包名/子命令有变，调整 `lingmiao_init_agent_browser`。
3. **section 标题渲染**：`lingmiao` section 是否需要分组标题文案，取决于 AppSettingsDialog 现有 SECTION_ORDER 渲染逻辑（Task 4 Step 2 已标注实施时确认）。

---

## 自检记录（writing-plans self-review）

**1. Spec 覆盖（设计文档 §6/§7/§8）**
- §6 系统初始化步骤（git/npm/agent-browser/claude-mem/RTK/LSP）→ Task 3 + Task 6 ✓（claude-mem 插件装在 Task 2 清单，worker 启动归 Phase 3，已注明）
- §7 插件市场（列表/同步/单插件操作）→ Task 2 + Task 5 ✓
- §8 清单（npm/8市场/9插件/禁用）→ Task 1 常量 ✓
- §6.4 进度经 event 推前端 → emit + listen 已实现 ✓

**2. Placeholder 扫描**：无 TBD/TODO；所有步骤含完整代码与预期输出；需现场确认项（市场 URL、agent-browser 命令、section 标题）显式标注并给默认值，非占位。

**3. 类型一致性**：
- 后端命令名贯穿：`lingmiao_marketplace_list`/`lingmiao_sync_marketplaces`/`lingmiao_plugin_action`/`lingmiao_init_cleanup_git`/`lingmiao_init_npm_packages`/`lingmiao_init_agent_browser`/`lingmiao_init_rtk`/`lingmiao_init_lsp`，前端 STEPS.command 与之一一对应 ✓
- 事件名：后端 emit `lingmiao-market-progress`/`lingmiao-init-progress`，前端 listen 一致 ✓
- `CmdResult { ok, stdout, stderr }` 后端定义与前端 interface 一致 ✓
- `crate::app_settings::get_login_shell_path()`、`crate::subprocess::configure_background_command`、`crate::platform::home_dir()` 均经源码核实存在 ✓
- `tauri::Emitter` trait 需 import 才能用 `app.emit`（Task 2 已含 `use tauri::Emitter;`）✓

