# 从 Git 导入项目 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在 APP 内输入 Git 地址、选一个父目录，APP 自动 `git clone` 到 `父目录/仓库名`，克隆成功后自动导入并打开该项目。

**Architecture:** 后端新增 `clone_repository` Tauri 命令（只负责 clone 并返回完整路径），复用现有 `run_git_with_timeout` 执行器；前端新增 `GitImportDialog` 组件收集 URL/父目录并调用命令，成功后复用从 `handleOpen` 抽出的 `importProjectByPath` 完成导入。边界：clone 是后端职责，导入是前端职责，互不越界。

**Tech Stack:** Rust + Tauri 2（后端）· React 19 + TypeScript（前端）· vitest（前端测试）· cargo test（后端测试）

## Global Constraints

- Rust 编译与测试**必须**加 `+stable`（`cargo +stable test`）——默认 nightly 会因 pathfinder_simd 报错。
- 新后端命令**必须**在 `src-tauri/src/lib.rs` 的 `invoke_handler!`（`generate_handler![...]`）列表注册，否则前端 invoke 报 "command not found"。
- 后端 clone 命令**必须**用 `git clone -- <url> <repo_name>` 形式：`--` 分隔符防止以 `-` 开头的 URL 被解析为 git 参数；args 以数组传参，不经 shell。
- clone 超时默认 **600 秒**，超时 kill 子进程（`run_git_with_timeout` 已内建 `kill_on_drop`）。
- 前端样式**只**用集中样式对象 `s.xxx`（定义在 `src/styles/dialogs.ts`），**禁止** `style={{...}}` 字面量行内样式；动态态（loading/disabled/hover）用条件选择 `cond ? s.keyA : s.keyB` + `disabled` 属性，与 `BranchBar.tsx` / `ProjectRailActions.tsx` 现有模式一致。
- 所有用户可见文案走 `useI18n` 的 `t()`，新增 key **必须**同时补 `en` 与 `zh` 两个 block（`src/i18n.tsx`）。
- Tauri invoke 参数用 camelCase，自动映射到 Rust 命令的 snake_case 形参（`{ gitUrl, parentDir }` → `git_url, parent_dir`）。
- `Project` / `Task` 数据结构**不变**，无 schema 迁移。不触及任何 PTY / 终端 / IME / 会话路径（终端性能红线不涉及）。

## File Structure

- **Create** `src-tauri/src/git.rs` 内新增函数（同文件，非新文件）：`derive_repo_name`、`build_clone_args`、`clone_repository`。
- **Modify** `src-tauri/src/lib.rs`：`generate_handler![]` 注册 `git::clone_repository`。
- **Create** `src/utils/gitUrl.ts`：前端纯函数 `deriveRepoName`（预览与单测共用）。
- **Create** `src/test/gitUrl.test.ts`：`deriveRepoName` vitest 单测。
- **Create** `src/components/GitImportDialog.tsx`：导入对话框组件（独立 dialog，参照根目录 `SettingsDialog.tsx` 先例，单文件 < 400 行）。
- **Modify** `src/styles/dialogs.ts`：新增对话框所需样式 key。
- **Modify** `src/i18n.tsx`：新增 `gitImport.*` 文案（en + zh）。
- **Modify** `src/App.tsx`：抽出 `importProjectByPath`、新增 `gitImportOpen` 状态与 `handleImportGit`、重构 `handleOpen`、渲染 `<GitImportDialog>`、下传 `onImportGit`。
- **Modify** `src/components/WelcomePage.tsx`：空态 `WelcomeEmpty` 与正常态 `actionRow` 各加「从 Git 导入」按钮，新增 `onImportGit` prop。
- **Modify** `src/components/ProjectPage.tsx`：透传 `onImportGit` 给 `ProjectRail`。
- **Modify** `src/components/ProjectRail.tsx` + `src/components/project-rail/ProjectRailActions.tsx`：新增「从 Git 导入」入口按钮与 `onImportGit` prop。

---

### Task 1: 后端仓库名推导与 clone 参数构造（纯函数）

**Files:**
- Modify: `src-tauri/src/git.rs`（在文件末尾 `#[cfg(test)]` 之前新增两个函数；在 `mod tests` 内新增测试）

**Interfaces:**
- Consumes: 无（纯函数，无外部依赖）
- Produces:
  - `pub(crate) fn derive_repo_name(url: &str) -> Result<String, String>` — 从 Git URL 推导仓库目录名，非法返回 Err
  - `fn build_clone_args(url: &str, repo_name: &str) -> Vec<String>` — 构造 `["clone","--",url,repo_name]`

- [ ] **Step 1: 写失败测试**

在 `src-tauri/src/git.rs` 的 `mod tests` 的 `use super::{...}` 列表末尾追加 `build_clone_args, derive_repo_name,`（保持字母序不强制，但两个名字都要 import）。然后在 `mod tests` 内（`unborn_repository_...` 测试之后、`}` 闭合之前）追加：

```rust
    #[test]
    fn derive_repo_name_handles_various_url_shapes() {
        assert_eq!(derive_repo_name("https://github.com/foo/bar.git").unwrap(), "bar");
        assert_eq!(derive_repo_name("https://github.com/foo/bar").unwrap(), "bar");
        assert_eq!(derive_repo_name("git@github.com:foo/bar.git").unwrap(), "bar");
        assert_eq!(derive_repo_name("https://github.com/foo/bar/").unwrap(), "bar");
        assert_eq!(derive_repo_name("ssh://git@host:22/foo/baz.git").unwrap(), "baz");
        assert_eq!(derive_repo_name("git@github.com:solo.git").unwrap(), "solo");
        assert_eq!(derive_repo_name("https://host/foo/bar.git?ref=main").unwrap(), "bar");
    }

    #[test]
    fn derive_repo_name_rejects_empty_and_traversal() {
        assert!(derive_repo_name("").is_err());
        assert!(derive_repo_name("   ").is_err());
        assert!(derive_repo_name("/").is_err());
        assert!(derive_repo_name("https://host/..").is_err());
    }

    #[test]
    fn build_clone_args_puts_dashdash_before_url() {
        let args = build_clone_args("-x-malicious-url", "repo");
        assert_eq!(args, vec!["clone", "--", "-x-malicious-url", "repo"]);
        let dd = args.iter().position(|a| a == "--").unwrap();
        let url_pos = args.iter().position(|a| a == "-x-malicious-url").unwrap();
        assert!(dd < url_pos, "-- 必须排在 url 之前");
    }
```

- [ ] **Step 2: 运行测试验证失败**

Run: `cd src-tauri && cargo +stable test --lib git::tests::derive_repo_name 2>&1 | tail -20`
Expected: 编译失败，`cannot find function derive_repo_name` / `build_clone_args`。

- [ ] **Step 3: 写实现**

在 `src-tauri/src/git.rs` 中，紧接 `run_git_check` 函数之后（约 125 行附近）、`git_command_error` 之前，新增：

```rust
/// 从 Git URL 推导仓库目录名。与前端 deriveRepoName 规则保持一致：
/// 去 query/fragment → 去尾斜杠 → 取末段（按 / \ : 分隔）→ 去 .git 后缀。
/// 结果为空或等于危险名（含 ..）时返回 Err，防止逃逸出父目录。
pub(crate) fn derive_repo_name(url: &str) -> Result<String, String> {
    let mut s = url.trim();
    if let Some(idx) = s.find(['?', '#']) {
        s = &s[..idx];
    }
    let s = s.trim_end_matches(['/', '\\']);
    let last = s
        .rsplit(|c| c == '/' || c == '\\' || c == ':')
        .next()
        .unwrap_or("");
    let name = last.strip_suffix(".git").unwrap_or(last).trim();
    if name.is_empty() || name == ".." || name == "." {
        return Err("无法从该 Git 地址推导出有效的仓库名".to_string());
    }
    Ok(name.to_string())
}

/// 构造 git clone 参数。`--` 分隔符防止以 `-` 开头的 URL 被解析成 git 参数。
fn build_clone_args(url: &str, repo_name: &str) -> Vec<String> {
    vec![
        "clone".to_string(),
        "--".to_string(),
        url.to_string(),
        repo_name.to_string(),
    ]
}
```

- [ ] **Step 4: 运行测试验证通过**

Run: `cd src-tauri && cargo +stable test --lib git::tests::derive_repo_name git::tests::build_clone 2>&1 | tail -20`
Expected: 3 个测试 PASS（`derive_repo_name_handles_various_url_shapes`、`derive_repo_name_rejects_empty_and_traversal`、`build_clone_args_puts_dashdash_before_url`）。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/git.rs
git commit -m "feat(git): add derive_repo_name and build_clone_args helpers"
```

---

### Task 2: 后端 `clone_repository` Tauri 命令

**Files:**
- Modify: `src-tauri/src/git.rs`（新增 `clone_repository` 命令 + 一个 `#[test]` 集成测试）
- Modify: `src-tauri/src/lib.rs:225`（在 `git::worktree_diff_stats,` 之后注册 `git::clone_repository,`）

**Interfaces:**
- Consumes: `derive_repo_name`、`build_clone_args`（Task 1）；`run_git_with_timeout`（现有，签名 `async fn(project_path: String, args: Vec<String>, timeout: Duration) -> Result<Output, String>`，内部对 cwd 做 `validate_project_path` 校验，要求 cwd 已存在）；`git_command_error`（现有）
- Produces: `pub async fn clone_repository(git_url: String, parent_dir: String) -> Result<String, String>` — 返回克隆后仓库的绝对路径字符串

> **Global Constraints 提醒**：cwd 传父目录（已存在，满足 `run_git_with_timeout` 内部校验）；`target` 不作为 cwd。返回路径用 `parent.join(name)` 的字符串形式（不 canonicalize，保持与用户所选父目录一致的表现）。

- [ ] **Step 1: 写失败的集成测试**

在 `src-tauri/src/git.rs` 的 `mod tests` 内追加（`derive_repo_name`/`build_clone_args` 测试之后）。先在 `use super::{...}` 追加 `clone_repository,`：

```rust
    #[tokio::test]
    async fn clone_repository_clones_local_bare_repo_and_returns_path() {
        // 建一个带一次提交的源 repo，再做成 bare，用 file:// clone
        let src = TempRepo::new();
        let src_path = src.path_string();
        fs::write(src.path.join("readme.md"), "hi").unwrap();
        run_git_check(&src_path, &["add", "."]).unwrap();
        run_git_check(&src_path, &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"]).unwrap();

        let parent = std::env::temp_dir().join(format!("lingmiao-clone-parent-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&parent).unwrap();
        let parent_str = parent.to_str().unwrap().to_string();
        let url = format!("file://{}", src_path);

        // 源目录名即推导出的 repo 名
        let expected_name = derive_repo_name(&url).unwrap();
        let result = clone_repository(url, parent_str.clone()).await.unwrap();

        assert_eq!(result, parent.join(&expected_name).to_str().unwrap());
        assert!(parent.join(&expected_name).join("readme.md").exists());
        let _ = fs::remove_dir_all(&parent);
    }

    #[tokio::test]
    async fn clone_repository_errors_when_target_exists() {
        let parent = std::env::temp_dir().join(format!("lingmiao-clone-exists-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(parent.join("bar")).unwrap();
        let err = clone_repository(
            "https://github.com/foo/bar.git".to_string(),
            parent.to_str().unwrap().to_string(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("已存在"), "错误信息应说明目标已存在，实际：{}", err);
        let _ = fs::remove_dir_all(&parent);
    }

    #[tokio::test]
    async fn clone_repository_errors_when_parent_missing() {
        let err = clone_repository(
            "https://github.com/foo/bar.git".to_string(),
            "/nonexistent-parent-xyz-123".to_string(),
        )
        .await
        .unwrap_err();
        assert!(!err.is_empty());
    }
```

- [ ] **Step 2: 运行测试验证失败**

Run: `cd src-tauri && cargo +stable test --lib git::tests::clone_repository 2>&1 | tail -20`
Expected: 编译失败，`cannot find function clone_repository`。

- [ ] **Step 3: 实现 `clone_repository` 命令**

在 `src-tauri/src/git.rs` 中新增（建议紧邻 `git_pull` 之后，与其它 git 命令同区）：

```rust
/// 克隆远程 Git 仓库到 `parent_dir/<推导仓库名>`，返回克隆后仓库的绝对路径。
///
/// 认证依赖本机 git 环境（凭证助手 / SSH agent / ~/.gitconfig），本命令不做凭证管理。
/// 不支持取消，仅有超时保护。目标目录已存在时报错，不覆盖不合并。
#[tauri::command]
pub async fn clone_repository(git_url: String, parent_dir: String) -> Result<String, String> {
    // 1. 父目录校验：绝对路径 + 存在 + 是目录
    let parent = std::path::Path::new(&parent_dir);
    if !parent.is_absolute() {
        return Err("父目录必须是绝对路径".to_string());
    }
    if !parent.is_dir() {
        return Err(format!("父目录不存在或不是目录：{}", parent_dir));
    }

    // 2. 推导仓库名（内部已拒绝含 / \ .. 的非法名）
    let repo_name = derive_repo_name(&git_url)?;

    // 3. 目标存在性检查
    let target = parent.join(&repo_name);
    if target.exists() {
        return Err(format!("目标目录已存在：{}", target.to_string_lossy()));
    }

    // 4. clone：cwd=父目录（已存在，满足 run_git_with_timeout 内部校验），
    //    target 名作为最后一个位置参数；-- 分隔防参数注入。
    let args = build_clone_args(&git_url, &repo_name);
    let output =
        run_git_with_timeout(parent_dir.clone(), args, std::time::Duration::from_secs(600)).await?;
    if !output.status.success() {
        return Err(git_command_error(&output, "git clone 失败"));
    }

    // 5. 返回目标绝对路径（与用户所选父目录表现一致，不 canonicalize）
    target
        .to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "克隆路径包含非法字符".to_string())
}
```

- [ ] **Step 4: 注册命令**

在 `src-tauri/src/lib.rs` 的 `generate_handler!` 列表中，`git::worktree_diff_stats,`（第 225 行）之后加一行：

```rust
            git::worktree_diff_stats,
            git::clone_repository,
```

- [ ] **Step 5: 运行测试验证通过**

Run: `cd src-tauri && cargo +stable test --lib git::tests::clone_repository 2>&1 | tail -20`
Expected: 3 个测试全部 PASS（`clone_repository_clones_local_bare_repo_and_returns_path`、`clone_repository_errors_when_target_exists`、`clone_repository_errors_when_parent_missing`）。

- [ ] **Step 6: 编译整体后端确认无警告失败**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -15`
Expected: 编译成功，无 error。

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/git.rs src-tauri/src/lib.rs
git commit -m "feat(git): add clone_repository command for git import"
```

---

### Task 3: 前端 `deriveRepoName` 纯函数 + 单测

**Files:**
- Create: `src/utils/gitUrl.ts`
- Test: `src/test/gitUrl.test.ts`

**Interfaces:**
- Consumes: 无（独立纯函数，规则与 Task 1 的后端 `derive_repo_name` 逐一对齐）。
- Produces: `deriveRepoName(url: string): string | null` —— 供 Task 4 的 `GitImportDialog` 预览目标路径、判定可否提交。可推导时返回仓库名（不含 `.git`），无法推导返回 `null`。

**行为契约（与后端 Task 1 完全一致，以下用例为权威规格）：**

| 输入 | 输出 |
|------|------|
| `https://github.com/foo/bar.git` | `"bar"` |
| `https://github.com/foo/bar` | `"bar"` |
| `git@github.com:foo/bar.git` | `"bar"` |
| `https://github.com/foo/bar/` | `"bar"` |
| `ssh://git@host:22/foo/baz.git` | `"baz"` |
| `git@github.com:bar.git` | `"bar"` |
| `https://github.com/foo/bar.git?ref=x#frag` | `"bar"` |
| `"  https://github.com/foo/bar.git  "` | `"bar"` |
| `""` / `"   "` | `null` |
| `https://` （只有 scheme/host，无仓库路径） | `null` |
| `/` （纯斜杠） | `null` |
| `https://github.com/foo/..` | `null` |

- [ ] **Step 1: 写失败测试**

Create `src/test/gitUrl.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { deriveRepoName } from "../utils/gitUrl";

describe("deriveRepoName", () => {
  it("https 去 .git 后缀", () => {
    expect(deriveRepoName("https://github.com/foo/bar.git")).toBe("bar");
  });
  it("https 无 .git 后缀", () => {
    expect(deriveRepoName("https://github.com/foo/bar")).toBe("bar");
  });
  it("scp-like（git@host:foo/bar.git）", () => {
    expect(deriveRepoName("git@github.com:foo/bar.git")).toBe("bar");
  });
  it("scp-like 无路径斜杠（git@host:bar.git）", () => {
    expect(deriveRepoName("git@github.com:bar.git")).toBe("bar");
  });
  it("尾斜杠", () => {
    expect(deriveRepoName("https://github.com/foo/bar/")).toBe("bar");
  });
  it("ssh 带端口", () => {
    expect(deriveRepoName("ssh://git@host:22/foo/baz.git")).toBe("baz");
  });
  it("剥离 query / fragment", () => {
    expect(deriveRepoName("https://github.com/foo/bar.git?ref=x#frag")).toBe("bar");
  });
  it("去首尾空白", () => {
    expect(deriveRepoName("  https://github.com/foo/bar.git  ")).toBe("bar");
  });
  it("空串 / 纯空白返回 null", () => {
    expect(deriveRepoName("")).toBeNull();
    expect(deriveRepoName("   ")).toBeNull();
  });
  it("只有 scheme/host、无仓库路径返回 null", () => {
    expect(deriveRepoName("https://")).toBeNull();
    expect(deriveRepoName("/")).toBeNull();
  });
  it("含 .. 返回 null", () => {
    expect(deriveRepoName("https://github.com/foo/..")).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试验证失败**

Run: `pnpm test -- src/test/gitUrl.test.ts`
Expected: FAIL —— 无法解析 `../utils/gitUrl`（模块不存在）。

- [ ] **Step 3: 写最小实现**

Create `src/utils/gitUrl.ts`:

```typescript
/**
 * 从 Git 远程 URL 推导仓库名（不含 .git 后缀）。
 * 规则须与后端 src-tauri/src/git.rs::derive_repo_name 完全一致。
 * 无法推导（空、末段空、含非法路径字符）时返回 null。
 */
export function deriveRepoName(url: string): string | null {
  let s = url.trim();
  if (!s) return null;

  // 剥离 query / fragment
  const q = s.search(/[?#]/);
  if (q !== -1) s = s.slice(0, q);

  // 去尾斜杠（同时处理 / 与 \）
  s = s.replace(/[/\\]+$/, "");
  if (!s) return null;

  // scp-like（git@host:foo/bar）：先切掉 `:` 之前的 host 段，
  // 但要避开 scheme 的 `://`。取最后一个路径分隔符（/ \ :）之后的部分。
  const lastSep = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"), s.lastIndexOf(":"));
  let name = lastSep === -1 ? s : s.slice(lastSep + 1);

  // 去 .git 后缀（大小写不敏感）
  name = name.replace(/\.git$/i, "");

  if (!name || name === "." || name === "..") return null;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return null;

  return name;
}
```

- [ ] **Step 4: 运行测试验证通过**

Run: `pnpm test -- src/test/gitUrl.test.ts`
Expected: PASS（11 个用例全绿）。

- [ ] **Step 5: Commit**

```bash
git add src/utils/gitUrl.ts src/test/gitUrl.test.ts
git commit -m "feat(git): add deriveRepoName util for git import preview"
```

---

### Task 4: App.tsx 抽出 `importProjectByPath`（纯重构，行为不变）

把 `handleOpen` 里"拿到路径之后"的导入尾段抽成可复用函数，供本地打开与后续 clone 成功共用。本 Task 是无行为变更的安全重构，可独立评审、独立提交，不依赖对话框组件（组件在 Task 5，接线在 Task 6）。

**Files:**
- Modify: `src/App.tsx`（新增 `importProjectByPath`；改写 `handleOpen` 复用它）

**Interfaces:**
- Consumes: `deriveProjectName(path)`（`App.tsx` 现有，第 63 行）、现有 `persistProjects` / `setActiveProject` / `mountProject` / `updateProjectView` / `createDefaultProjectViewState`
- Produces:
  - `importProjectByPath(path: string): void` — 复用的导入尾段（查重/建 Project/persist/setActive/mount/updateView/init_config/sync_gitignore）。Task 6 的 clone 成功回调也会调用它。

- [ ] **Step 1: 抽出 `importProjectByPath`**

在 `App.tsx` 现有 `handleOpen`（约第 645 行）**之前**新增函数。把 `handleOpen` 第 649-667 行的尾段原样搬入（逻辑不变，仅参数化 path）：

```tsx
  function importProjectByPath(path: string) {
    const existing = projects.find((p) => p.path === path);
    const project: Project = existing
      ? { ...existing, lastOpenedAt: Date.now() }
      : { id: `${Date.now()}`, name: deriveProjectName(path), path, lastOpenedAt: Date.now() };
    setProjects((prev) => {
      const next = existing
        ? prev.map((p) => (p.path === path ? project : p))
        : [project, ...prev];
      persistProjects(next, showToast, formatSaveProjectsError);
      return next;
    });
    setActiveProject(project);
    mountProject(project.id);
    updateProjectView(project.id, createDefaultProjectViewState());
    invoke("init_project_config", { projectPath: path }).catch((e: unknown) => {
      showToast(t("toast.initProjectConfigFailed", { error: String(e) }), "warning");
    });
    invoke("sync_project_gitignore", { projectPath: path }).catch(() => {});
  }
```

- [ ] **Step 2: 改写 `handleOpen` 复用它**

把 `handleOpen`（第 645-668 行）整体替换为：

```tsx
  async function handleOpen() {
    const selected = await openDialog({ directory: true, multiple: false });
    if (!selected) return;
    importProjectByPath(selected as string);
  }
```

- [ ] **Step 3: 类型检查确认重构不破坏编译**

Run: `pnpm build 2>&1 | tail -15`
Expected: `tsc` 通过、Vite 打包成功，无 error。（纯重构，行为等价：`handleOpen` 现委托 `importProjectByPath`，其它调用点不变。）

- [ ] **Step 4: 运行前端测试确认无回归**

Run: `pnpm test 2>&1 | tail -15`
Expected: 现有测试全部 PASS（本 Task 未加新测试；`deriveRepoName` 单测在 Task 3 已就位）。

- [ ] **Step 5: Commit**

```bash
git add src/App.tsx
git commit -m "refactor(project): extract importProjectByPath from handleOpen"
```

---

### Task 5: `GitImportDialog` 组件 + 样式 + i18n

新建独立对话框组件，视觉与交互对齐 `BranchDialog`（`s.modalOverlay` + `s.branchDialogBox` 外壳）。收集 Git URL 与父目录，实时预览目标路径，提交时调用父级传入的 `onSubmit`，loading 期间禁用全部输入，失败时在对话框内展示错误且不关闭。

> **关于组件测试**：仓库前端仅有纯函数 vitest 测试（`src/test/*.test.ts`），未引入 `@testing-library/react`。为不引入新依赖（YAGNI），本组件不写单元测试——可测的推导逻辑已在 Task 3 的 `deriveRepoName` 单测中覆盖；组件本身靠 `tsc` + `lint` + Task 7 手测验收。

**Files:**
- Create: `src/components/GitImportDialog.tsx`（< 200 行）
- Modify: `src/styles/dialogs.ts`（新增 `gitImport*` 样式 key）
- Modify: `src/i18n.tsx`（新增 `gitImport.*` 文案，en + zh 两个 block）
- Test: 无（见上方说明）

**Interfaces:**
- Consumes: `deriveRepoName(url)`（Task 3，`src/utils/gitUrl.ts`）；`openDialog`（`@tauri-apps/plugin-dialog`，现有）；`useI18n`（`src/i18n.tsx`，现有）；样式对象 `s`（`src/styles`，现有）
- Produces:
  - `GitImportDialog` 组件，props：
    ```ts
    {
      onClose: () => void;
      onSubmit: (gitUrl: string, parentDir: string) => Promise<void>;
    }
    ```
    Task 6 的 `App.tsx` 用 `onSubmit={handleGitCloneImport}`、`onClose={() => setGitImportOpen(false)}` 挂载它。

- [ ] **Step 1: 新增样式 key**

在 `src/styles/dialogs.ts` 的 `dialogs` 对象内（`modalSaveBtn` 之后、`modalSaveSelectTrigger` 之前任意位置）追加以下 key，值照抄：

```ts
  gitImportDialogBox: {
    width: 420,
    background: "var(--bg-card)",
    border: "1px solid var(--border-medium)",
    borderRadius: 12,
    boxShadow: "var(--shadow-popover)",
    padding: "20px 20px 16px",
    display: "flex",
    flexDirection: "column" as const,
    gap: 14,
  },
  gitImportHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  gitImportHeaderTitle: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  gitImportDirRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  gitImportDirPath: {
    flex: 1,
    minWidth: 0,
    padding: "8px 10px",
    background: "var(--bg-input)",
    border: "1px solid var(--border-medium)",
    borderRadius: 8,
    fontSize: 12.5,
    color: "var(--text-primary)",
    fontFamily: "var(--font-mono)",
    overflow: "hidden" as const,
    textOverflow: "ellipsis" as const,
    whiteSpace: "nowrap" as const,
  },
  gitImportChooseBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    padding: "8px 12px",
    background: "none",
    border: "1px solid var(--border-medium)",
    borderRadius: 8,
    fontSize: 12.5,
    fontWeight: 600,
    color: "var(--text-secondary)",
    cursor: "pointer",
    whiteSpace: "nowrap" as const,
  },
  gitImportPreview: {
    minHeight: 16,
    fontSize: 12,
    color: "var(--text-muted)",
    fontFamily: "var(--font-mono)",
    wordBreak: "break-all" as const,
  },
  gitImportPreviewInvalid: {
    color: "var(--danger)",
  },
  gitImportError: {
    fontSize: 12.5,
    color: "var(--danger)",
    whiteSpace: "pre-wrap" as const,
    wordBreak: "break-word" as const,
  },
  gitImportFooter: {
    display: "flex",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 4,
  },
  gitImportSubmitDisabled: {
    padding: "6px 16px",
    background: "var(--primary-action-bg)",
    border: "none",
    borderRadius: 7,
    fontSize: 13,
    fontWeight: 600,
    color: "var(--primary-action-fg)",
    cursor: "not-allowed",
    opacity: 0.5,
  },
```

- [ ] **Step 2: 新增 i18n 文案（en + zh）**

在 `src/i18n.tsx` 的 `en` block 内（任意 key 之间，建议紧邻 `welcome.*` 附近）追加：

```ts
    "gitImport.title": "Import from Git",
    "gitImport.urlLabel": "Git URL",
    "gitImport.urlPlaceholder": "https://github.com/owner/repo.git",
    "gitImport.parentLabel": "Parent directory",
    "gitImport.parentEmpty": "No directory selected",
    "gitImport.choose": "Choose...",
    "gitImport.previewPrefix": "Clones into:",
    "gitImport.previewInvalid": "Cannot derive a repository name from this URL",
    "gitImport.submit": "Clone and import",
    "gitImport.cloning": "Cloning...",
    "gitImport.cancel": "Cancel",
```

> `welcome.importFromGit` 按钮文案不在此处加——它属于入口按钮，放在 Task 6 与按钮一起加。本 Task 只加对话框自身的 `gitImport.*`。

在 `zh` block 内追加对应中文：

```ts
    "gitImport.title": "从 Git 导入",
    "gitImport.urlLabel": "Git 地址",
    "gitImport.urlPlaceholder": "https://github.com/owner/repo.git",
    "gitImport.parentLabel": "父目录",
    "gitImport.parentEmpty": "未选择目录",
    "gitImport.choose": "选择...",
    "gitImport.previewPrefix": "将克隆到：",
    "gitImport.previewInvalid": "无法从该地址推导仓库名",
    "gitImport.submit": "克隆并导入",
    "gitImport.cloning": "克隆中...",
    "gitImport.cancel": "取消",
```

> 同样地，`welcome.importFromGit` 中文文案也不在此处加——en / zh 两个 block 均在 Task 6 与按钮一起补，保持对称，避免重复 key 触发 `no-dupe-keys`。

- [ ] **Step 3: 写 `GitImportDialog.tsx` 组件**

创建 `src/components/GitImportDialog.tsx`，视觉/交互对齐 `BranchBar.tsx` 的 `BranchDialog`（`s.modalOverlay` + `s.branchDialogBox`，点遮罩关闭，Esc 关闭）：

```tsx
import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { GitBranch, X, Folder } from "lucide-react";
import { useI18n } from "../i18n";
import { deriveRepoName } from "../utils/gitUrl";
import s from "../styles";

export function GitImportDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (gitUrl: string, parentDir: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [gitUrl, setGitUrl] = useState("");
  const [parentDir, setParentDir] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const repoName = deriveRepoName(gitUrl);
  const canSubmit = !loading && gitUrl.trim() !== "" && parentDir !== "" && repoName !== null;

  const handleChooseDir = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (selected) setParentDir(selected as string);
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setLoading(true);
    setError("");
    try {
      await onSubmit(gitUrl.trim(), parentDir);
    } catch (e) {
      setError(String(e));
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && canSubmit) handleSubmit();
    if (e.key === "Escape" && !loading) onClose();
  };

  return (
    <div
      style={s.modalOverlay}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div style={s.gitImportDialogBox} onKeyDown={handleKeyDown}>
        <div style={s.gitImportHeader}>
          <div style={s.gitImportHeaderTitle}>
            <GitBranch size={16} strokeWidth={2} color="var(--text-hint)" />
            <span style={s.branchDialogTitle}>{t("gitImport.title")}</span>
          </div>
          <button style={s.modalCloseBtn} onClick={onClose} disabled={loading}>
            <X size={15} />
          </button>
        </div>

        <div>
          <label style={s.modalLabel}>{t("gitImport.urlLabel")}</label>
          <input
            style={s.branchInput}
            placeholder={t("gitImport.urlPlaceholder")}
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
            disabled={loading}
            autoFocus
          />
        </div>

        <div>
          <label style={s.modalLabel}>{t("gitImport.parentLabel")}</label>
          <div style={s.gitImportDirRow}>
            <span style={s.gitImportDirPath}>{parentDir || t("gitImport.parentEmpty")}</span>
            <button style={s.gitImportChooseBtn} onClick={handleChooseDir} disabled={loading}>
              <Folder size={13} strokeWidth={2} />
              {t("gitImport.choose")}
            </button>
          </div>
        </div>

        <div style={s.gitImportPreview}>
          {gitUrl.trim() === ""
            ? null
            : repoName === null
              ? <span style={s.gitImportPreviewInvalid}>{t("gitImport.previewInvalid")}</span>
              : <span>{t("gitImport.previewPrefix")} {parentDir ? `${parentDir}/${repoName}` : repoName}</span>}
        </div>

        {error && <div style={s.gitImportError}>{error}</div>}

        <div style={s.gitImportFooter}>
          <button style={s.modalCancelBtn} onClick={onClose} disabled={loading}>
            {t("gitImport.cancel")}
          </button>
          <button
            style={canSubmit ? s.modalSaveBtn : s.gitImportSubmitDisabled}
            onClick={handleSubmit}
            disabled={!canSubmit}
          >
            {loading ? t("gitImport.cloning") : t("gitImport.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: 类型检查验证组件编译通过**

Run: `pnpm build 2>&1 | tail -20`
Expected: `tsc` 无 error。（`GitImportDialog` 作为导出组件即使暂未被引用也不会触发 `noUnusedLocals`；它依赖的 `deriveRepoName` 来自 Task 3，须已存在。）

- [ ] **Step 5: Commit**

```bash
git add src/components/GitImportDialog.tsx src/styles/dialogs.ts src/i18n.tsx
git commit -m "feat(project): add GitImportDialog component"
```

---

### Task 6: App.tsx 接线 + WelcomePage / ProjectRail 入口按钮

新增 dialog 开关状态与 clone 提交 handler，渲染 `GitImportDialog`，并在两处项目入口加「从 Git 导入」按钮。这是把前面各件串起来、产生完整可用功能的收尾 Task。

**Files:**
- Modify: `src/App.tsx`（import 组件、新增 `gitImportOpen` 状态与 `handleImportGit`/`handleGitCloneImport`、渲染 dialog、`onImportGit` 传给 WelcomePage 与 ProjectPage 两处挂载点）
- Modify: `src/components/WelcomePage.tsx`（新增 `onImportGit` prop，空态与正常态各加一个「从 Git 导入」按钮）
- Modify: `src/components/ProjectPage.tsx`（新增 `onImportGit` prop 并透传给 `ProjectRail`——与现有 `onOpen` 完全同路）
- Modify: `src/components/ProjectRail.tsx`（新增 `onImportGit` prop 并透传给 `ProjectRailActions`）
- Modify: `src/components/project-rail/ProjectRailActions.tsx`（新增 `onImportGit` prop 与入口按钮）
- Modify: `src/i18n.tsx`（新增 `welcome.importFromGit` 按钮文案 en + zh）
- 依赖 Task 2（`clone_repository`）、Task 4（`importProjectByPath`）、Task 5（`GitImportDialog`）

**Interfaces:**
- Consumes: `GitImportDialog`（Task 5，`{ onClose, onSubmit }`）、`importProjectByPath`（Task 4）、`invoke<string>("clone_repository", { gitUrl, parentDir })`（Task 2）
- Produces:
  - `handleImportGit(): void` — `setGitImportOpen(true)`
  - `handleGitCloneImport(gitUrl: string, parentDir: string): Promise<void>` — clone → `importProjectByPath` → 关 dialog；失败 throw 供 dialog 内 catch 展示（**不要**在此处吞掉错误）
  - 新增 prop `onImportGit: () => void`，沿 `onOpen` 同一条链下传：`App → WelcomePage` 和 `App → ProjectPage → ProjectRail → ProjectRailActions`

- [ ] **Step 1: WelcomePage 新增 `onImportGit` prop 与两个入口按钮**

在 `src/components/WelcomePage.tsx`：

1a. `WelcomeEmpty` 签名（第 64 行）加 `onImportGit`：

```tsx
function WelcomeEmpty({
  hasProjects,
  onOpen,
  onImportGit,
}: {
  hasProjects: boolean;
  onOpen: () => void;
  onImportGit: () => void;
}) {
```

1b. `WelcomeEmpty` 空态按钮区（第 81-84 行的单个 button）替换为一行两个按钮（复用 `s.actionRow` + `s.emptyOpenBtn`，`GitBranch` 已在该文件顶部 import）：

```tsx
          <div style={s.actionRow}>
            <button style={s.emptyOpenBtn} onClick={onOpen}>
              <FolderOpen size={14} strokeWidth={2} />
              {t("welcome.openProjectFolder")}
            </button>
            <button style={s.emptyOpenBtn} onClick={onImportGit}>
              <GitBranch size={14} strokeWidth={2} />
              {t("welcome.importFromGit")}
            </button>
          </div>
```

1c. `WelcomePage` 函数：destructure 里 `onOpen,`（第 95 行）后加 `onImportGit,`；props 类型里 `onOpen: () => void;`（第 124 行）后加 `onImportGit: () => void;`。

1d. 正常态 `actionRow`（第 278-283 行）在「打开项目」按钮**前**插入导入按钮：

```tsx
              <div style={s.actionRow}>
                <button style={s.primaryActionBtn} onClick={onImportGit}>
                  <GitBranch size={14} strokeWidth={2.2} />
                  <span>{t("welcome.importFromGit")}</span>
                </button>
                <button style={s.primaryActionBtn} onClick={onOpen}>
                  <Plus size={14} strokeWidth={2.3} />
                  <span>{t("welcome.openProject")}</span>
                </button>
              </div>
```

1e. `WelcomeEmpty` 调用处（第 303 行）补传 `onImportGit`：

```tsx
                <WelcomeEmpty hasProjects={projects.length > 0} onOpen={onOpen} onImportGit={onImportGit} />
```

- [ ] **Step 2: ProjectPage 透传 `onImportGit`（与 `onOpen` 同路）**

在 `src/components/ProjectPage.tsx`：
- destructure（第 71 行 `onOpen,`）后加 `onImportGit,`；
- props 类型（约第 146 行 `onOpen: () => void;`）后加 `onImportGit: () => void;`；
- 传给 `ProjectRail` 处（第 406 行 `onOpen={onOpen}`）下一行加 `onImportGit={onImportGit}`。

- [ ] **Step 3: ProjectRail + ProjectRailActions 新增入口按钮**

3a. `src/components/ProjectRail.tsx`：
- destructure（第 36 行 `onOpen,`）后加 `onImportGit,`；
- props 类型（第 49 行 `onOpen: () => void;`）后加 `onImportGit: () => void;`；
- 传给 `ProjectRailActions` 处（第 334 行 `onOpen={onOpen}`）下一行加 `onImportGit={onImportGit}`。

3b. `src/components/project-rail/ProjectRailActions.tsx` — 签名（第 9-17 行）加 `onImportGit`，并在「添加项目」按钮（第 55-63 行）**之前**插入导入按钮（复用同款 `s.railAddBtn` / `s.railAddBtnHover`，`GitBranch` 需在顶部 import 补上）：

```tsx
export function ProjectRailActions({
  drawerOpen,
  onToggleDrawer,
  onOpen,
  onImportGit,
}: {
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onOpen: () => void;
  onImportGit: () => void;
}) {
```

顶部 import 改为：`import { ChevronsRight, GitBranch, LayoutGrid, Plus } from "lucide-react";`

在 `onOpen` 的那个 `<button>`（第 55-63 行）**前**插入：

```tsx
      <button
        title={t("welcome.importFromGit")}
        onClick={onImportGit}
        onMouseEnter={() => setImportHov(true)}
        onMouseLeave={() => setImportHov(false)}
        style={importHov ? s.railAddBtnHover : s.railAddBtn}
      >
        <GitBranch size={14} strokeWidth={2.5} />
      </button>
```

并在组件顶部 hover state 区（第 19-21 行附近）加：`const [importHov, setImportHov] = useState(false);`

- [ ] **Step 4: App.tsx 接线（状态 + handler + 渲染 dialog + 传 prop）**

4a. 顶部 import 区（`WelcomePage` import 之后，约第 34 行）加：

```tsx
import { GitImportDialog } from "./components/GitImportDialog";
```

4b. 状态声明区（`showKanban` 附近，第 311 行）加：

```tsx
  const [gitImportOpen, setGitImportOpen] = useState(false);
```

4c. 在 `importProjectByPath`（Task 4 新增）之后加两个 handler：

```tsx
  function handleImportGit() {
    setGitImportOpen(true);
  }

  async function handleGitCloneImport(gitUrl: string, parentDir: string) {
    const path = await invoke<string>("clone_repository", { gitUrl, parentDir });
    importProjectByPath(path);
    setGitImportOpen(false);
  }
```

4d. 两处 `onOpen={handleOpen}`（第 1486 行 ProjectPage、第 1536 行 WelcomePage）各在下一行补：

```tsx
              onImportGit={handleImportGit}
```

4e. 在 `{showKanban && (...)}` 块（第 1510 行起）之后、`{!activeProject && (...)}` 之前插入 dialog 渲染：

```tsx
      {gitImportOpen && (
        <GitImportDialog
          onClose={() => setGitImportOpen(false)}
          onSubmit={handleGitCloneImport}
        />
      )}
```

- [ ] **Step 5: 新增 `welcome.importFromGit` 按钮文案（en + zh）**

`src/i18n.tsx`：en block 第 286 行 `"welcome.openProject": "Open project",` 后加：

```ts
    "welcome.importFromGit": "Import from Git",
```

zh block 第 865 行 `"welcome.openProject": "打开项目",` 后加：

```ts
    "welcome.importFromGit": "从 Git 导入",
```

- [ ] **Step 6: 类型检查 + lint 验证全链路编译通过**

Run: `pnpm build 2>&1 | tail -20 && pnpm lint 2>&1 | tail -15`
Expected: `tsc` 无 error；ESLint 无新增 error。

- [ ] **Step 7: Commit**

```bash
git add src/App.tsx src/components/WelcomePage.tsx src/components/ProjectPage.tsx src/components/ProjectRail.tsx src/components/project-rail/ProjectRailActions.tsx src/i18n.tsx
git commit -m "feat(project): wire git import entry points and dialog"
```

---

### Task 7: 端到端手动验收

前面 6 个 Task 已产出可编译、单测通过的完整链路。本 Task 是启动真实 App 走一遍主路径与关键错误路径，确认交互闭合。无自动化步骤——组件层未引入 `@testing-library/react`（见 Task 5 说明），此处以 `tauri dev` 手测收口。

**Files:**
- 无代码改动（纯验收）；若发现缺陷，回到对应 Task 修复并重跑该 Task 的验证步骤。
- 依赖 Task 1-6 全部完成。

- [ ] **Step 1: 启动开发态 App**

Run: `pnpm tauri dev`
Expected: App 正常启动，无控制台报错，欢迎页可见。

- [ ] **Step 2: 主路径 — 公开仓库 clone 并导入**

操作：欢迎页点「从 Git 导入」→ 输入一个公开小仓库地址（如 `https://github.com/octocat/Hello-World.git`）→ 选一个本地空父目录 → 观察预览显示 `父目录/Hello-World` → 点「克隆并导入」。
Expected:
- 克隆期间输入与按钮禁用，主按钮显示「克隆中...」。
- 克隆成功后 dialog 关闭，自动进入该项目页（`activeProject` 切换），左侧任务面板可见。
- 目标目录 `父目录/Hello-World` 已存在且含 `.git`。
- 项目出现在项目列表，重启 App 后仍在（已 persist 到 `~/.lingmiao/projects.json`）。

- [ ] **Step 3: 错误路径 — 目标已存在**

操作：再次「从 Git 导入」，用同一 URL + 同一父目录（此时 `父目录/Hello-World` 已存在）→ 提交。
Expected: dialog 不关闭，内部展示「目标目录已存在：...」中文错误；可修改父目录后重试。

- [ ] **Step 4: 错误路径 — 无效 URL / 认证或网络失败**

操作：输入一个不存在的仓库地址（如 `https://github.com/this-org-should-not-exist-xxxx/nope.git`）→ 选父目录 → 提交。
Expected: dialog 不关闭，展示 git stderr 原文（如 `repository not found` / `Authentication failed` 等），loading 结束、按钮恢复可用。

- [ ] **Step 5: 交互细节 — 预览与提交约束**

操作：清空 URL、只填部分字段，观察预览与提交按钮。
Expected:
- URL 为空时无预览、提交按钮禁用（`s.gitImportSubmitDisabled` 灰态）。
- URL 无法推导仓库名（如 `https://github.com/`）时预览显示「无法从该地址推导仓库名」，提交禁用。
- 未选父目录时提交禁用。
- 点遮罩 / 按 Esc / 点取消均可关闭（非 loading 期间）。

- [ ] **Step 6: 入口覆盖 — 两个入口都可用**

操作：分别从欢迎页正常态按钮、欢迎页空态按钮（清空所有项目时）、以及已进入某项目后左侧 ProjectRail 底部的导入按钮触发。
Expected: 三处入口都能打开同一 `GitImportDialog`，行为一致。

- [ ] **Step 7: 主题覆盖抽查**

操作：切换到亮色与暗色各一种主题，重开 dialog。
Expected: 文字、输入框、按钮、错误红字在两种主题下均清晰无对比度问题（样式全走 `var(--*)` 主题变量）。

---

## Self-Review 记录

按 writing-plans 自审清单核对本计划：

**1. Spec 覆盖** — 逐条对照 spec：
- 后端 `clone_repository`（spec §4.1）→ Task 2 ✅
- 父目录校验（§4.2）→ Task 2 Step 3（`clone_repository` 内联校验：绝对路径 + `is_dir()`）✅
- `derive_repo_name`（§4.3）→ Task 1 ✅
- 目标存在检查（§4.4）→ Task 2（`clone_repository` 内 `target.exists()` 检查）+ Task 7 Step 3 验收 ✅
- clone 执行 + `--` + 超时（§4.5）→ Task 2 ✅
- 安全清单（§4.6）→ Task 1（仓库名拒 `/ \ ..`）+ Task 2（`--` / 父目录校验 / kill_on_drop）✅
- `GitImportDialog`（§5.1）→ Task 5 ✅
- `deriveRepoName`（§5.2）→ Task 3 ✅
- 入口与 handler + `importProjectByPath`（§5.3）→ Task 4 + Task 6 ✅
- 样式进 dialogs + i18n（§5.4）→ Task 5/6 ✅
- 错误处理（§6）→ Task 5 组件 error 态 + Task 7 验收 ✅
- 测试（§7）→ Task 1/2（后端）+ Task 3（前端）✅
- YAGNI（§8）→ 未引入进度流/取消/depth/凭证 UI/后端导入 ✅

**2. Placeholder 扫描** — 无 TBD/TODO；每个改代码的 Step 均含完整代码块。✅

**3. 类型一致性** — 已修正：Task 5 组件用的样式 key（`gitImportDialogBox` / `gitImportHeader` / `gitImportHeaderTitle` / `gitImportDirRow` / `gitImportDirPath` / `gitImportPreview` / `gitImportPreviewInvalid` / `gitImportError` / `gitImportFooter` / `gitImportSubmitDisabled`）与 Step 1 定义的 key 已对齐；`onImportGit` prop 在 App/ProjectPage/ProjectRail/ProjectRailActions 全链路命名一致；`handleGitCloneImport` 签名 `(gitUrl, parentDir)` 与 invoke 参数 `{ gitUrl, parentDir }`、后端 `git_url, parent_dir` 映射一致。✅

**4. 锁行为不锁实现** — 后端代码块中，`derive_repo_name` / `build_clone_args` 是纯函数契约（写死合理）；`clone_repository` 的执行体锁定的是行为（用 `git clone -- <url> <name>`、cwd=父目录、超时 kill、非零码透传 stderr），实现者可在不违背这些行为约束下微调。前端组件代码块为交互契约参考实现。✅

---

## 执行顺序说明

Task 间依赖：Task 1 → Task 2（Task 2 用 Task 1 的纯函数）；Task 3、Task 4 相互独立，可与 Task 1/2 并行；Task 5 依赖 Task 3；Task 6 依赖 Task 2/4/5；Task 7 依赖全部。建议线性 1→2→3→4→5→6→7，每个 Task 独立提交、独立可评审。
