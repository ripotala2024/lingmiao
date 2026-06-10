# nezha → lingmiao 全面改名 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把应用 bundle identifier、包名/crate/二进制名、磁盘数据目录从 `nezha`/`.nezha` 全面替换为 `lingmiao`/`.lingmiao`，并为老用户数据提供启动时与打开项目时的自动迁移。

**Architecture:** 后端 Rust 收敛 5 处重复的 `nezha_dir()` 为唯一的 `storage::lingmiao_dir()`，新增 `migrate_legacy_global_dir()`（启动时单向 rename `~/.nezha`→`~/.lingmiao`）与项目内 `init_project_config` 就地 rename（`.nezha`→`.lingmiao`）；其余为标识符/文案/占位符的纯文本替换。前端 localStorage key 与事件名同步改名（无需迁移：Tauri identifier 变更即换 origin，老 localStorage 本就不可达）。

**Tech Stack:** Rust + Tauri 2（后端，须用 `cargo +stable`）· React 19 + TypeScript + Vite（前端）· Vitest（前端测试）

**设计依据：** `docs/superpowers/specs/2026-06-10-nezha-to-lingmiao-rename-design.md`

---

## 文件结构（改动映射）

**后端 Rust（`src-tauri/`）**
- `src/storage.rs` — `nezha_dir`→`lingmiao_dir`、`ensure_nezha_dirs`→`ensure_lingmiao_dirs`，新增 `migrate_legacy_global_dir()` + 测试
- `src/lib.rs` — `run()` setup 中调用 `migrate_legacy_global_dir()`
- `src/app_settings.rs` / `src/common_config.rs` / `src/notification.rs` / `src/dev_tools.rs` — 删私有 `nezha_dir`，改调 `storage::lingmiao_dir()`
- `src/config.rs` — `.nezha`→`.lingmiao`，`init_project_config` 入口加就地 rename + 测试
- `src/pty.rs` — `task_attachments_dir` 的 `.nezha`→`.lingmiao`
- `src/git.rs` — 保护白名单、worktree 路径、分支前缀 `nezha/task-`、`nezha-empty-` 占位符、测试断言
- `src/fs.rs` — 保护白名单 `.nezha`→`.lingmiao`
- `src/usage.rs` — clientInfo name
- `src/skills.rs` — import 改名后的函数
- `src/session.rs` / `src/lingmiao_init.rs` — 测试用临时名
- `Cargo.toml` / `Cargo.lock` / `src/main.rs` — package/lib name、crate 引用
- `tauri.conf.json` — identifier、mainBinaryName

**前端（`src/`）**
- `components/app-settings/types.ts` + `NewTaskView.tsx` — 事件名 `nezha:*`→`lingmiao:*`（成对）
- `App.tsx` / `i18n.tsx` / `GitDiffViewer.tsx` — localStorage key
- `i18n.tsx` / `AboutPanel.tsx` — `nezhaDescription` key
- `components/git-diff/parse.ts` + `git.rs` + 测试 — `nezha-empty-` 占位符（跨前后端成对）
- `RunningView.tsx` — 导出文件名前缀
- `FontPanel.tsx` / `terminalShared.ts` — 示例文案/注释
- `test/utils.test.ts` / `test/git-diff-parse.test.ts` — 测试夹具字符串

---

## Task 1: storage 目录函数改名 + 全局迁移函数（TDD）

**Files:**
- Modify: `src-tauri/src/storage.rs`（`nezha_dir`/`ensure_nezha_dirs` 改名，新增 `migrate_legacy_global_dir` + 测试）

> 注意：`storage.rs` 的 `nezha_dir()` 是 `pub(crate)`，将成为全局数据根目录的唯一权威实现。其余模块（app_settings/common_config/notification/dev_tools）后续 Task 改为调用它。

- [ ] **Step 1: 写迁移函数的失败测试**

在 `src-tauri/src/storage.rs` 文件末尾的 `#[cfg(test)] mod tests`（若无则新建）中加入。迁移函数接受显式的 home 路径以便测试隔离，对外再包一层用真实 home：

```rust
#[cfg(test)]
mod migration_tests {
    use super::*;
    use std::fs;

    fn unique_tmp(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("lingmiao_mig_{}_{}", tag, std::process::id()))
    }

    #[test]
    fn migrates_when_only_legacy_exists() {
        let home = unique_tmp("legacy_only");
        let _ = fs::remove_dir_all(&home);
        let legacy = home.join(".nezha");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("projects.json"), b"[]").unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(!legacy.exists(), "legacy dir should be gone after rename");
        let new = home.join(".lingmiao");
        assert!(new.join("projects.json").exists(), "content must survive");
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn skips_when_new_already_exists() {
        let home = unique_tmp("new_exists");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".nezha")).unwrap();
        fs::create_dir_all(home.join(".lingmiao")).unwrap();
        fs::write(home.join(".lingmiao").join("keep.txt"), b"x").unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(home.join(".nezha").exists(), "legacy untouched when new exists");
        assert!(home.join(".lingmiao").join("keep.txt").exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn noop_when_neither_exists() {
        let home = unique_tmp("neither");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(&home).unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(!home.join(".lingmiao").exists());
        assert!(!home.join(".nezha").exists());
        fs::remove_dir_all(&home).ok();
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test --lib migration_tests 2>&1 | tail -20`
Expected: 编译失败，`cannot find function migrate_legacy_global_dir_at`

- [ ] **Step 3: 改名目录函数 + 实现迁移函数**

在 `src-tauri/src/storage.rs` 的 `// ── Path helpers ──` 区块，把 `nezha_dir`/`ensure_nezha_dirs` 改名，并新增迁移函数：

```rust
pub(crate) fn lingmiao_dir() -> Result<PathBuf, String> {
    let home = crate::platform::home_dir().ok_or_else(|| "Cannot find home directory".to_string())?;
    Ok(home.join(".lingmiao"))
}

pub(crate) fn ensure_lingmiao_dirs() -> Result<(), String> {
    fs::create_dir_all(lingmiao_dir()?).map_err(|e| e.to_string())
}

/// 启动时一次性把 `~/.nezha` 迁移到 `~/.lingmiao`（单向、幂等、原子）。
/// 用真实 home 调用；测试走 `migrate_legacy_global_dir_at`。
pub(crate) fn migrate_legacy_global_dir() -> Result<(), String> {
    let home = crate::platform::home_dir().ok_or_else(|| "Cannot find home directory".to_string())?;
    migrate_legacy_global_dir_at(&home)
}

fn migrate_legacy_global_dir_at(home: &std::path::Path) -> Result<(), String> {
    let new_dir = home.join(".lingmiao");
    let legacy = home.join(".nezha");
    if new_dir.exists() || !legacy.exists() {
        return Ok(()); // 已迁移/全新安装，或全新用户：都跳过
    }
    // 同盘原子 rename；跨盘失败则降级复制并保留源，绝不删源
    match fs::rename(&legacy, &new_dir) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            copy_dir_recursive(&legacy, &new_dir)
                .map_err(|e| format!("迁移 .nezha 失败（rename: {rename_err}; copy: {e}）"))?;
            eprintln!("[migrate] rename 失败已降级为复制，保留旧目录 {legacy:?}");
            Ok(())
        }
    }
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}
```

同时把本文件内对 `nezha_dir()` 的调用（`projects_path`、`project_dir`）改为 `lingmiao_dir()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test --lib migration_tests 2>&1 | tail -20`
Expected: `test result: ok. 3 passed`

> 此时 `cargo +stable build` 整体会失败，因为 skills.rs 仍 import 旧的 `nezha_dir`/`ensure_nezha_dirs`。下一 Task 修复，本 Task 仅提交 storage 自身。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/storage.rs
git commit -m "feat(storage): lingmiao_dir 改名 + 全局目录自动迁移函数"
```

---

## Task 2: 收敛其余模块的私有 nezha_dir + 修复 skills 引用

**Files:**
- Modify: `src-tauri/src/skills.rs:9`（import）、`:111`、`:115`、`:175`、`:194`
- Modify: `src-tauri/src/app_settings.rs`（删私有 `nezha_dir`，改调 storage）
- Modify: `src-tauri/src/common_config.rs`（同上）
- Modify: `src-tauri/src/notification.rs`（同上）
- Modify: `src-tauri/src/dev_tools.rs:18`（改路径）

- [ ] **Step 1: 修复 skills.rs import 与调用**

`src-tauri/src/skills.rs:9` 的 use 改为：

```rust
use crate::storage::{
    atomic_write, ensure_lingmiao_dirs, load_projects, lingmiao_dir, save_projects, Project,
};
```

并把本文件内 `nezha_dir()` → `lingmiao_dir()`（111、115 行）、`ensure_nezha_dirs()` → `ensure_lingmiao_dirs()`（175、194 行）。

- [ ] **Step 2: app_settings.rs 改用 storage::lingmiao_dir**

删除 `src-tauri/src/app_settings.rs` 中的私有 `fn nezha_dir()`，把 `settings_path()` 改为：

```rust
fn settings_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("settings.json"))
}
```

- [ ] **Step 3: common_config.rs 改用 storage::lingmiao_dir**

删除 `src-tauri/src/common_config.rs` 中的私有 `fn nezha_dir()`，把 `credentials_path()` 改为：

```rust
fn credentials_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("lingmiao.json"))
}
```

> 注意 `common_configs.json`、`lingmiao.json` 等文件名保持不变，只换父目录来源。

- [ ] **Step 4: notification.rs 改用 storage::lingmiao_dir**

删除 `src-tauri/src/notification.rs` 中的私有 `fn nezha_dir()`，把 `store_path()` 改为：

```rust
fn store_path() -> Result<PathBuf, String> {
    Ok(crate::storage::lingmiao_dir()?.join("notifications.json"))
}
```

- [ ] **Step 5: dev_tools.rs 改路径**

`src-tauri/src/dev_tools.rs:18` 改为：

```rust
    let path = home.join(".lingmiao").join("common_configs.json");
```

- [ ] **Step 6: 编译验证（后端整体应恢复可编译）**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译成功（可能有无关 warning）；不应再出现 `nezha_dir` / `ensure_nezha_dirs` 未定义错误

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/skills.rs src-tauri/src/app_settings.rs src-tauri/src/common_config.rs src-tauri/src/notification.rs src-tauri/src/dev_tools.rs
git commit -m "refactor(backend): 全局目录统一走 storage::lingmiao_dir"
```

---

## Task 3: 启动时挂载全局迁移

**Files:**
- Modify: `src-tauri/src/lib.rs:59-64`（setup 闭包内）

- [ ] **Step 1: 在 setup 中调用迁移**

`src-tauri/src/lib.rs` 的 `.setup(|_app| { ... })` 闭包改为（迁移先于预热线程，且在任何数据读取命令之前）：

```rust
        .setup(|_app| {
            // 启动早期把 ~/.nezha 单向迁移到 ~/.lingmiao（幂等）
            if let Err(e) = crate::storage::migrate_legacy_global_dir() {
                eprintln!("[migrate] 全局目录迁移失败: {e}");
            }
            // 后台预热 login shell 环境，避免第一次启动任务时阻塞
            std::thread::spawn(|| {
                crate::app_settings::get_login_shell_path();
            });
            Ok(())
        })
```

- [ ] **Step 2: 编译验证**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -10`
Expected: 编译成功

- [ ] **Step 3: 提交**

```bash
git add src-tauri/src/lib.rs
git commit -m "feat(startup): 启动时自动迁移 ~/.nezha → ~/.lingmiao"
```

---

## Task 4: 项目内目录改名 + 打开项目时就地迁移（TDD）

**Files:**
- Modify: `src-tauri/src/config.rs`（3 个命令的 `.nezha`→`.lingmiao`，`init_project_config` 入口加迁移 + 测试）

- [ ] **Step 1: 写就地迁移的失败测试**

在 `src-tauri/src/config.rs` 末尾加测试模块（迁移逻辑抽成可测的纯函数 `migrate_legacy_project_dir`）：

```rust
#[cfg(test)]
mod project_migration_tests {
    use super::*;
    use std::fs;

    fn unique_tmp(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("lingmiao_proj_{}_{}", tag, std::process::id()))
    }

    #[test]
    fn migrates_project_dir_preserving_config() {
        let proj = unique_tmp("has_legacy");
        let _ = fs::remove_dir_all(&proj);
        let legacy = proj.join(".nezha");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("config.toml"), b"[agent]\nprompt_prefix = \"hi\"\n").unwrap();

        migrate_legacy_project_dir(proj.to_str().unwrap());

        assert!(!proj.join(".nezha").exists());
        let moved = proj.join(".lingmiao").join("config.toml");
        assert!(moved.exists());
        assert!(fs::read_to_string(&moved).unwrap().contains("hi"));
        fs::remove_dir_all(&proj).ok();
    }

    #[test]
    fn skips_project_dir_when_new_exists() {
        let proj = unique_tmp("both");
        let _ = fs::remove_dir_all(&proj);
        fs::create_dir_all(proj.join(".nezha")).unwrap();
        fs::create_dir_all(proj.join(".lingmiao")).unwrap();

        migrate_legacy_project_dir(proj.to_str().unwrap());

        assert!(proj.join(".nezha").exists(), "legacy untouched when new exists");
        fs::remove_dir_all(&proj).ok();
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test --lib project_migration_tests 2>&1 | tail -15`
Expected: 编译失败，`cannot find function migrate_legacy_project_dir`

- [ ] **Step 3: 实现迁移函数并把 3 个命令路径改为 .lingmiao**

在 `src-tauri/src/config.rs` 加入迁移函数（放在 `init_project_config` 上方）：

```rust
/// 打开项目时把 `<project>/.nezha` 就地迁移到 `<project>/.lingmiao`（单向、幂等）。
/// 失败不阻断流程，仅记录日志。
fn migrate_legacy_project_dir(project_path: &str) {
    let new_dir = Path::new(project_path).join(".lingmiao");
    let legacy = Path::new(project_path).join(".nezha");
    if new_dir.exists() || !legacy.exists() {
        return;
    }
    if let Err(e) = fs::rename(&legacy, &new_dir) {
        eprintln!("[migrate] 项目目录迁移失败 {legacy:?}: {e}");
    }
}
```

把 `init_project_config` 第一行（`let nezha_dir = ...` 之前）插入迁移调用，并把 3 个命令里的 `.nezha` 字面量全部改为 `.lingmiao`（同时把局部变量名 `nezha_dir` 改为 `lingmiao_dir` 以保持可读性）：

```rust
#[tauri::command]
pub fn init_project_config(project_path: String) -> Result<ProjectConfig, String> {
    migrate_legacy_project_dir(&project_path);
    let lingmiao_dir = Path::new(&project_path).join(".lingmiao");
    let config_path = lingmiao_dir.join("config.toml");
    let attachments_dir = lingmiao_dir.join("attachments");
    // ……（其余逻辑不变）
```

`read_project_config`：`.join(".nezha")` → `.join(".lingmiao")`。
`write_project_config`：`let nezha_dir = ...".nezha"` → `let lingmiao_dir = ...".lingmiao"`，后续引用同步。
注释里的 `.nezha/...` 字样一并改为 `.lingmiao/...`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test --lib project_migration_tests 2>&1 | tail -15`
Expected: `test result: ok. 2 passed`

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/config.rs
git commit -m "feat(config): 项目内 .nezha→.lingmiao + 打开项目时就地迁移"
```

---

## Task 5: git.rs / fs.rs / pty.rs 项目内路径与占位符改名

**Files:**
- Modify: `src-tauri/src/git.rs`（白名单 162、worktree 1129/1154、分支前缀 1120、`nezha-empty-` 208、注释、测试断言 1471/1477、临时名 1398）
- Modify: `src-tauri/src/fs.rs:467`（白名单）
- Modify: `src-tauri/src/pty.rs:26`（attachments 路径）

> ⚠️ 耦合点：`git.rs:208` 生成的 `nezha-empty-*.tmp` 占位符会被前端 `parse.ts:100` 的正则识别。本 Task 改 Rust 侧，**Task 7 必须同步改前端正则与测试夹具**，否则空文件 diff 解析会失效。

- [ ] **Step 1: git.rs 路径与白名单改名**

- `src-tauri/src/git.rs:162`：`const PROTECTED_FIRST_SEGMENTS: &[&str] = &[".git", ".lingmiao"];`
- `:1120`：`format!("lingmiao/task-{}", short)`（worktree 分支前缀）
- `:1129`：`let expected_root = project.join(".lingmiao").join("worktrees");`
- `:1134`：`return Err("Worktree path is outside .lingmiao/worktrees".to_string());`
- `:1154`：`let worktrees_dir = Path::new(&project_path).join(".lingmiao").join("worktrees");`
- `:208`：`format!("lingmiao-empty-{}.tmp", uuid::Uuid::new_v4())`
- `:1398`（测试临时名）：`format!("lingmiao-git-test-{}", uuid::Uuid::new_v4())`
- `:1123` 注释 `.nezha/worktrees/` → `.lingmiao/worktrees/`

- [ ] **Step 2: git.rs 测试断言改名**

`src-tauri/src/git.rs` 的 `detects_protected_project_metadata_paths` 测试（约 1468-1480）：

```rust
        assert!(is_protected_project_relative_path(".lingmiao/config.toml"));
        assert!(is_protected_project_relative_path("./.git/index"));
        assert!(is_protected_project_relative_path(
            ".Lingmiao/attachments/file.png"
        ));
        assert!(!is_protected_project_relative_path(
            "src/.lingmiao/config.toml"
        ));
```

- [ ] **Step 3: fs.rs 白名单改名**

`src-tauri/src/fs.rs:467`：

```rust
const PROTECTED_FIRST_SEGMENTS: &[&str] = &[".git", ".lingmiao"];
```

- [ ] **Step 4: pty.rs attachments 路径改名**

`src-tauri/src/pty.rs:26` 及注释（510/513）：`.join(".nezha")` → `.join(".lingmiao")`，注释 `.nezha/attachments/` → `.lingmiao/attachments/`。

- [ ] **Step 5: 编译 + 运行 git 测试**

Run: `cd src-tauri && cargo +stable test --lib 2>&1 | tail -25`
Expected: 编译成功，`detects_protected_project_metadata_paths` 等全部 PASS

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/git.rs src-tauri/src/fs.rs src-tauri/src/pty.rs
git commit -m "refactor(backend): 项目内路径/白名单/worktree 分支 .nezha→.lingmiao"
```

---

## Task 6: 包名 / crate / identifier / 二进制名改名

**Files:**
- Modify: `src-tauri/Cargo.toml`（package name 2、lib name 20）
- Modify: `src-tauri/src/main.rs:5`（crate 引用）
- Modify: `src-tauri/Cargo.lock`（name = "nezha"）
- Modify: `src-tauri/tauri.conf.json`（identifier 6、mainBinaryName 4）
- Modify: `src-tauri/src/usage.rs:122`（clientInfo name）
- Modify: `src-tauri/src/session.rs`（测试临时名 2202/2210）
- Modify: `src-tauri/src/lingmiao_init.rs`（测试临时名 1052/1095）
- Modify: `package.json:2`（name）

- [ ] **Step 1: Cargo.toml 包名与 lib 名**

`src-tauri/Cargo.toml:2`：`name = "lingmiao"`
`src-tauri/Cargo.toml:20`：`name = "lingmiao_lib"`

- [ ] **Step 2: main.rs crate 引用**

`src-tauri/src/main.rs:5`：

```rust
    lingmiao_lib::run()
```

- [ ] **Step 3: tauri.conf.json identifier 与二进制名**

`src-tauri/tauri.conf.json`：
- `:4` `"mainBinaryName": "lingmiao"`
- `:6` `"identifier": "com.lingmiaoai.app"`

- [ ] **Step 4: usage.rs clientInfo**

`src-tauri/src/usage.rs:122`：`"clientInfo": { "name": "lingmiao", "version": env!("CARGO_PKG_VERSION") },`

- [ ] **Step 5: 后端测试临时名改名**

- `src-tauri/src/session.rs:2202`：`/nonexistent-9c3a/__lingmiao_export_test__/out.md`
- `src-tauri/src/session.rs:2210`：`dir.join("lingmiao-validate-output.md")`
- `src-tauri/src/lingmiao_init.rs:1052`：`format!("lingmiao_orphan_test_{}", std::process::id())`
- `src-tauri/src/lingmiao_init.rs:1095`：`temp_dir().join("lingmiao_no_such_cache_xyz_123")`

- [ ] **Step 6: package.json name**

`package.json:2`：`"name": "lingmiao",`

- [ ] **Step 7: 更新 Cargo.lock（构建自动重写 name）**

Run: `cd src-tauri && cargo +stable build 2>&1 | tail -20`
Expected: 编译成功；`Cargo.lock` 中 `name = "nezha"` 自动变为 `name = "lingmiao"`。若未自动更新，手动改 `Cargo.lock` 对应条目后重跑。

- [ ] **Step 8: 运行后端全部测试**

Run: `cd src-tauri && cargo +stable test --lib 2>&1 | tail -20`
Expected: 全部 PASS

- [ ] **Step 9: 提交**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/main.rs src-tauri/tauri.conf.json src-tauri/src/usage.rs src-tauri/src/session.rs src-tauri/src/lingmiao_init.rs package.json
git commit -m "feat(branding): 包名/crate/identifier/二进制名 nezha→lingmiao"
```

---

## Task 7: 前端事件名 / localStorage key / i18n / 占位符正则改名

**Files:**
- Modify: `src/components/app-settings/types.ts:31-33`（事件名常量）
- Modify: `src/components/NewTaskView.tsx:197-198`（事件名字面量——与常量成对）
- Modify: `src/App.tsx`（localStorage keys 140-292、注释 310）
- Modify: `src/i18n.tsx`（LANGUAGE_STORAGE_KEY 13、nezhaDescription 53/510）
- Modify: `src/components/app-settings/AboutPanel.tsx:55`（i18n key 引用）
- Modify: `src/components/GitDiffViewer.tsx:12`（VIEW_MODE_KEY）
- Modify: `src/components/git-diff/parse.ts:100`（`nezha-empty-` 正则——与 git.rs 配对）
- Modify: `src/components/RunningView.tsx:159`（导出文件名前缀）
- Modify: `src/components/app-settings/FontPanel.tsx:155`（示例字体名文案）
- Modify: `src/components/terminalShared.ts:345`（注释，可选）
- Modify: `src/test/utils.test.ts:23/49`、`src/test/git-diff-parse.test.ts`（测试夹具）

> 无需迁移说明：localStorage 按 webview origin 隔离，Task 6 改 identifier 后即为全新 origin，老 `nezha:*` 偏好本就不可达，故 key 改名是纯一致性变更。

> ⚠️ 事件名必须成对改：`types.ts` 的常量与 `NewTaskView.tsx` 的字面量 `"nezha:app-settings-changed"` 指同一事件，漏改一侧会断开监听。`parse.ts` 正则必须与 `git.rs:208` 生成的前缀（`lingmiao-empty-`）一致。

- [ ] **Step 1: 事件名常量与字面量（成对）**

`src/components/app-settings/types.ts:31-33`：

```typescript
export const APP_SETTINGS_CHANGED_EVENT = "lingmiao:app-settings-changed";
export const SKILL_HUB_CHANGED_EVENT = "lingmiao:skill-hub-changed";
export const OPEN_APP_SETTINGS_EVENT = "lingmiao:open-app-settings";
```

`src/components/NewTaskView.tsx:197-198` 的两处 `"nezha:app-settings-changed"` → `"lingmiao:app-settings-changed"`。

> 用 `grep -rn '"nezha:' src/` 复查是否还有未改的事件名字面量，全部改为 `lingmiao:`。

- [ ] **Step 2: localStorage keys（App.tsx + i18n.tsx + GitDiffViewer）**

`src/App.tsx` 中全部 `"nezha:..."` localStorage key（theme 140/263、terminalFontSize 152/277、taskDisplayWindow 159/281、uiFontFamily 182/286、monoFontFamily 185/292）→ `"lingmiao:..."`。注释 `:310` `~/.nezha/projects.json` → `~/.lingmiao/projects.json`。
`src/i18n.tsx:13`：`const LANGUAGE_STORAGE_KEY = "lingmiao:language";`
`src/components/GitDiffViewer.tsx:12`：`const VIEW_MODE_KEY = "lingmiao.diffViewMode";`

- [ ] **Step 3: i18n key nezhaDescription → lingmiaoDescription**

`src/i18n.tsx:53`（英文）与 `:510`（中文）的 key `"appSettings.nezhaDescription"` → `"appSettings.lingmiaoDescription"`（值不变）。
`src/components/app-settings/AboutPanel.tsx:55`：`t("appSettings.lingmiaoDescription")`。

- [ ] **Step 4: nezha-empty 占位符正则（与 git.rs 配对）**

`src/components/git-diff/parse.ts:100`：

```typescript
  if (/(^|\/)lingmiao-empty-[0-9a-f-]+\.tmp$/i.test(withoutPrefix)) {
```

- [ ] **Step 5: 导出文件名前缀**

`src/components/RunningView.tsx:159`：

```typescript
      const defaultName = `lingmiao-${slug}-${date}.md`;
```

- [ ] **Step 6: 示例文案与注释**

`src/components/app-settings/FontPanel.tsx:155`：示例字体名 `"Nezha"` → `"Lingmiao"`。
`src/components/terminalShared.ts:345`：注释 `Nezha 日常...` → `Lingmiao 日常...`（可选，仅注释）。

- [ ] **Step 7: 测试夹具字符串**

`src/test/git-diff-parse.test.ts`：第 8/10 行的 `nezha-empty-550e8400-...tmp` → `lingmiao-empty-550e8400-...tmp`（路径中 `workspace/nezha` 这类项目路径夹具可保留，不影响断言；仅占位符前缀必须改以匹配新正则）。
`src/test/utils.test.ts:23/49`：`getAvatarGradient("nezha")`、`shortenPath(".../nezha")` 是通用字符串夹具，与品牌无关，**保持不变**（避免无意义改动）。

- [ ] **Step 8: 类型检查 + 前端测试 + lint**

Run: `pnpm build 2>&1 | tail -15`
Expected: tsc 通过，Vite 打包成功
Run: `pnpm test 2>&1 | tail -20`
Expected: 全部 PASS（尤其 git-diff-parse 的空文件识别用例）
Run: `pnpm lint 2>&1 | tail -10`
Expected: 无新增错误

- [ ] **Step 9: 提交**

```bash
git add src/
git commit -m "feat(frontend): 事件名/localStorage/i18n/占位符 nezha→lingmiao"
```

---

## Task 8: 残留扫描 + 全量回归 + 手动冒烟

**Files:** 无新增改动；仅验证，发现残留则回到对应 Task 修复。

- [ ] **Step 1: 源码残留扫描（排除文档与构建产物）**

Run:
```bash
grep -rn "nezha" -i src/ src-tauri/src/ src-tauri/Cargo.toml src-tauri/tauri.conf.json package.json \
  2>/dev/null | grep -v "/test/" | grep -v "workspace/nezha" || echo "NO RESIDUE"
```
Expected: 仅剩允许保留项——
- `src/test/utils.test.ts` 的通用字符串夹具（品牌无关，已决定保留）
- 任何 `workspace/nezha` 这类测试路径夹具
若出现其他 `nezha` 代码引用（函数名、路径、事件名、identifier），回到对应 Task 修复。

- [ ] **Step 2: 确认关键标识已全部切换**

Run:
```bash
grep -n "lingmiao" src-tauri/tauri.conf.json src-tauri/Cargo.toml package.json
grep -rn "\.lingmiao" src-tauri/src/storage.rs src-tauri/src/config.rs src-tauri/src/git.rs src-tauri/src/fs.rs src-tauri/src/pty.rs
```
Expected: identifier=`com.lingmiaoai.app`、mainBinaryName=`lingmiao`、两个 Cargo name=`lingmiao`/`lingmiao_lib`、package name=`lingmiao`；各模块路径均为 `.lingmiao`

- [ ] **Step 3: 后端全量测试**

Run: `cd src-tauri && cargo +stable test --lib 2>&1 | tail -25`
Expected: 全部 PASS（含 3 个全局迁移 + 2 个项目迁移 + git 白名单用例）

- [ ] **Step 4: 前端构建 + 测试 + lint**

Run: `pnpm build && pnpm test && pnpm lint 2>&1 | tail -20`
Expected: 全部通过

- [ ] **Step 5: 手动冒烟（构建桌面应用后人工验证）**

> 以下需人工操作 GUI，无法纯命令完成。执行者应启动 `pnpm tauri dev` 后逐项确认：

1. **老数据迁移**：执行前确保存在 `~/.nezha`（含 projects.json）且无 `~/.lingmiao`。启动应用后确认：`~/.lingmiao` 已生成且含原数据，`~/.nezha` 已消失，项目/任务列表正常显示。
2. **全新环境**：临时移走 `~/.nezha` 与 `~/.lingmiao`，启动后确认正常创建 `~/.lingmiao`，无报错。
3. **项目内迁移**：打开一个含旧 `.nezha/config.toml`（带自定义 prompt_prefix）的项目，确认其变为 `.lingmiao/config.toml` 且 prompt_prefix 保留；附件、worktree 功能正常。
4. **应用身份**：确认应用以新 identifier 运行（macOS 可在「活动监视器」或包信息中核对），窗口标题仍为「灵妙」。

- [ ] **Step 6: 最终提交（若冒烟中有微调）**

```bash
git add -A
git commit -m "chore: nezha→lingmiao 改名收尾与回归验证" || echo "无残留改动，跳过"
```

---

## Self-Review 结论

- **Spec 覆盖**：A 全局目录（Task 1-3）、B 项目内目录（Task 4-5）、C 身份包名（Task 6）、D 标识符文案（Task 6-7）、自动迁移机制（Task 1/3/4）、验证（Task 8）——全部有对应任务。
- **超出 spec 但必须的耦合点**（已在计划内显式标注并配对处理）：事件名常量↔字面量、`nezha-empty-` Rust↔前端正则、worktree 分支前缀、localStorage keys、Cargo.lock。
- **决策固化**：localStorage 无需迁移（origin 隔离）；通用测试字符串夹具保留不动；历史文档不改；productName 不改。
- **类型一致性**：`lingmiao_dir()`/`ensure_lingmiao_dirs()`/`migrate_legacy_global_dir()`/`migrate_legacy_project_dir()` 命名在各 Task 间一致。

