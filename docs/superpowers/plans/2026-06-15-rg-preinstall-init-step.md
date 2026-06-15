# ripgrep（rg）预装初始化步骤 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 nezha 环境初始化流程新增 `rg`（ripgrep）预装步骤，包管理器优先 + GitHub release 二进制兜底，目标写入用户 PATH（mac/win）。

**Architecture:** 沿用现有初始化步骤的四点接入模式（命令 + 纯决策函数 + step_detail 预览 + lib 注册 + 前端 INIT_STEPS）。决策逻辑全部抽成无副作用纯函数并两平台单测；下载/解压/写 PATH 等副作用走 shell 命令（复用 `run_shell` / `run_shell_with`），不引入新 Rust 依赖。

**Tech Stack:** Rust（Tauri 2，`std::process::Command` via 既有 `run_shell`）、单测用 `#[cfg(test)]` 内联模块、前端 TypeScript（`INIT_STEPS` 数组）。

**Spec:** `docs/superpowers/specs/2026-06-15-rg-preinstall-init-step-design.md`

---

## File Structure

| 文件 | 责任 | 改动 |
|------|------|------|
| `src-tauri/src/lingmiao_init.rs` | 新增 rg 步骤：常量、纯决策函数、命令体、step_detail 分支、单测 | Modify |
| `src-tauri/src/lib.rs` | 注册 `lingmiao_init_rg` 命令 | Modify |
| `src/components/app-settings/lingmiao-init/InitStepList.tsx` | `INIT_STEPS` 增加 rg 条目 | Modify |

所有 Rust 改动集中在 `lingmiao_init.rs`（已是该模块职责），不新建文件，遵循现有大文件内组织模式。

---

## 编译/测试命令

- 单测：`cargo +stable test --lib lingmiao_init`（须加 `+stable`，默认 nightly 会因 pathfinder_simd 报错）
- 类型检查：`cargo +stable check`
- 前端类型检查：`pnpm build`

---

## Task 1: rg 版本常量 + 包管理器命令纯函数

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（在 `NPM_PACKAGES` 常量块之后、`CmdResult` 之前新增常量；纯函数放在文件后段命令区附近）

- [ ] **Step 1: 写失败测试**

在 `lingmiao_init.rs` 文件末尾 `#[cfg(test)] mod tests { ... }` 内追加：

```rust
    #[test]
    fn test_rg_pkg_command_per_platform() {
        // mac: 单条 brew
        let (kind, cmds) = rg_pkg_install_command(false);
        assert_eq!(kind, ShellKind::Default);
        assert_eq!(cmds, vec!["brew install ripgrep".to_string()]);

        // win: winget 在前，scoop 兜底在后
        let (kind, cmds) = rg_pkg_install_command(true);
        assert_eq!(kind, ShellKind::Default);
        assert_eq!(cmds.len(), 2);
        assert!(cmds[0].contains("winget install"));
        assert!(cmds[0].contains("BurntSushi.ripgrep"));
        assert!(cmds[1].contains("scoop install ripgrep"));
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_pkg_command_per_platform`
Expected: 编译失败，`cannot find function rg_pkg_install_command`

- [ ] **Step 3: 实现常量 + 纯函数**

在 `NPM_PACKAGES` 常量块之后新增：

```rust
/// ripgrep 兜底二进制锁定版本（GitHub release tag）。手动跟进升级，换取可复现 + 不被 API 限流。
const RG_VERSION: &str = "14.1.1";
```

在文件后段（紧邻 `claude_install_command` 风格的纯函数区）新增：

```rust
/// rg 包管理器安装命令序列。mac=brew 单条；win=winget 优先 + scoop 兜底。
/// 返回 (shell 类型, 命令序列)。命令序列按顺序执行，任一条让 rg 进 PATH 即成功。
pub(crate) fn rg_pkg_install_command(is_windows: bool) -> (ShellKind, Vec<String>) {
    if is_windows {
        (
            ShellKind::Default,
            vec![
                "winget install --id BurntSushi.ripgrep -e --accept-source-agreements --accept-package-agreements".to_string(),
                "scoop install ripgrep".to_string(),
            ],
        )
    } else {
        (ShellKind::Default, vec!["brew install ripgrep".to_string()])
    }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_pkg_command_per_platform`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): rg 包管理器安装命令纯函数 + 版本常量"
```

---

## Task 2: release asset URL 纯函数

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`

- [ ] **Step 1: 写失败测试**

在 `mod tests` 内追加：

```rust
    #[test]
    fn test_rg_release_asset_per_platform_arch() {
        // mac Apple Silicon
        let (url, kind) = rg_release_asset(false, "arm64").unwrap();
        assert!(url.contains("14.1.1"));
        assert!(url.ends_with("ripgrep-14.1.1-aarch64-apple-darwin.tar.gz"));
        assert_eq!(kind, ArchiveKind::TarGz);

        // mac Intel
        let (url, kind) = rg_release_asset(false, "x86_64").unwrap();
        assert!(url.ends_with("ripgrep-14.1.1-x86_64-apple-darwin.tar.gz"));
        assert_eq!(kind, ArchiveKind::TarGz);

        // win x64（arch 任意，win 只支持 x86_64 msvc）
        let (url, kind) = rg_release_asset(true, "x86_64").unwrap();
        assert!(url.ends_with("ripgrep-14.1.1-x86_64-pc-windows-msvc.zip"));
        assert_eq!(kind, ArchiveKind::Zip);

        // win arm64 不支持 → None
        assert!(rg_release_asset(true, "arm64").is_none());
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_release_asset_per_platform_arch`
Expected: 编译失败，`cannot find type ArchiveKind` / `cannot find function rg_release_asset`

- [ ] **Step 3: 实现枚举 + 纯函数**

在 `ShellKind` 枚举定义之后新增：

```rust
/// 兜底归档解压方式。
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ArchiveKind {
    TarGz,
    Zip,
}
```

新增纯函数（紧邻 `rg_pkg_install_command`）：

```rust
/// 由平台 + 架构算出 ripgrep release 下载 URL 与解压方式。
/// mac 区分 aarch64 / x86_64；win 仅支持 x86_64-msvc，其它架构返回 None。
pub(crate) fn rg_release_asset(is_windows: bool, arch: &str) -> Option<(String, ArchiveKind)> {
    let base = format!(
        "https://github.com/BurntSushi/ripgrep/releases/download/{RG_VERSION}"
    );
    if is_windows {
        if arch == "arm64" || arch == "aarch64" {
            return None;
        }
        let asset = format!("ripgrep-{RG_VERSION}-x86_64-pc-windows-msvc.zip");
        Some((format!("{base}/{asset}"), ArchiveKind::Zip))
    } else {
        let triple = if arch == "arm64" || arch == "aarch64" {
            "aarch64-apple-darwin"
        } else {
            "x86_64-apple-darwin"
        };
        let asset = format!("ripgrep-{RG_VERSION}-{triple}.tar.gz");
        Some((format!("{base}/{asset}"), ArchiveKind::TarGz))
    }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_release_asset_per_platform_arch`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): rg release asset URL 纯函数 + ArchiveKind"
```

---

## Task 3: bin 目录纯函数

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`

- [ ] **Step 1: 写失败测试**

在 `mod tests` 内追加：

```rust
    #[test]
    fn test_rg_bin_dir_per_platform() {
        let home = std::path::Path::new("/home/u");
        // mac: ~/.local/bin
        let d = rg_bin_dir(home, false);
        assert!(d.ends_with(".local/bin"));
        // win: ~/.nezha/bin
        let d = rg_bin_dir(home, true);
        assert!(d.ends_with(".nezha/bin"));
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_bin_dir_per_platform`
Expected: 编译失败，`cannot find function rg_bin_dir`

- [ ] **Step 3: 实现纯函数**

接收 home 作参数（便于单测，不在纯函数里调 `platform::home_dir`）：

```rust
/// 兜底二进制放置目录。mac=~/.local/bin，win=~/.nezha/bin。home 作参数便于单测。
pub(crate) fn rg_bin_dir(home: &std::path::Path, is_windows: bool) -> std::path::PathBuf {
    if is_windows {
        home.join(".nezha").join("bin")
    } else {
        home.join(".local").join("bin")
    }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_bin_dir_per_platform`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): rg 兜底 bin 目录纯函数"
```

---

## Task 4: PATH 写入纯函数（rc 文件选择 + 幂等行）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`

mac 侧 PATH 写入的决策逻辑（选哪个 rc、写什么行、是否已存在）抽成纯函数单测；实际写文件是 Task 6 命令体的副作用。

- [ ] **Step 1: 写失败测试**

在 `mod tests` 内追加：

```rust
    #[test]
    fn test_rg_shell_rc_selection() {
        let home = std::path::Path::new("/home/u");
        assert!(rg_shell_rc("/bin/zsh", home).ends_with(".zshrc"));
        assert!(rg_shell_rc("/usr/bin/bash", home).ends_with(".bashrc"));
        // 未知 shell 回退 .profile
        assert!(rg_shell_rc("/usr/bin/fish", home).ends_with(".profile"));
    }

    #[test]
    fn test_rg_path_export_line_and_idempotency() {
        let line = rg_path_export_line("/home/u/.local/bin");
        assert!(line.contains("/home/u/.local/bin"));
        assert!(line.contains("# added by nezha"));

        // 已含该行 → 不需再写
        let existing = format!("export A=1\n{line}\n");
        assert!(!rg_rc_needs_line(&existing, &line));
        // 不含 → 需要写
        assert!(rg_rc_needs_line("export A=1\n", &line));
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --lib lingmiao_init::tests::test_rg_shell_rc`
Expected: 编译失败，`cannot find function rg_shell_rc`

- [ ] **Step 3: 实现三个纯函数**

```rust
/// 由 $SHELL 推断主 rc 文件。zsh→.zshrc，bash→.bashrc，其它回退 .profile。
pub(crate) fn rg_shell_rc(shell: &str, home: &std::path::Path) -> std::path::PathBuf {
    if shell.contains("zsh") {
        home.join(".zshrc")
    } else if shell.contains("bash") {
        home.join(".bashrc")
    } else {
        home.join(".profile")
    }
}

/// 追加进 rc 的 PATH 行，带 nezha 标记便于回溯。
pub(crate) fn rg_path_export_line(bin_dir: &str) -> String {
    format!("export PATH=\"{bin_dir}:$PATH\" # added by nezha")
}

/// rc 内容是否还需要写入该行（幂等：已含则不写）。
pub(crate) fn rg_rc_needs_line(existing: &str, line: &str) -> bool {
    !existing.contains(line)
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --lib lingmiao_init`
Expected: PASS（已有 rg 测试全绿）

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): rg PATH 写入决策纯函数（rc 选择 + 幂等行）"
```

---

## Task 5: step_detail 只读预览分支

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（`build_step_detail` 函数的 `match key` 块）

- [ ] **Step 1: 写失败测试**

在 `mod tests` 内追加：

```rust
    #[test]
    fn test_step_detail_rg() {
        let d = build_step_detail("rg").unwrap();
        assert_eq!(d.key, "rg");
        // 预览须含包管理器命令与兜底说明
        let all: String = d.items.iter().map(|i| i.command.clone()).collect();
        assert!(all.contains("ripgrep") || all.contains("rg"));
        assert!(!d.items.is_empty());
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --lib lingmiao_init::tests::test_step_detail_rg`
Expected: FAIL，`called Option::unwrap() on a None value`（"rg" 未知 key 返回 None）

- [ ] **Step 3: 在 `build_step_detail` 的 match 中新增 "rg" 分支**

在 `"lsp" => Some(...)` 分支之后、`_ => None` 之前插入：

```rust
        "rg" => {
            let is_win = cfg!(windows);
            let (_, pkg_cmds) = rg_pkg_install_command(is_win);
            let mut items: Vec<StepItem> = pkg_cmds
                .iter()
                .map(|c| item("包管理器".into(), c.clone()))
                .collect();
            items.push(item(
                "兜底".into(),
                format!(
                    "无包管理器时从官方 release 下载 ripgrep {RG_VERSION} 静态二进制并写入 PATH"
                ),
            ));
            Some(StepDetail {
                key: "rg".into(),
                label: "ripgrep (rg)".into(),
                description: "检测 rg；缺失则包管理器优先安装，无包管理器时下载官方二进制兜底（写入用户 PATH）"
                    .into(),
                items,
            })
        }
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --lib lingmiao_init::tests::test_step_detail_rg`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): rg 步骤只读预览分支"
```

---

## Task 6: `lingmiao_init_rg` 命令体（副作用编排）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（紧邻 `lingmiao_init_rtk` 命令处新增）

命令体是副作用编排，不写单测（决策逻辑已在 Task 1-5 单测覆盖）。靠 `cargo +stable check` 保证可编译，靠 `cargo clippy` 保证无警告。

- [ ] **Step 1: 实现辅助函数（探测 mac 架构）**

在纯函数区新增：

```rust
/// 探测 mac CPU 架构（uname -m）。返回 "arm64" / "x86_64"，失败默认 x86_64。
fn rg_detect_arch() -> String {
    let out = run_shell("uname -m");
    let s = out.stdout.trim();
    if s.contains("arm64") || s.contains("aarch64") {
        "arm64".to_string()
    } else {
        "x86_64".to_string()
    }
}
```

- [ ] **Step 2: 实现兜底下载+解压+写 PATH（返回 detail 文案，PATH 失败不致命）**

```rust
/// 二进制兜底：下载 release 解压到 bin 目录并尝试写 PATH。
/// 返回 (二进制是否就位, detail 文案)。PATH 写入失败不影响第一项。
fn rg_fallback_binary() -> (bool, String) {
    let is_win = cfg!(windows);
    let Some(home) = crate::platform::home_dir() else {
        return (false, "找不到用户目录，无法兜底安装".into());
    };
    let arch = if is_win { "x86_64".to_string() } else { rg_detect_arch() };
    let Some((url, _kind)) = rg_release_asset(is_win, &arch) else {
        return (
            false,
            format!("当前平台/架构（{arch}）无官方 rg 二进制，请手动安装：https://github.com/BurntSushi/ripgrep/releases"),
        );
    };
    let bin_dir = rg_bin_dir(&home, is_win);
    let bin_dir_str = bin_dir.to_string_lossy().to_string();
    if std::fs::create_dir_all(&bin_dir).is_err() {
        return (false, format!("无法创建目录 {bin_dir_str}"));
    }

    let dl = if is_win {
        rg_download_extract_win(&url, &bin_dir_str)
    } else {
        rg_download_extract_unix(&url, &bin_dir_str)
    };
    if !dl.ok {
        return (
            false,
            format!("下载/解压失败：{}。可手动安装：{url}", dl.stderr.trim()),
        );
    }

    // PATH 写入失败不致命
    let path_note = rg_write_path(&home, &bin_dir_str, is_win);
    (true, format!("已安装到 {bin_dir_str}。{path_note}"))
}
```

- [ ] **Step 3: 实现两平台下载解压（shell 命令，复用 run_shell_with）**

```rust
/// mac：curl 下 tar.gz 到临时文件，tar 解出 rg 二进制到 bin_dir。
fn rg_download_extract_unix(url: &str, bin_dir: &str) -> CmdResult {
    let cmd = format!(
        "set -e; tmp=$(mktemp -d); curl -fsSL '{url}' -o \"$tmp/rg.tar.gz\"; \
         tar -xzf \"$tmp/rg.tar.gz\" -C \"$tmp\"; \
         f=$(find \"$tmp\" -type f -name rg | head -n1); \
         cp \"$f\" '{bin_dir}/rg'; chmod +x '{bin_dir}/rg'; rm -rf \"$tmp\""
    );
    run_shell(&cmd)
}

/// win：PowerShell 下 zip 解压取 rg.exe 到 bin_dir。
fn rg_download_extract_win(url: &str, bin_dir: &str) -> CmdResult {
    let cmd = format!(
        "$ErrorActionPreference='Stop'; $tmp=Join-Path $env:TEMP ([guid]::NewGuid()); \
         New-Item -ItemType Directory -Path $tmp | Out-Null; \
         Invoke-WebRequest -Uri '{url}' -OutFile \"$tmp\\rg.zip\"; \
         Expand-Archive -Path \"$tmp\\rg.zip\" -DestinationPath $tmp -Force; \
         $f=Get-ChildItem -Path $tmp -Recurse -Filter rg.exe | Select-Object -First 1; \
         Copy-Item $f.FullName -Destination '{bin_dir}\\rg.exe' -Force; \
         Remove-Item -Recurse -Force $tmp"
    );
    run_shell_with(&cmd, ShellKind::PowerShell)
}
```

- [ ] **Step 4: 实现 PATH 写入（mac 改 rc / win 改用户环境变量，失败不致命）**

```rust
/// 写 PATH（失败不致命，返回提示文案）。mac 幂等追加 rc；win 改用户级 PATH。
fn rg_write_path(home: &std::path::Path, bin_dir: &str, is_win: bool) -> String {
    if is_win {
        // 读改写用户级 PATH（不用 setx，规避截断）；已含则跳过
        let cmd = format!(
            "$p=[Environment]::GetEnvironmentVariable('PATH','User'); \
             if ($p -notlike '*{bin_dir}*') {{ \
               [Environment]::SetEnvironmentVariable('PATH', $p + ';{bin_dir}', 'User') }}"
        );
        let r = run_shell_with(&cmd, ShellKind::PowerShell);
        if r.ok {
            "已写入用户 PATH，需重开终端生效".into()
        } else {
            format!("PATH 未写入，请手动把 {bin_dir} 加入用户 PATH")
        }
    } else {
        let shell = std::env::var("SHELL").unwrap_or_default();
        let rc = rg_shell_rc(&shell, home);
        let line = rg_path_export_line(bin_dir);
        let existing = std::fs::read_to_string(&rc).unwrap_or_default();
        if !rg_rc_needs_line(&existing, &line) {
            return "PATH 已在 shell 配置中".into();
        }
        let new = format!("{existing}\n{line}\n");
        if std::fs::write(&rc, new).is_ok() {
            format!("已写入 {}，需重开终端生效", rc.to_string_lossy())
        } else {
            format!("PATH 未写入，请手动把 {bin_dir} 加入 PATH")
        }
    }
}
```

- [ ] **Step 5: 实现 Tauri 命令体**

紧邻 `lingmiao_init_rtk` 之后新增：

```rust
/// 步骤：预装 ripgrep（rg）。已装跳过；否则包管理器优先，无包管理器则二进制兜底（写用户 PATH）。
#[tauri::command]
pub async fn lingmiao_init_rg() -> Result<CmdResult, String> {
    tokio::task::spawn_blocking(|| {
        // 1. 已装跳过
        if !crate::platform::detect_path("rg").is_empty() {
            return CmdResult { ok: true, stdout: "rg 已安装，跳过".into(), stderr: String::new() };
        }
        // 2. 包管理器优先
        let (kind, cmds) = rg_pkg_install_command(cfg!(windows));
        for c in &cmds {
            let _ = run_shell_with(c, kind);
            if !crate::platform::detect_path("rg").is_empty() {
                return CmdResult { ok: true, stdout: format!("已通过包管理器安装：{c}"), stderr: String::new() };
            }
        }
        // 3. 二进制兜底
        let (ok, detail) = rg_fallback_binary();
        if ok {
            CmdResult { ok: true, stdout: detail, stderr: String::new() }
        } else {
            CmdResult { ok: false, stdout: String::new(), stderr: detail }
        }
    })
    .await
    .map_err(|e| e.to_string())
}
```

- [ ] **Step 6: 编译 + clippy 验证**

Run: `cargo +stable check && cargo +stable clippy --lib 2>&1 | grep -i "warning\|error" | head`
Expected: 无 error；新代码无 clippy warning

- [ ] **Step 7: 跑全量 rg 单测确保未回归**

Run: `cargo +stable test --lib lingmiao_init`
Expected: 全部 PASS

- [ ] **Step 8: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): lingmiao_init_rg 命令体（包管理器优先 + 二进制兜底 + 写 PATH）"
```

---

## Task 7: lib.rs 注册命令 + 前端 INIT_STEPS 接入

**Files:**
- Modify: `src-tauri/src/lib.rs`（`invoke_handler!` 列表，`lingmiao_init_lsp` 之后）
- Modify: `src/components/app-settings/lingmiao-init/InitStepList.tsx`（`INIT_STEPS` 数组）

- [ ] **Step 1: lib.rs 注册命令**

在 `lingmiao_init::lingmiao_init_lsp,` 之后新增一行：

```rust
            lingmiao_init::lingmiao_init_rg,
```

- [ ] **Step 2: 前端加 INIT_STEPS 条目**

在 `InitStepList.tsx` 的 `INIT_STEPS` 数组中，`rtk` 与 `lsp` 之间（或末尾，顺序不强制）插入：

```typescript
  { key: "rg", label: "ripgrep (rg)", command: "lingmiao_init_rg" },
```

- [ ] **Step 3: Rust 编译验证**

Run: `cargo +stable check`
Expected: 无 error（命令已注册，签名匹配 `Result<CmdResult, String>`）

- [ ] **Step 4: 前端类型检查**

Run: `pnpm build`
Expected: tsc 通过，无类型错误

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lib.rs src/components/app-settings/lingmiao-init/InitStepList.tsx
git commit -m "feat(init): 注册 lingmiao_init_rg + 前端 rg 步骤接入"
```

---

## Task 8: 文档同步

**Files:**
- Modify: `AGENTS.md`（初始化步骤说明处，如有步骤清单）
- Modify: `CHANGELOG.md`（若存在）

- [ ] **Step 1: 检查 AGENTS.md 是否列了初始化步骤清单**

Run: `grep -n "RTK\|agent-browser\|LSP 环境\|初始化" AGENTS.md | head`
若有步骤清单，补一行 rg；若无则跳过该文件。

- [ ] **Step 2: 更新 CHANGELOG（若存在）**

Run: `test -f CHANGELOG.md && echo EXISTS || echo NONE`
若 EXISTS，在最新版本段落加：

```markdown
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）
```

- [ ] **Step 3: 提交**

```bash
git add -A
git commit -m "docs: 同步 rg 预装初始化步骤说明"
```

---

## 验收清单

- [ ] `cargo +stable test --lib lingmiao_init` 全绿（含 5 个新 rg 单测）
- [ ] `cargo +stable check` 无 error
- [ ] `cargo +stable clippy --lib` 新代码无 warning
- [ ] `pnpm build` 通过
- [ ] 初始化面板出现 "ripgrep (rg)" 步骤，点击可见预览详情
- [ ] 已装 rg 的机器点执行 → 显示"已安装，跳过"
- [ ] 文档已同步

