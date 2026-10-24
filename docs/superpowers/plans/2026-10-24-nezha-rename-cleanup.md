# nezha 命名残留清理 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 清掉 2026-06 改名遗留的 nezha 命名，并修掉其中两个真 bug（hooks/events 目录分居、终端设置事件名失配）。

**Architecture:** 按「同一字符串、不同性质」分 9 个 task：先修两个真 bug（Task 1-2），再按契约层级从内到外改名（Rust 内部标识符 → 前端 DOM/DnD → localStorage → 用户文案 → 文档），最后做残留审计收口。外部契约（已注入用户配置的 hook 环境变量与 marker、外部服务 URL、项目级 legacy 迁移路径）一律保留并就地注释。

**Tech Stack:** React 19 + TypeScript + Vite · Tauri 2 + Rust · Vitest · cargo test

**Spec:** `docs/superpowers/specs/2026-10-24-nezha-rename-cleanup-design.md`

**Tier:** 2（无 `.aib-session-state.json`，按默认）

## Global Constraints

- **不改** `src-tauri/tauri.conf.json` 的 `identifier = "com.hanshutx.nezha"`（spec §3.1，用户已决定）。不改、不提议改。
- **不改** `src-tauri/src/config.rs` 的 `.nezha` 项目级 legacy 迁移路径（`:97` `:239` `:245` `:257` `:259`）及其测试（spec §4.3）。
- **不改** `src-tauri/src/storage.rs` 的 `migrate_legacy_global_dir_at`（`:128-160`）与 `merge_dir_into`，及 `:309` `:326` `:354` `:378` 的测试 —— `~/.nezha` → `~/.lingmiao` 全局迁移，老用户的 `projects.json` 靠它搬过来，删了项目列表直接空。Task 3 只删同文件的 `nezha_dir()` 别名函数。
- **不改** §4.2 的外部契约标识符，选 spec 倾向的**保守**方案：`NEZHA_TASK_ID` / `NEZHA_EVENT_DIR` / `NEZHA_AGENT`（`nezha-hook.mjs` + `pty.rs`）、`NEZHA_MARKER_FIELD = "_nezha_managed"`、`CODEX_BEGIN` / `CODEX_END` marker 字符串，全部保留原值，仅补注释说明历史原因。
- **不改** `src-tauri/src/notification.rs:14` `:238` 的 `https://nezha.hanshutx.com/` —— 真实外部服务端点与 URL 白名单前缀，改了功能直接断。
- **不改** `src-tauri/src/happy.rs` 的 `X-Happy-Client: "cli-coding-session/nezha"`（4 处）—— 发给 happy 服务端的 client 标识，且 happy 入口已下线（`HAPPY_ENABLED=false`），改名零收益。
- **不改** `CHANGELOG.md` 历史条目、`docs/superpowers/**`、`docs/plans/**`、`docs/releases/**` —— 都是归档记录（spec §4.6）。
- **不删** `~/.nezha/` 旧目录。见 Review Focus 第 1 条。
- 仓库 URL 一律指向 `origin` = `https://github.com/ripotala2024/lingmiao`（已 `git remote -v` 确认存在；`upstream` 仍是 `hanshuaikang/nezha`）。
- 中文文案用「灵妙」，英文文案用「LingMiao」。
- 终端红线文件（`TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts` / `ShellTerminalPanel.tsx` / `pty.rs`）本计划内**只做标识符与注释的机械替换**，不动任何控制流、不删任何抑制属性或守卫。
- 验证命令：`pnpm lint` · `pnpm test` · `pnpm build` · `cd src-tauri && cargo +stable test`（记忆 `nezha-cargo-stable-toolchain`：默认 nightly 会因 pathfinder_simd 报错）。

## 调研已确认的事实（实现时不要重新推断）

1. **hooks 目录的实际生效路径是 `~/.nezha/hooks`**。`~/.nezha/hooks/nezha-hook.mjs` 时间戳 `Oct 22 21:54`（2785 B），`~/.lingmiao/hooks/nezha-hook.mjs` 是 `Jun 14`（2702 B）的陈旧副本。原因：`storage.rs::migrate_legacy_global_dir_at` 走 merge 分支时 dst 已有同名文件则保留 dst 不覆盖，而 `hooks.rs::hooks_dir()` 之后又往 `.nezha/hooks` 重新写。
2. **hooks 目录与 events 目录都是瞬态数据，不需要写迁移**。`hooks.rs::write_hook_script` + `write_claude_settings` 每次启动 `atomic_write` 覆写这两个文件；`event_watcher.rs::run_loop` 启动时对 `events_root()` 执行 `remove_dir_all` + `create_dir_all`。改路径后新目录由程序自动重建，`.lingmiao/events` 里现存的 159 个陈旧目录会被首次启动清掉（预期行为）。
3. **Codex / Claude 的 hook 引用路径会自愈**。Codex 走 `inject_codex_text` 按 marker 整块替换，每次启动重写含绝对脚本路径的块；Claude 走 `--settings <nezha_claude_settings_path()>`，路径实时计算。
4. **`appSettings.nezhaDescription` 是死 key**。`src/i18n.tsx:161`（en）`:914`（zh）无任何引用点；`AboutPanel.tsx:55` 用的是已存在的 `appSettings.lingmiaoDescription`（`:156` / `:909`）。直接删两处即可。
5. **`appSettings.starHint`（`:168` / `:920`）里的 "nezha 项目" 保留** —— 指代真实上游项目 `hanshuaikang/nezha`，不是本应用名。`src/components/app-settings/thanks-data.ts` 注释里的 `hanshuaikang/nezha` 同理（数据来源说明）。
6. **`~/.nezha/projects.json`、`~/.nezha/settings.json` 是死数据** —— `storage.rs::projects_path()` 与 `app_settings` 都走 `lingmiao_dir()`。本计划不读不删。

## Review Focus

1. **老 Codex 用户 + node 缺失时删旧目录会断 hook**：`ensure_installed()` 在 `detect_node()` 返回 None 时早退，不重写 Codex config，用户 `~/.codex/config.toml` 里的 marker 块仍指向 `~/.nezha/hooks/nezha-hook.mjs`。此时若删了旧目录，hook 彻底失效且无报错。→ 不删旧目录；Task 1 用测试钉住「改路径不触碰 legacy 目录」。
2. **localStorage key 改名静默重置用户偏好**：`nezha:rail-projects-ordered` 是一次性迁移哨兵，key 换名会让 rail 排序迁移重跑一次、打乱用户手排顺序。→ Task 6 所有 key 带旧 key 读取回落 + 测试。
3. **DnD MIME 字面量漏改导致拖拽静默失效**：`application/x-nezha-file` 在 `dragUtils.ts` 是常量，但 `TerminalView.tsx:483` 与 `PromptEditor.tsx:870` 是裸字面量，改一半就断且无任何报错。→ Task 5 两处字面量改为导入常量 + 测试。
4. **i18n en/zh 词典 key 不对称**：删 / 改 key 时只动一边，`t()` 会静默回落 en 或直接露出裸 key。→ Task 7 加 en/zh key 集合相等的断言测试。
5. **rc 文件被重复追加 PATH 行**：`rg_path_export_line` 的 `# added by nezha` 标记改名后，若 `rg_rc_needs_line` 只认新标记，老用户每次兜底安装都追加一行 export。→ Task 4 让幂等判定同时识别新旧标记 + 测试。

---

### Task 1: hooks / events 目录归位（真 bug，spec §4.1）

**Files:**
- Modify: `src-tauri/src/hooks.rs:79-89`（`hooks_dir` / `events_root`）、`:1-12`（模块注释里的路径）
- Modify: `src-tauri/src/event_watcher.rs:4`（注释路径）
- Modify: `src-tauri/src/lib.rs:254`（注释路径）
- Test: `src-tauri/src/hooks.rs` 的 `#[cfg(test)] mod tests`

**Interfaces:**
- Consumes: `crate::storage::lingmiao_dir() -> Result<PathBuf, String>`（`storage.rs:103`，返回 `~/.lingmiao`）
- Produces: `hooks_dir()` / `events_root()` 签名不变，返回值改为 `~/.lingmiao/hooks` 与 `~/.lingmiao/events`；供 `script_path()` / `nezha_claude_settings_path()` / `events_dir_for()` / `event_watcher::run_loop` 复用

- [ ] **Step 1: 写失败测试**

在 `hooks.rs` 的 tests 模块加两个测试。`hooks_dir()` / `events_root()` 依赖真实 home，用路径后缀断言而非完整路径比较：

```rust
#[test]
fn hooks_and_events_dirs_live_under_lingmiao() {
    let hooks = hooks_dir().unwrap();
    assert!(hooks.ends_with("hooks"));
    assert!(hooks.parent().unwrap().ends_with(".lingmiao"));
    let events = events_root().unwrap();
    assert!(events.ends_with("events"));
    assert!(events.parent().unwrap().ends_with(".lingmiao"));
}

#[test]
fn hook_paths_never_reference_legacy_dir() {
    // Review Focus 1：旧目录不可被新代码触碰（既不读也不删）
    for p in [hooks_dir().unwrap(), script_path().unwrap(), events_root().unwrap()] {
        assert!(!p.to_string_lossy().contains(".nezha"));
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test hooks:: -- --nocapture`
Expected: FAIL，断言 `.lingmiao` 处 panic（当前返回 `.nezha`）

- [ ] **Step 3: 改 `hooks_dir()` 与 `events_root()` 的实现**

两者都改为复用 `crate::storage::lingmiao_dir()?`，不再用本模块的 `home_dir()?.join(".nezha")`。`home_dir()` 其余调用点（`claude_settings_path` / `codex_config_path`）保持不变。

- [ ] **Step 4: 更新三处注释里的过期路径**

`hooks.rs:4` 的 `~/.nezha/hooks/nezha-hook.mjs`、`event_watcher.rs:4` 的 `~/.nezha/events/<task_id>/events.jsonl`、`lib.rs:254` 的 `~/.nezha 文件` 改为 `.lingmiao`。在 `hooks_dir()` 上方加一行注释，记录「2026-06 改名漏改导致 hooks 与 settings 分居，旧目录不删（Codex config 可能仍指向旧脚本）」。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test hooks:: event_watcher::`
Expected: PASS

- [ ] **Step 6: 手工验证三种用户状态**

| 场景 | 构造方式 | 期望 |
|---|---|---|
| 全新用户 | 临时改 `$HOME` 到空目录启动 | hooks 落 `~/.lingmiao/hooks`，不创建 `~/.nezha` |
| 老用户只有旧目录 | 备份后删 `~/.lingmiao/hooks`，保留 `~/.nezha/hooks` | 启动后新目录重建、hook 事件正常到达前端（任务状态会变），`~/.nezha/hooks` 原文件仍在 |
| 两目录都有 | 当前机器现状 | `~/.lingmiao/hooks/nezha-hook.mjs` 被刷新为最新内容，Codex config marker 块路径指向 `.lingmiao` |

回归检查：起一个 claude 任务，确认 `task-status` / `task-session` 事件仍到达前端（hook 链路未断）。记录验证结果，无法验证的项显式声明。

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/hooks.rs src-tauri/src/event_watcher.rs src-tauri/src/lib.rs
git commit -m "fix(hooks): move hooks and events dirs to ~/.lingmiao"
```

---

### Task 2: 终端设置事件名失配（真 bug，spec 未覆盖）

**Files:**
- Modify: `src/components/TerminalView.tsx:410-411`
- Test: `src/test/terminal-settings-event.test.ts`（新建）

**Interfaces:**
- Consumes: `APP_SETTINGS_CHANGED_EVENT`（`src/components/app-settings/types.ts:150`，值 `"lingmiao:app-settings-changed"`）
- Produces: 无新接口

**Bug 描述：** `TerminalView.tsx:410-411` 用裸字面量 `"nezha:app-settings-changed"` 注册 / 注销监听，而所有 dispatch 侧（`GeneralPanel` / `ShortcutsPanel` / `AgentPathSection` / `AgentModelCatalogSection`）发的是常量值 `"lingmiao:app-settings-changed"`。结果：用户在设置里改「插入换行组合键」后，运行中的终端不刷新 `shiftEnterNewlineRef`，必须重启应用才生效。

- [ ] **Step 1: 写失败测试**

新建 `src/test/terminal-settings-event.test.ts`。不渲染终端（xterm 在 jsdom 下不可用），直接断言源文件不含裸字面量——这是失配的根因，也是回归点：

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

describe("terminal reacts to the shared app-settings event", () => {
  it("TerminalView listens on APP_SETTINGS_CHANGED_EVENT, not a stale literal", () => {
    const src = readFileSync("src/components/TerminalView.tsx", "utf8");
    expect(src).not.toContain("nezha:app-settings-changed");
    expect(src).toContain("APP_SETTINGS_CHANGED_EVENT");
  });

  it("the shared event name is namespaced to lingmiao", () => {
    expect(APP_SETTINGS_CHANGED_EVENT).toBe("lingmiao:app-settings-changed");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- terminal-settings-event`
Expected: FAIL，第一个用例命中 `nezha:app-settings-changed`

- [ ] **Step 3: 改为导入常量**

`TerminalView.tsx` 从 `./app-settings/types` 导入 `APP_SETTINGS_CHANGED_EVENT`，替换 `:410` `:411` 两处字面量。只改事件名来源，不动 effect 的依赖数组与 `loadNewlineShortcut` 实现（终端红线）。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm test -- terminal-settings-event && pnpm lint`
Expected: PASS

- [ ] **Step 5: 手工验证**

`pnpm tauri dev` → 开一个运行中任务的终端 → 设置里切换「插入换行组合键」→ 不重启应用，终端的 Shift+Enter 行为立即跟随。截图留作 PR 证据（设置面板 + 终端，暗色 / 亮色各一）。

- [ ] **Step 6: 提交**

```bash
git add src/components/TerminalView.tsx src/test/terminal-settings-event.test.ts
git commit -m "fix(terminal): listen on the shared app-settings event name"
```

---

### Task 3: Rust 内部标识符改名 + 外部契约就地注释（spec §4.2 保守 / §4.4）

**Files:**
- Modify: `src-tauri/src/storage.rs:108-110`（删 `nezha_dir()` 别名）
- Modify: `src-tauri/src/app_settings.rs:11` `:790` `:1039`（import 与两处调用）
- Modify: `src-tauri/src/hooks.rs`：`nezha_claude_settings_path` / `nezha_claude_settings_needed` / `is_nezha_managed` / `codex_config_has_nezha` 改名；`NEZHA_MARKER_FIELD` / `CODEX_BEGIN` / `CODEX_END` **保留原值**并加注释
- Modify: `src-tauri/src/pty.rs:239-246` `:814` `:826` `:1158` `:1174` `:1495` `:1519`（`setup_nezha_env` 改名 + `nezha_claude_settings_path` 调用点）
- Modify: `src-tauri/src/nezha-hook.mjs` → 重命名为 `src-tauri/src/lingmiao-hook.mjs`；同步 `hooks.rs:34` 的 `include_str!` 与 `:84` 的落盘文件名
- Test: `src-tauri/src/hooks.rs` tests（已有的 `claude_uninject_removes_nezha_only` 等按新名调整）

**Interfaces:**
- Consumes: `crate::storage::lingmiao_dir()`（Task 1 已确认存在）
- Produces:
  - `storage::nezha_dir()` **删除**；全部调用点改用 `lingmiao_dir()`
  - `hooks::lingmiao_claude_settings_path() -> Result<PathBuf, String>`（原 `nezha_claude_settings_path`，`pub`，`pty.rs` 三处调用）
  - `hooks::script_path()` 返回值文件名变为 `lingmiao-hook.mjs`
  - `pty::setup_hook_env(cmd: &mut CommandBuilder, task_id: &str, agent: &str)`（原 `setup_nezha_env`，私有）
  - `NEZHA_TASK_ID` / `NEZHA_EVENT_DIR` / `NEZHA_AGENT` 三个环境变量名、`_nezha_managed` 字段值、Codex marker 字符串**全部不变**

- [ ] **Step 1: 写失败测试**

在 `hooks.rs` tests 加一个契约守卫测试，钉住「改名不能波及外部契约」：

```rust
#[test]
fn external_hook_contract_values_are_frozen() {
    // 已注入用户 ~/.codex/config.toml 与历史 settings.json 的标识符，改值会让
    // 应用认不出自己注入的 hook（spec §4.2 保守方案）。
    assert_eq!(NEZHA_MARKER_FIELD, "_nezha_managed");
    assert!(CODEX_BEGIN.contains("nezha-managed-begin"));
    assert_eq!(CODEX_END, "# <<< nezha-managed-end <<<");
    assert!(HOOK_SCRIPT.contains("NEZHA_TASK_ID"));
    assert!(HOOK_SCRIPT.contains("NEZHA_EVENT_DIR"));
    assert!(HOOK_SCRIPT.contains("NEZHA_AGENT"));
}

#[test]
fn hook_script_lands_with_the_new_file_name() {
    assert!(script_path().unwrap().ends_with("lingmiao-hook.mjs"));
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test hooks::tests::hook_script_lands`
Expected: FAIL（当前落盘名是 `nezha-hook.mjs`）

- [ ] **Step 3: 重命名 mjs 文件并改名内部标识符**

```bash
git mv src-tauri/src/nezha-hook.mjs src-tauri/src/lingmiao-hook.mjs
```

然后：
- `hooks.rs:34` 的 `include_str!("nezha-hook.mjs")` → `include_str!("lingmiao-hook.mjs")`；`:84` 的 `join("nezha-hook.mjs")` → `join("lingmiao-hook.mjs")`
- `lingmiao-hook.mjs:2` 注释里的 "Nezha hook bridge — managed by the Nezha desktop app" 改为灵妙；`:3` `:9` `:10` `:39` 的 `NEZHA_*` 环境变量**不动**，在 `:3` 的守卫注释后补一句「变量名保留 NEZHA_ 前缀：已注入用户全局配置的契约，改名会让存量 hook 收不到 task id」
- `nezha_claude_settings_path` → `lingmiao_claude_settings_path`，`nezha_claude_settings_needed` → `lingmiao_claude_settings_needed`，`is_nezha_managed` → `is_managed_entry`，`codex_config_has_nezha` → `codex_config_has_managed_block`
- `NEZHA_MARKER_FIELD` / `CODEX_BEGIN` / `CODEX_END` 三个常量**名与值都保留**（名字里的 NEZHA 与值一致，改名反而割裂），在 `:36` 上方加注释说明为何冻结
- `storage.rs:108-110` 删掉 `nezha_dir()` 别名；`app_settings.rs:11` import 改 `lingmiao_dir`，`:790` `:1039` 两处调用同步
- `pty.rs`：`setup_nezha_env` → `setup_hook_env`（3 个调用点 `:826` `:1174` `:1519`）；`:814` `:1158` `:1495` 的 `nezha_claude_settings_path` 跟随改名
- 全部 Rust 注释里的「Nezha」改「灵妙」，`pty.rs:1082` `:1098` `:1438` 等提到 `NEZHA_*` 变量名的地方保留变量名原文

- [ ] **Step 4: 调整受影响的既有测试**

`hooks.rs` 的 `claude_uninject_removes_nezha_only` 改名为 `claude_uninject_removes_managed_only`，内部 `is_nezha_managed` 调用跟随；`:726` `:731` `:737` 的 Windows 路径 fixture `C:\hooks\nezha-hook.mjs` 改 `lingmiao-hook.mjs`；`:854` 的 temp 文件前缀 `nezha-codex-` 改 `lingmiao-codex-`。断言语义不变。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test`
Expected: PASS（全量，确认无遗漏调用点）

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/
git commit -m "refactor(hooks): rename internal nezha identifiers to lingmiao"
```

---

### Task 4: Rust 杂项路径与测试 fixture 改名（spec §4.4）

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:230-233`（Windows 兜底 bin 目录）、`:250-252`（rc PATH 标记）、`:1637`（temp 前缀）、`:1953-1955` `:1971`（对应测试）
- Modify: `src-tauri/src/git.rs:395`（注释）、`:1957` `:1972` `:1974` `:2006` `:2043` `:2045` `:2066` `:2072`（temp 前缀）
- Modify: `src-tauri/src/fs.rs:881`（temp 前缀）
- Modify: `src-tauri/src/lib.rs:164` `:207` `:339`（托盘文案与注释）
- Modify: `src-tauri/src/session.rs:1316`、`src-tauri/src/lingmiao_apply.rs:310`（注释）
- Modify: `src-tauri/Cargo.toml:7` `:52`
- Test: `src-tauri/src/lingmiao_init.rs` tests

**Interfaces:**
- Consumes: 无
- Produces: `rg_bin_dir(home, is_windows)` Windows 分支返回 `~/.lingmiao/bin`；`rg_path_export_line(bin_dir) -> String` 标记改 `# added by lingmiao`；新增 `rg_rc_needs_line` 的旧标记识别（签名不变）

- [ ] **Step 1: 写失败测试**

改 `lingmiao_init.rs` 现有的 `test_rg_bin_dir` 与 `test_rg_path_export_line_and_idempotency`，并补一个幂等回归（Review Focus 5）：

```rust
#[test]
fn rg_rc_line_is_idempotent_against_legacy_marker() {
    let line = super::rg_path_export_line("/home/u/.local/bin");
    assert!(line.contains("# added by lingmiao"));
    // 老用户 rc 里是旧标记行；不能再追加一遍
    let legacy_rc = "export PATH=\"/home/u/.local/bin:$PATH\" # added by nezha\n";
    assert!(!super::rg_rc_needs_line(legacy_rc, &line));
    assert!(super::rg_rc_needs_line("", &line));
}
```

同时把 `test_rg_bin_dir` 的 `assert!(d.ends_with(".nezha/bin"))` 改成 `.lingmiao/bin`。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test lingmiao_init::`
Expected: FAIL（bin 目录仍是 `.nezha/bin`；旧标记 rc 被判定为需要写入）

- [ ] **Step 3: 实现**

- `rg_bin_dir` Windows 分支改 `.lingmiao`
- `rg_path_export_line` 标记改 `# added by lingmiao`
- `rg_rc_needs_line(existing, line)` 改为：`existing` 既不含 `line` 也不含旧标记 `# added by nezha` 时才返回 true（旧标记行的 PATH 已生效，重复追加只会污染 rc）
- 其余全是机械替换：temp 目录前缀 `nezha-*` → `lingmiao-*`（`git.rs` 8 处、`fs.rs` 1 处、`lingmiao_init.rs:1637`）、`lib.rs:164` `TRAY_FALLBACK_LABELS` 的 `"Show Nezha"` → `"Show LingMiao"`、`:207` `.tooltip("Nezha")` → `.tooltip("灵妙")`、`:339` 注释「显示 Nezha」→「显示灵妙」、`Cargo.toml:7` documentation URL 指向 `ripotala2024/lingmiao`、注释里的 Nezha / `.nezha` 一律改灵妙 / `.lingmiao`

- [ ] **Step 4: 运行测试确认通过**

Run: `cd src-tauri && cargo +stable test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src-tauri/
git commit -m "refactor(init): rename remaining nezha paths and fixtures"
```

---

### Task 5: 前端 DOM class、DnD MIME、自定义事件名（spec §4.4）

**Files:**
- Modify: `src/App.css:266-331`（`.nezha-xterm-host` / `.nezha-xterm-scrolling` / `.nezha-shell-xterm-host` 共 15 处选择器）
- Modify: `src/components/TerminalView.tsx:478` `:483`、`src/components/ShellTerminalPanel.tsx:348`、`src/components/terminalShared.ts:575` `:581` `:589`（class 名）
- Modify: `src/components/file-explorer/dragUtils.ts:4`（MIME 常量值）
- Modify: `src/components/TerminalView.tsx:483`、`src/components/new-task/PromptEditor.tsx:870`（裸 MIME 字面量 → 导入常量）
- Modify: `src/components/pathDrop.ts:3`、`src/components/KanbanView.tsx:12`（自定义事件名）
- Test: `src/test/dnd-mime-constant.test.ts`（新建）

**Interfaces:**
- Consumes: 无
- Produces:
  - `dragUtils.ts`：`export const LINGMIAO_FILE_MIME = "application/x-lingmiao-file"`（原 `NEZHA_FILE_MIME`；同文件 `:17` `:24` 的 `setData` / `getData` 跟随）
  - `pathDrop.ts`：`FILE_TREE_POINTER_DRAG_EVENT = "lingmiao:file-tree-pointer-drag"`
  - `KanbanView.tsx`：`OPEN_KANBAN_VIEW_EVENT = "lingmiao:open-kanban-view"`
  - CSS class：`lingmiao-xterm-host` / `lingmiao-shell-xterm-host` / `lingmiao-xterm-scrolling`

> 这三类都是**进程内自产自销**的标识符：CSS class 只在 App.css 与挂载点之间约定，DnD MIME 只在同一 webview 内 set/get，自定义事件只在 window 上 dispatch/listen。没有跨版本持久化，可整批改、无需兼容期。与之相对，Task 6 的 localStorage key 跨启动持久化，必须带回落。

- [ ] **Step 1: 写失败测试**

新建 `src/test/dnd-mime-constant.test.ts`。重点是 Review Focus 3：裸字面量必须收敛到常量，否则改一半就静默断掉拖拽：

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINGMIAO_FILE_MIME } from "../components/file-explorer/dragUtils";

describe("file drag MIME type has a single source", () => {
  it("is namespaced to lingmiao", () => {
    expect(LINGMIAO_FILE_MIME).toBe("application/x-lingmiao-file");
  });

  it.each([
    "src/components/TerminalView.tsx",
    "src/components/new-task/PromptEditor.tsx",
  ])("%s imports the constant instead of hardcoding the MIME", (file) => {
    const src = readFileSync(file, "utf8");
    expect(src).not.toContain("application/x-nezha-file");
    expect(src).toContain("LINGMIAO_FILE_MIME");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- dnd-mime-constant`
Expected: FAIL（常量值仍是 `x-nezha-file`，两个文件仍是裸字面量）

- [ ] **Step 3: 实现**

- `dragUtils.ts`：常量改名改值，`:17` `:24` 跟随
- `TerminalView.tsx:483` 与 `PromptEditor.tsx:870` 从 `file-explorer/dragUtils` 导入 `LINGMIAO_FILE_MIME` 替换字面量。`TerminalView.tsx` 的 drop 判定条件其余部分不动（终端红线：不改 drop 的控制流）
- `App.css` 15 处选择器前缀 `nezha-` → `lingmiao-`；`TerminalView.tsx:478`、`ShellTerminalPanel.tsx:348`、`terminalShared.ts:575` `:581` `:589` 的 className 字符串同步
- `pathDrop.ts:3`、`KanbanView.tsx:12` 事件名前缀改 `lingmiao:`
- `terminalShared.ts:379` 注释里的「nezha 用的都是系统字体」改「灵妙」

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm test -- dnd-mime-constant && pnpm lint && pnpm build`
Expected: PASS。`grep -rn "nezha-xterm\|x-nezha-file" src/` 应为空

- [ ] **Step 5: 手工验证拖拽与滚动条样式**

`pnpm tauri dev`：① 从文件树拖一个文件到终端 → 路径插入成功；② 拖到新任务输入框 → 同样成功；③ 滚动终端 → 滚动条按 `lingmiao-xterm-scrolling` 淡入淡出（样式未丢）；④ 看板视图能从其入口打开（自定义事件未断）。暗色 / 亮色各截一张。

- [ ] **Step 6: 提交**

```bash
git add src/App.css src/components/
git commit -m "refactor(terminal): rename nezha-prefixed css classes and dnd mime"
```

---

### Task 6: localStorage key 改名 + 旧值回落（spec §4.4，Review Focus 2）

**Files:**
- Modify: `src/App.tsx:130`（`RAIL_PROJECTS_ORDERED_KEY`）、`:274` `:495`（`nezha:attentionBadge` 裸字面量 → 常量）
- Modify: `src/components/FileExplorer.tsx:46`、`src/components/FileViewer.tsx:150`、`src/hooks/useGitRoots.ts:7`、`src/components/git-view/GitFileBrowser.tsx:23`
- Create: `src/utils/legacyStorage.ts`
- Test: `src/test/legacy-storage.test.ts`（新建）

**Interfaces:**
- Consumes: 无
- Produces: `src/utils/legacyStorage.ts` 导出
  `readWithLegacyKey(key: string, legacyKey: string): string | null`
  —— 新 key 有值直接返回；新 key 为空而旧 key 有值时，把旧值写入新 key、删除旧 key、返回旧值；都为空返回 `null`。供 6 处 key 的读取点调用；写入点一律只写新 key。

> 为什么要这个 seam：6 个 key 散在 5 个文件里，各自的读取时机不同（App 启动、面板首次挂载、per-repo 前缀拼接）。把「读新 → 回落旧 → 就地搬迁」收在一个纯函数里，调用方只多一个参数，迁移语义只有一处可错。深度来自它把「三态判断 + 搬迁 + 清理」压进一次调用；deletion test：内联回 6 处就是 6 份三分支逻辑，复杂度是被集中而非搬家，该保留。

- [ ] **Step 1: 写失败测试**

新建 `src/test/legacy-storage.test.ts`：

```ts
import { beforeEach, describe, expect, it } from "vitest";
import { readWithLegacyKey } from "../utils/legacyStorage";

describe("readWithLegacyKey", () => {
  beforeEach(() => localStorage.clear());

  it("prefers the new key when it already has a value", () => {
    localStorage.setItem("lingmiao:k", "new");
    localStorage.setItem("nezha:k", "old");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("new");
    expect(localStorage.getItem("nezha:k")).toBe("old"); // 新值在就别动旧键
  });

  it("migrates the legacy value once and drops the legacy key", () => {
    localStorage.setItem("nezha:k", "old");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("old");
    expect(localStorage.getItem("lingmiao:k")).toBe("old");
    expect(localStorage.getItem("nezha:k")).toBeNull();
  });

  it("returns null when neither key exists", () => {
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBeNull();
  });

  it("preserves an empty-string value rather than treating it as absent", () => {
    localStorage.setItem("nezha:k", "");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("");
    expect(localStorage.getItem("lingmiao:k")).toBe("");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- legacy-storage`
Expected: FAIL with "Cannot find module '../utils/legacyStorage'"

- [ ] **Step 3: 实现 `readWithLegacyKey`**

新建 `src/utils/legacyStorage.ts`。注意空串是合法值，判定缺失必须用 `=== null` 而非 falsy —— 否则 `nezha:attentionBadge` 存的 `"0"`/`""` 这类值会被误判。localStorage 访问包 try/catch（隐私模式下会抛），异常时返回 `null`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm test -- legacy-storage`
Expected: PASS

- [ ] **Step 5: 6 个 key 接入**

| 文件:行 | 旧 key | 新 key |
|---|---|---|
| `App.tsx:130` | `nezha:rail-projects-ordered` | `lingmiao:rail-projects-ordered` |
| `App.tsx:274` `:495` | `nezha:attentionBadge` | `lingmiao:attentionBadge` |
| `FileExplorer.tsx:46` | `nezha.fileExplorer.compactEmptyFolders` | `lingmiao.fileExplorer.compactEmptyFolders` |
| `FileViewer.tsx:150` | `nezha:md-toc-open` | `lingmiao:md-toc-open` |
| `useGitRoots.ts:7` | `nezha.gitRoot.`（前缀） | `lingmiao.gitRoot.` |
| `GitFileBrowser.tsx:23` | `nezha.git.fileViewMode` | `lingmiao.git.fileViewMode` |

每个文件把旧 key 存为模块级 `LEGACY_*` 常量，读取点改走 `readWithLegacyKey(NEW, LEGACY)`，写入点只写新 key。`App.tsx:274` `:495` 的裸字面量同时提成常量。`useGitRoots.ts` 是前缀拼接，回落时两边都拼各自前缀。

- [ ] **Step 6: 验证**

Run: `pnpm test && pnpm lint && pnpm build`
Expected: PASS

手工验证 Review Focus 2：`pnpm tauri dev` 下在 devtools 里只留旧 key（`localStorage.setItem("nezha:rail-projects-ordered","1")`，删掉新 key）→ 重启应用 → rail 顺序不被重排，且新 key 已出现、旧 key 已消失。

- [ ] **Step 7: 提交**

```bash
git add src/utils/legacyStorage.ts src/test/legacy-storage.test.ts src/App.tsx src/components/ src/hooks/
git commit -m "refactor(storage): namespace localStorage keys to lingmiao with fallback"
```

---

### Task 7: 用户可见文案与 i18n 死 key（spec §4.5，Review Focus 4）

**Files:**
- Modify: `src/i18n.tsx` en 段 `:34` `:37` `:44` `:111` `:113` `:712`，删 `:161`；zh 段 `:792` `:794` `:801` `:868` `:870` `:1446`，删 `:914`
- Modify: `src/components/app-settings/AboutPanel.tsx:8`（GitHub URL）、`:41`（`alt="NeZha logo"`）
- Modify: `src/components/app-settings/thanks-data.ts:2` `:6`（注释里的产品名）
- Modify: `src/components/app-settings/AgentConfigPanel.tsx:280`（注释）
- Modify: `src/App.tsx:790`（注释里的 `.nezha/worktrees` → `.lingmiao/worktrees`，与 `git.rs:1563` 实际路径对齐）
- Test: `src/test/i18n-keys.test.ts`（新建）

**Interfaces:**
- Consumes: `translations` from `src/i18n.tsx`（需 export 才能测；若不想放开可读文件解析，优先 export）
- Produces: `appSettings.nezhaDescription` 两处**删除**（死 key，`AboutPanel` 用的是 `appSettings.lingmiaoDescription`）

**保留项（实现时别顺手改）：**
- `appSettings.starHint`（`:168` / `:920`）里的 "nezha 项目" / "the nezha project" —— 指代上游仓库 `hanshuaikang/nezha`，是事实陈述
- `thanks-data.ts:4` `:5` 的 `hanshuaikang/nezha` 与 `gh api` 命令 —— 数据来源说明
- `thanks-data.ts:7` 的 `https://nezha.hanshutx.com/` —— 真实外部站点

- [ ] **Step 1: 写失败测试**

新建 `src/test/i18n-keys.test.ts`。两个断言：en/zh key 集合必须相等（Review Focus 4），以及死 key 已清除：

```ts
import { describe, expect, it } from "vitest";
import { translations } from "../i18n";

describe("translation dictionaries", () => {
  it("has identical key sets across languages", () => {
    const en = Object.keys(translations.en).sort();
    const zh = Object.keys(translations.zh).sort();
    expect(zh).toEqual(en);
  });

  it("no longer carries the dead nezhaDescription key", () => {
    expect(translations.en["appSettings.nezhaDescription"]).toBeUndefined();
    expect(translations.zh["appSettings.nezhaDescription"]).toBeUndefined();
    expect(translations.en["appSettings.lingmiaoDescription"]).toBeTruthy();
  });

  it("keeps product-name copy free of the old name", () => {
    for (const dict of [translations.en, translations.zh]) {
      for (const [key, value] of Object.entries(dict)) {
        // starHint 指代上游仓库 hanshuaikang/nezha，是事实陈述，豁免
        if (key === "appSettings.starHint") continue;
        expect(value.toLowerCase(), key).not.toContain("nezha");
      }
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- i18n-keys`
Expected: FAIL（`translations` 未导出 → 模块解析报错；导出后第 2、3 个用例失败）

- [ ] **Step 3: 导出 `translations` 并改文案**

`i18n.tsx` 给 `const translations` 加 `export`（仅供测试读取，运行时无行为变化）。然后逐条改：

| key | en 新文案 | zh 新文案 |
|---|---|---|
| `appSettings.thanks.contributorsDesc` | `Thanks to everyone who has contributed code to LingMiao.` | `感谢每一位为灵妙贡献过代码的开发者。` |
| `appSettings.thanks.supportersDesc` | `...sharing and supporting LingMiao.` | `感谢以下博主对灵妙的转发和支持。` |
| hook 说明（en `:44` / zh `:801`） | 三处 Nezha → LingMiao | 三处 Nezha → 灵妙 |
| `appSettings.sideloadedConptyToggle` | `Use the newer ConPTY bundled with LingMiao` | `使用灵妙内置的新版 ConPTY` |
| ConPTY 说明（en `:113` / zh `:870`） | 两处 Nezha → LingMiao | 两处 Nezha → 灵妙 |
| `tray.showApp` | `Show LingMiao` | `显示灵妙` |
| `appSettings.nezhaDescription` | **删除** | **删除** |

`tray.showApp` 要与 Task 4 改过的 `lib.rs:164` `TRAY_FALLBACK_LABELS.0`（`"Show LingMiao"`）保持一致 —— 前端通过 `update_tray_menu` 覆盖，但加载前的短暂窗口会露出 Rust 兜底值。

其余：`AboutPanel.tsx:8` 的 `GITHUB_REPO_URL` 改 `https://github.com/ripotala2024/lingmiao`、`:41` 的 `alt` 改 `"LingMiao logo"`；`thanks-data.ts` / `AgentConfigPanel.tsx` / `App.tsx:790` 注释里的产品名与路径更新。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm test -- i18n-keys && pnpm test && pnpm lint && pnpm build`
Expected: PASS

- [ ] **Step 5: 截图留证（AGENTS.md 硬性要求）**

受影响位置：设置 → 致谢面板（贡献者 + 支持者两段描述）、设置 → Hooks 面板说明、设置 → 通用（ConPTY 开关，Windows 才可见，无 Windows 环境则显式声明跳过）、设置 → 关于（GitHub 链接指向新仓库）。暗色 + 亮色各一张。

- [ ] **Step 6: 提交**

```bash
git add src/i18n.tsx src/components/ src/App.tsx src/test/i18n-keys.test.ts
git commit -m "style(settings): replace user-facing Nezha copy with LingMiao"
```

---

### Task 8: 前端测试 fixture 与文档（spec §4.6）

**Files:**
- Modify: `src/test/git-context.test.ts:17` `:21` `:30` `:43` `:47`（worktree 路径 fixture）
- Modify: `src/test/project-avatar.test.ts`（10 处项目名 fixture）、`src/test/project-appearance-editor.test.tsx`（5 处）、`src/test/utils.test.ts:20`、`src/test/git-diff-parse.test.ts:6` `:8` `:11`、`src/test/happy-sessions-panel.test.tsx:12` `:46`、`src/test/markdown-preview-links.test.tsx:21` `:27`
- Modify: `README.md`（14 处）、`README_EN.md`（17 处）、`AGENTS.md`（13 处）
- Modify: `knowledge/README.md:1`、`knowledge/references/agent-hooks-support.md`（含 `~/.nezha/hooks/nezha-hook.mjs` 等路径与文件名，需与 Task 1/3 的实际改动一致）
- Modify: `src-tauri/resources/conpty/README.md`（3 处）
- Modify: `build.sh:4` `:68`、`dev.sh:4` `:140`（脚本头注释与 usage 文案里的产品名）
- Modify: `package.json:7` `:10` `:13`
- Modify: `.gitignore:25`（`.nezha` → 保留并新增 `.lingmiao`，见 Step 3）
- 仅校对不改：`.claude/skills/run-release/SKILL.md:83`（`upstream` 确为 `hanshuaikang/nezha`，该行是正确事实）

**Interfaces:**
- Consumes: Task 1 的 `~/.lingmiao/hooks` 路径、Task 3 的 `lingmiao-hook.mjs` 文件名与冻结的 `NEZHA_*` 契约
- Produces: 无代码接口

**`package.json` 三个 URL 的决定（spec §5）：** `git remote -v` 确认 `origin` 是 `git@github.com:ripotala2024/lingmiao.git`，是本仓库的真实归属（记忆 `nezha-origin-only-no-issue-first`：upstream 投稿规范不适用于此 fork）。三个 URL 全部改指 `https://github.com/ripotala2024/lingmiao`（`homepage` / `repository.url` 加 `git+` 前缀 / `bugs.url` 加 `/issues`）。

- [ ] **Step 1: 改测试 fixture**

`git-context.test.ts` 的 5 处 `/workspace/.nezha/worktrees/...` 改 `.lingmiao`（与 `git.rs:1563` 的 `ensure_path_under_worktrees_root` 实际路径一致，当前 fixture 已过期）。其余文件里的 `nezha` 都是项目名 / 路径样本（如 `initialsCandidates("nezha")`、`shortenPath(".../workspace/nezha")`），改成 `lingmiao` 即可 —— 但 `project-avatar.test.ts` 的缩写断言会跟着变：`initialsCandidates("nezha")` → `["NE","NEZ"]` 对应 `initialsCandidates("lingmiao")` → `["LI","LIN"]`，同屏去重用例里与 `alpha-beta` 的冲突关系也需重核（原 `NE` 与 `AL` 不冲突，`LI` 与 `AL` 同样不冲突，断言值照改即可）。

- [ ] **Step 2: 运行测试确认通过**

Run: `pnpm test`
Expected: PASS。若 `project-avatar.test.ts` 失败，按实际 `initialsCandidates` 输出校正期望值，不要反过来改实现。

- [ ] **Step 3: 改 README / AGENTS / knowledge / package.json**

- `README.md` / `README_EN.md` / `AGENTS.md`：产品名 Nezha → 灵妙 / LingMiao。`AGENTS.md` 开头「Nezha 是一款面向 AI 编程智能体的桌面任务管理器」整句改写
- `AGENTS.md` 里凡提到 `.nezha/config.toml`、`.nezha/attachments/`、`~/.nezha/projects.json`、`nezha-hook.mjs`、`~/.nezha/events/` 的，改成实际路径（`.lingmiao/` / `~/.lingmiao/` / `lingmiao-hook.mjs`）。记忆 `lingmiao-rename-from-nezha` 已记录数据目录是 `~/.lingmiao`，AGENTS.md 仍写 `~/.nezha` 属文档漂移
- `knowledge/README.md:1` 标题改「灵妙知识库」；`knowledge/references/agent-hooks-support.md` 的 mermaid 图与路径说明按 Task 1/3 结果更新（`~/.lingmiao/hooks/lingmiao-hook.mjs`），但 `NEZHA_TASK_ID` 等环境变量名**保持原文**并补一句「变量名保留旧前缀，原因见 hooks.rs 注释」
- `src-tauri/resources/conpty/README.md` 产品名替换
- `build.sh:4` `:68`、`dev.sh:4` `:140` 的「Nezha 本地打包脚本」/「Nezha 开发管理脚本」改「灵妙」。只改注释与 usage 文案，不动任何命令行为
- `package.json` 三个 URL 按上表改
- `.gitignore:25` 的 `.nezha` **保留**（老用户项目里可能还有该目录，忽略它仍有意义），在其下方**新增一行** `.lingmiao/`，并在两行上方加注释说明前者是 legacy。注意 `docs/plans/auto-write-global-rules-and-gitignore.md:160` 记录过「`.lingmiao/` 精确忽略保留 config.toml」的决策 —— 先读该段确认项目级 `.gitignore` 的既有约定，再决定是写 `.lingmiao/` 还是带例外的精确规则，不要与已有决策冲突
- **不动**：`CHANGELOG.md`、`docs/plans/**`、`docs/releases/**`、`docs/superpowers/**`、`.claude/skills/run-release/SKILL.md`

- [ ] **Step 4: 新增 CHANGELOG 条目**

在 `CHANGELOG.md` 顶部未发布区加条目，写两个真 bug 的影响（hooks 目录分居 / 终端设置事件失配）与保留项清单。历史条目一字不动。

- [ ] **Step 5: 验证**

Run: `pnpm test && pnpm lint && pnpm build`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/test/ README.md README_EN.md AGENTS.md CHANGELOG.md package.json knowledge/ src-tauri/resources/conpty/README.md
git commit -m "docs: rename Nezha to LingMiao across readme and knowledge base"
```

---

### Task 9: 残留审计与收口（spec §6）

**Files:**
- Create: `src-tauri/src/hooks.rs` 顶部的「保留项清单」注释块（或 `docs/` 下一份简短说明，实现者择一）
- Test: `src/test/legacy-name-residue.test.ts`（新建；文件名本身不能含旧产品名，否则被自己的第二个用例命中）

**Interfaces:**
- Consumes: 前 8 个 task 的全部改动
- Produces: 一个会随新增残留而失败的审计测试

- [ ] **Step 1: 写审计测试**

新建 `src/test/legacy-name-residue.test.ts`。用 `git ls-files` 列受管文件（自动排除 `node_modules` / `target` / `.worktrees`），逐文件检查旧产品名命中是否落在白名单内。注意测试自身含该字符串，必须进白名单（下方 `SELF` 一项）：

```ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 每一项都对应 spec 里一条明确的保留决定
const ALLOWED = [
  "src-tauri/tauri.conf.json",            // §3.1 identifier 必须保留
  "src-tauri/src/config.rs",              // §4.3 项目级 legacy 迁移路径
  "src-tauri/src/hooks.rs",               // §4.2 marker 字段 + Codex 块标记
  "src-tauri/src/lingmiao-hook.mjs",      // §4.2 NEZHA_* 环境变量
  "src-tauri/src/pty.rs",                 // §4.2 NEZHA_* 环境变量注入
  "src-tauri/src/notification.rs",        // 外部服务端点 nezha.hanshutx.com
  "src-tauri/src/happy.rs",               // X-Happy-Client 服务端标识
  "src-tauri/src/lingmiao_init.rs",       // rc 旧标记兼容判定
  "src-tauri/src/storage.rs",             // ~/.nezha → ~/.lingmiao 全局迁移 + 其测试
  ".gitignore",                           // legacy .nezha 忽略项
  "src/i18n.tsx",                         // starHint 指代上游仓库
  "src/components/app-settings/thanks-data.ts", // 数据来源与官网 URL
  "src/App.tsx",                          // 旧 localStorage key 常量
  "src/components/FileExplorer.tsx",
  "src/components/FileViewer.tsx",
  "src/components/git-view/GitFileBrowser.tsx",
  "src/hooks/useGitRoots.ts",
  "CHANGELOG.md",                          // §4.6 历史条目
  ".claude/skills/run-release/SKILL.md",   // upstream 遥控名是事实
  // 以下 5 个是本次新建的审计 / 回归测试，断言里必须写出旧名才能钉住回归
  "src/test/legacy-name-residue.test.ts",  // 本文件：白名单自身就含该字符串
  "src/test/legacy-storage.test.ts",       // Task 6：旧 localStorage key 回落
  "src/test/terminal-settings-event.test.ts", // Task 2：失配字面量不得复现
  "src/test/dnd-mime-constant.test.ts",    // Task 5：旧 MIME 不得复现
  "src/test/i18n-keys.test.ts",            // Task 7：死 key 与文案断言
];
const ALLOWED_PREFIXES = ["docs/"];        // §4.6 全部为归档

describe("legacy product name residue audit", () => {
  it("only survives where a documented decision keeps it", () => {
    const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const unexpected = files.filter((f) => {
      if (ALLOWED.includes(f) || ALLOWED_PREFIXES.some((p) => f.startsWith(p))) return false;
      try {
        return /nezha/i.test(readFileSync(f, "utf8"));
      } catch {
        return false; // 二进制 / 不可读文件跳过
      }
    });
    expect(unexpected).toEqual([]);
  });

  it("no file name still carries the old product name", () => {
    const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
    expect(files.filter((f) => /nezha/i.test(f) && !f.startsWith("docs/"))).toEqual([]);
  });
});
```

- [ ] **Step 2: 运行测试，按结果收口**

Run: `pnpm test -- legacy-name-residue`
Expected: 初次运行可能列出前 8 个 task 漏掉的文件。对每个意外命中二选一：① 确属应改 → 回到对应 task 的文件范围改掉；② 确有保留理由 → 加进 `ALLOWED` 并在该文件就地写注释说明。**禁止无注释地往白名单塞条目。**

- [ ] **Step 3: 在 `hooks.rs` 顶部补保留项清单**

模块注释里列出本次保留的四类 nezha 残留（环境变量、marker 字段、Codex 块标记、identifier）与各自原因，一行一条，指向 spec 路径。这是未来再次清理时第一个会被读到的地方。

- [ ] **Step 4: 全量验证**

Run: `pnpm lint && pnpm test && pnpm build && cd src-tauri && cargo +stable test && cargo +stable clippy --all-targets`
Expected: 全部 PASS。任一失败必须修掉再继续，不能留给下一个 task。

- [ ] **Step 5: 端到端回归（spec §6 重点项）**

| 验证项 | 方式 | 期望 |
|---|---|---|
| §4.1 全新环境 | 临时 `$HOME` 空目录启动 | hooks 落 `~/.lingmiao/hooks/lingmiao-hook.mjs`，不创建 `~/.nezha` |
| §4.1 老用户 | 删 `~/.lingmiao/hooks`，留 `~/.nezha/hooks` | 新目录重建、hook 事件正常、旧目录未被删 |
| §4.3 未被破坏 | 临时项目目录里只放 `.nezha/config.toml` | 打开项目后配置被读到并迁到 `.lingmiao/config.toml` |
| hook 链路 | 起一个 claude 任务跑完 | `task-status` / `task-session` 事件到达，状态流转正常 |
| Codex hook | 看 `~/.codex/config.toml` 的 marker 块 | 块内 `command` 路径指向 `~/.lingmiao/hooks/lingmiao-hook.mjs` |
| 旧偏好不丢 | Task 6 的 localStorage 回落 | 已在 Task 6 Step 6 验证，此处复核新 key 已就位 |

逐项记录结果；无法验证的（如 Windows ConPTY 开关、托盘文案）显式声明跳过及原因。

- [ ] **Step 6: 提交**

```bash
git add src/test/legacy-name-residue.test.ts src-tauri/src/hooks.rs
git commit -m "test: pin the remaining nezha references to documented decisions"
```
