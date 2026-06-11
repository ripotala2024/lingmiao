# 移除官版 claude-hud（HUD 已随 aib 自带）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在市场同步时停止默认安装 `claude-hud@claude-hud`，并对存量已装机器自动卸载插件、移除市场源、清插件缓存。

**Architecture:** 与 commit `f30f369`（删常量）+ `ad2ee00`（加 uninstall_legacy_*）已落地的 claude-mem 改造完全对称。改动单点：`src-tauri/src/lingmiao_init.rs`。新增 `uninstall_legacy_claude_hud()` 函数 + 在 `sync_marketplaces_inner` 末尾追加调用 + 删除 `MARKETPLACES`/`INSTALL_PLUGINS` 中的 claude-hud 条目。失败不阻塞 sync，仅 emit `lingmiao-market-progress` 事件告知 UI。

**Tech Stack:** Rust（Tauri 2 后端） · `parking_lot::Mutex`（共享状态，不涉及） · `cargo +stable`（必须用 stable 工具链编译）

**Spec:** `docs/superpowers/specs/2026-06-11-remove-claude-hud-design.md`

---

## 文件清单

- 修改：`src-tauri/src/lingmiao_init.rs`
  - 删 1 行：`MARKETPLACES` 第 31 行的 `("claude-hud", "jarrodwatts/claude-hud")`
  - 删 1 行：`INSTALL_PLUGINS` 第 42 行的 `"claude-hud@claude-hud"`
  - 在第 348 行（已有 claude-mem 清理块结束的 `}` 之后）追加 claude-hud 清理块
  - 在第 418 行（`uninstall_legacy_claude_mem` 结束后）追加 `uninstall_legacy_claude_hud` 函数

不新增文件，不新增测试模块（沿用 `legacy_cleanup_satisfied` 现有测试覆盖）。

---

## Task 1: 新增 `uninstall_legacy_claude_hud` 函数

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（在第 418 行 `uninstall_legacy_claude_mem` 函数结束的 `}` 后追加）

- [ ] **Step 1: 用 Edit 在 `uninstall_legacy_claude_mem` 函数后追加 `uninstall_legacy_claude_hud`**

定位锚点（第 415-418 行附近），原文：

```rust
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}
```

替换为（即在原结尾的 `}` 之后追加新函数）：

```rust
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}

/// 卸载官版 claude-hud@claude-hud：uninstall 插件 + remove 市场 + 删插件缓存。
/// 绝不触碰用户配置目录。返回 (ok, detail)。
fn uninstall_legacy_claude_hud() -> (bool, String) {
    let mut notes: Vec<String> = Vec::new();
    let mut ok = true;

    // 1) 卸载插件
    let un = run_shell("claude plugin uninstall claude-hud@claude-hud");
    if un.ok || legacy_cleanup_satisfied(&un.stderr) {
        notes.push("插件已卸载/本就未装".into());
    } else {
        ok = false;
        notes.push(format!("卸载失败：{}", un.stderr.trim()));
    }

    // 2) 移除市场源
    let rm = run_shell("claude plugin marketplace remove claude-hud");
    if rm.ok || legacy_cleanup_satisfied(&rm.stderr) {
        notes.push("市场已移除/本就不存在".into());
    } else {
        ok = false;
        notes.push(format!("移除市场失败：{}", rm.stderr.trim()));
    }

    // 3) 删插件缓存目录（不动用户配置目录）
    if let Some(root) = plugin_cache_root() {
        let dir = root.join("claude-hud").join("claude-hud");
        if dir.exists() {
            match std::fs::remove_dir_all(&dir) {
                Ok(_) => notes.push("插件缓存已清除".into()),
                Err(e) => {
                    ok = false;
                    notes.push(format!("清缓存失败：{e}"));
                }
            }
        } else {
            notes.push("无残留缓存".into());
        }
    }

    (ok, notes.join("；"))
}
```

- [ ] **Step 2: 验证编译通过**

运行：

```bash
cd src-tauri && cargo +stable build
```

期望：编译成功，无报错。会有 `unused function: uninstall_legacy_claude_hud` 的 warning（因为还没接入 sync_marketplaces_inner），是预期行为，下一个 Task 会消除。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): 新增 uninstall_legacy_claude_hud（暂未接入）"
```

---

## Task 2: 在 `sync_marketplaces_inner` 中接入清理调用

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:338-348`

- [ ] **Step 1: 用 Edit 在 claude-mem 清理块后追加 claude-hud 清理块**

定位原文（第 338-348 行）：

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

替换为：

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
    // 清理过时官版 claude-hud（HUD 已随 aib 自带）。不计入成败统计，仅 emit 告知。
    {
        let (ok, detail) = uninstall_legacy_claude_hud();
        emit(
            app,
            "lingmiao-market-progress",
            "清理过时插件 claude-hud@claude-hud",
            ok,
            &detail,
        );
    }
```

- [ ] **Step 2: 编译并跑全量测试**

```bash
cd src-tauri && cargo +stable build && cargo +stable test
```

期望：编译成功，warning 消失（函数已被引用）；所有测试通过。重点关注 `test_legacy_cleanup_satisfied_reuses_disable_rule` 仍通过。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "feat(init): 同步时调用 uninstall_legacy_claude_hud 自动清理残留"
```

---

## Task 3: 从 `MARKETPLACES` 与 `INSTALL_PLUGINS` 删除 claude-hud 条目

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:31`
- Modify: `src-tauri/src/lingmiao_init.rs:42`

- [ ] **Step 1: 删 `MARKETPLACES` 中的 claude-hud 行**

定位原文（第 27-32 行附近）：

```rust
    (
        "openai-codex",
        "https://github.com/openai/codex-plugin-cc.git",
    ),
    ("claude-hud", "jarrodwatts/claude-hud"), // owner/repo 简写，claude CLI 等价于完整 GitHub URL
];
```

替换为：

```rust
    (
        "openai-codex",
        "https://github.com/openai/codex-plugin-cc.git",
    ),
];
```

- [ ] **Step 2: 删 `INSTALL_PLUGINS` 中的 claude-hud 行**

定位原文（第 40-43 行附近）：

```rust
    "ui-ux-pro-max@ui-ux-pro-max-skill",
    "codex@openai-codex",
    "claude-hud@claude-hud",
];
```

替换为：

```rust
    "ui-ux-pro-max@ui-ux-pro-max-skill",
    "codex@openai-codex",
];
```

- [ ] **Step 3: 编译并跑全量测试**

```bash
cd src-tauri && cargo +stable build && cargo +stable test
```

期望：

- 编译成功无 warning
- 所有测试通过
- 特别关注两条**保留不动**的测试仍 PASS：
  - `is_valid_plugin_name("claude-hud@claude-hud")`（行 922 附近，纯字符串校验）
  - `inject_git_token("jarrodwatts/claude-hud", "TOK")`（行 992 附近，简写不注入 token）

如有任意一条 FAIL，说明改错了 —— 这两条是字符串/语法测试，与是否默认安装无关，绝不应受 Task 3 影响。

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/lingmiao_init.rs
git commit -m "chore(init): 移除 claude-hud@claude-hud 默认安装与市场（HUD 已随 aib 自带）"
```

---

## Task 4: 端到端验证（手工）

**Files:** 无代码改动。

- [ ] **Step 1: 前端 lint + 构建烟测**

```bash
pnpm lint && pnpm build
```

期望：均通过。前端无逻辑改动，本步骤是基线烟测。

- [ ] **Step 2: 干净环境同步验证**

启动 `pnpm tauri dev`，进入应用，触发"市场同步"。在 UI 进度面板查看：

```
清理过时插件 claude-hud@claude-hud  ✓
detail: 插件已卸载/本就未装；市场已移除/本就不存在；无残留缓存
```

期望 ok=true。

- [ ] **Step 3: 已装环境同步验证（如本机有残留）**

预置：

```bash
ls ~/.claude/plugins/cache/claude-hud/claude-hud 2>&1 || echo "无残留"
```

如显示"无残留"，可手动制造一份残留以触发删除路径：

```bash
mkdir -p ~/.claude/plugins/cache/claude-hud/claude-hud
echo '{}' > ~/.claude/plugins/cache/claude-hud/claude-hud/.plugin.json
```

再次触发"市场同步"，UI 应显示：

```
清理过时插件 claude-hud@claude-hud  ✓
detail: ...；插件缓存已清除
```

且：

```bash
ls ~/.claude/plugins/cache/claude-hud/claude-hud 2>&1
# 期望：No such file or directory
```

- [ ] **Step 4: 验证不会重装**

在 UI 触发市场同步后，查看插件列表，确认 `claude-hud@claude-hud` 不在默认安装名单内。也可命令行确认：

```bash
claude plugin list 2>&1 | grep -i claude-hud || echo "OK: claude-hud 不在已安装列表"
```

期望输出："OK: claude-hud 不在已安装列表"。

- [ ] **Step 5: 无需 commit**

本 Task 仅验证，不产生代码改动。如前 3 个 Task 都正确，本 Task 应一次跑通。

---

## Self-Review Notes

**Spec coverage 核对：**

| Spec § | 落点 |
|---|---|
| § 2 目标·不再默认安装 | Task 3（删 INSTALL_PLUGINS 行） |
| § 2 目标·不再注册市场 | Task 3（删 MARKETPLACES 行） |
| § 2 目标·已装机器自动卸载 | Task 1 + Task 2（新增函数 + 接入调用） |
| § 2 目标·失败可见 | Task 2（emit 进度） |
| § 2 目标·失败不阻塞 | Task 2（emit 而非 step，沿用 claude-mem 路径） |
| § 2 非目标·不动用户配置目录 | Task 1 函数注释明确，无任何对 `~/.claude-hud/` 类目录的引用 |
| § 3.1 删常量条目 | Task 3 |
| § 3.2 sync 内追加调用 | Task 2 |
| § 3.3 新增 uninstall 函数 | Task 1 |
| § 3.4 现有测试不动 | Task 3 Step 3 显式回归 |
| § 4.2 emit 字段 | Task 2 Step 1 中已对照写出 |
| § 6 自动化 cargo build/test | Task 1/2/3 各步执行 |
| § 6 手工验证 | Task 4 全部 |

**Placeholder 扫描：** 无 TBD/TODO，无"Add appropriate error handling"等模糊措辞。

**类型一致性：** `uninstall_legacy_claude_hud` 签名 `() -> (bool, String)` 与 `uninstall_legacy_claude_mem` 完全一致；调用方解构 `let (ok, detail) = ...` 在 Task 2 中精确写出。`legacy_cleanup_satisfied`、`plugin_cache_root`、`run_shell` 都是已存在的 pub(crate)/私有函数，行号在前置探查中已验证存在。

**保留不动测试核对：**

- 行 922 `is_valid_plugin_name("claude-hud@claude-hud")` —— 字符串语法校验，不依赖 INSTALL_PLUGINS
- 行 992 `inject_git_token("jarrodwatts/claude-hud", "TOK")` —— owner/repo 简写不注入 token 测试，不依赖 MARKETPLACES

两条均在 Task 3 Step 3 显式提示"应仍 PASS"。

---

## 执行约定

- 严格按 Task 顺序执行：Task 1 → Task 2 → Task 3 → Task 4
- Task 1 编译时出现 `unused function` warning 是预期的，Task 2 完成后自然消失
- 所有 cargo 命令必须用 `cargo +stable`（项目记忆：默认 nightly 会因 pathfinder_simd 报错）
- 三次代码 commit 各自独立，便于按需 revert

