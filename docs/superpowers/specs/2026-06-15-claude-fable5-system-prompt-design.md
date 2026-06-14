# Claude Fable5 系统提示词注入 + happy 启动路径移除 — 设计文档

- **日期**：2026-06-15
- **范围（Tier）**：Tier 2（单功能 + 关联清理）
- **状态**：设计已批准，待写实现计划

---

## 1. 背景与目标

让 Nezha 在以**直接方式**启动 Claude Code 任务时，可选地注入一份"底层系统提示词"（`CLAUDE-FABLE-5.md`）。
启动命令形如：

```
claude [--dangerously-skip-permissions | --permission-mode <mode>] \
       --append-system-prompt-file <path>   # 或 --system-prompt-file <path>
```

同时，**顺手移除 Claude/Codex 启动路径中的 happy 包装逻辑**（happy 与 agent 的关系将由用户后续重新设计，本次先解耦，避免新功能纠缠在旧逻辑里）。

### 关键事实（已验证）

- `claude --version` = 2.1.177。`claude --help` 同时提供 `--system-prompt[-file]`（**替换**默认系统提示）与 `--append-system-prompt[-file]`（**追加**到默认系统提示之后）。
- `CLAUDE-FABLE-5.md` 是 **claude.ai 聊天版人设/风格提示**（产品介绍、对话风格、安全条款），**不含 Claude Code 的工具调用/文件编辑规范**。
  - 因此 `--system-prompt-file`（替换）会移除 Claude Code 自带的编码系统提示，可能削弱 agent 的工具/编码能力；`--append-system-prompt-file`（追加）则保留编码能力并叠加 Fable5 人设。
- 注入点：`src-tauri/src/pty.rs` 的 `build_claude_cmd`（约 :431）及其调用处 `run_task`（:619 else 分支）、`resume_task`（:864 else 分支）。

---

## 2. 决策摘要

| 决策项 | 结论 |
|--------|------|
| 注入语义 | **append / replace 两种模式可切换**，默认 `append` |
| 开关层级 | **全局**（`app_settings`，即 `~/.nezha/settings.json`），非项目级 |
| 存储与版本 | **方案 A：代码内置一份 + 自动释放到 `~/.lingmiao/`**，带版本号 + sha 校验，保护用户手改 |
| 适用启动路径 | **仅 Claude 直接启动**（run_task + resume_task 的 Claude else 分支） |
| happy 处理 | **移除启动路径中的 happy 逻辑**（仅启动路径；保留 NPM 预装与 `check_happy_available`） |
| Codex | 不注入（codex system prompt 机制不同，Fable5 人设不适配） |
| resume 任务 | **也注入**；实现时验证 `--*-system-prompt-file` 与 `--session-id`/恢复共存，冲突则 resume 跳过并回报 |

---

## 3. 架构设计

### 3.1 存储与版本管理（新模块 `src-tauri/src/lingmiao.rs`）

源文件内置：`src-tauri/assets/CLAUDE-FABLE-5.md`（即从上游下载的完整文件）。

```rust
const FABLE5_BUILTIN: &str = include_str!("../assets/CLAUDE-FABLE-5.md");
const FABLE5_VERSION: u32 = 1;   // 调整内置提示词时 bump

// 落盘：   ~/.lingmiao/CLAUDE-FABLE-5.md
// sidecar：~/.lingmiao/.CLAUDE-FABLE-5.meta.json  { "version": u32, "sha256": String }
pub fn ensure_fable5_prompt() -> Result<PathBuf, String>;
```

**释放/升级逻辑（方案 A）：**

1. 目标文件不存在 → 写入内置内容 + 写 sidecar（version=内置版本, sha256=内置内容哈希）。
2. 目标文件存在，且 sidecar 记录的 `sha256` == 当前文件实际 sha256（用户未改过），且 `sidecar.version < FABLE5_VERSION` → 自动覆盖升级，更新 sidecar。
3. 目标文件存在，但当前文件 sha256 != sidecar 记录（用户手改过）→ 保持不动，尊重用户修改。
4. sidecar 缺失/损坏 → 视为"用户文件"，不覆盖（保守），仅当文件本身缺失时才释放。
5. 返回最终文件绝对路径。

**实现约束：**
- 文件写入复用 `storage.rs::atomic_write`。
- 该函数体量小、惰性调用（仅开关打开且走到注入分支时调用一次），可同步执行；若后续放入启动主流程需评估 `spawn_blocking`。
- `~/.lingmiao/` 目录不存在时自动创建。

### 3.2 设置字段（前后端同步）

**Rust（`app_settings.rs::AppSettings`）** 新增，参照现有 `claude_long_context_1m` 范式：

```rust
#[serde(default)]
pub claude_fable5_enabled: bool,            // 默认 false
#[serde(default = "default_fable5_mode")]
pub claude_fable5_mode: String,             // "append" | "replace"，默认 "append"
```

同步更新 `Default` 实现与新增 `default_fable5_mode()`（返回 `"append"`）。

**TypeScript（`types.ts::AppSettings`）** 新增：

```ts
claudeFable5Enabled?: boolean;
claudeFable5Mode?: "append" | "replace";
```

> 命名一致性：实现前核对 `claude_long_context_1m` 在 TS 侧的序列化键名（snake vs camel），新字段沿用同一约定，避免 serde 序列化时静默丢字段。

**UI（`AppSettingsDialog`）**：新增一个开关（启用 Fable5 系统提示词）+ 一个 append/replace 的 Radix Select（仅开关打开时显示）。不使用原生 `<select>`。

### 3.3 注入逻辑（`pty.rs`，run_task + resume_task 的 Claude else 分支）

```rust
if settings.claude_fable5_enabled {
    if let Ok(path) = crate::lingmiao::ensure_fable5_prompt() {
        let flag = if settings.claude_fable5_mode == "replace" {
            "--system-prompt-file"
        } else {
            "--append-system-prompt-file"
        };
        c.arg(flag);
        c.arg(path.to_string_lossy().as_ref());
    }
    // ensure 失败：记 warn，跳过注入，不阻断任务启动（降级）
}
```

- `settings` 复用 run_task/resume_task 内已有的 `AppSettings` 加载点（`claude_long_context_1m` 已在用，沿用同一份，不重复 load）。
- resume_task 同样注入；实现时验证 `--*-system-prompt-file` 与 `--session-id` 共存性，若 CLI 报冲突则 resume 分支跳过注入并在文档中记录。

### 3.4 移除 happy 启动路径

**Rust（`pty.rs`）：**
- 删除 `resolve_happy_launch`（:484）。
- `run_task`（:619）/`resume_task`（:864）的 Claude/Codex 分支：`agent_bin` 直接取 `launch.program`，删除 `happy_prefix`、`use_happy_flag` 及相关条件/注释。
- 移除 `run_task`/`resume_task` 的 `use_happy: Option<bool>` 参数。
- 预生成 session id 原 `&& !use_happy_flag` 条件简化（仅保留 CLI 版本判断）。
- `build_claude_cmd`/`build_codex_cmd` 的 `prefix_args` 参数：移除 happy 后若已无其它调用来源，连同删除（实现时核实）。

**前端：**
- `NewTaskView.tsx`：删除 `useHappy` state、`happyAvailable`、`HAPPY_SYNC_ENABLED`、隐藏 UI 块（:700）、draft 字段与 `check_happy_available` 调用。
- `App.tsx` / `ProjectPage.tsx`：删除 `useHappy` 透传链与 `invoke("run_task"/"resume_task")` 的 `useHappy` 入参。
- `types.ts`：删除 `Task.useHappy`。

**存储 schema（`storage.rs`）：**
- 删除 `Task.use_happy` 字段。`Task` 结构体**无** `deny_unknown_fields`，旧 `tasks.json` 中的 `useHappy` 键在反序列化时被 serde 静默忽略，不损坏既有用户数据（符合 AGENTS.md 存储 schema 约束）。

**保留（本次不动）：**
- `lingmiao_init.rs::NPM_PACKAGES` 中的 `"happy"` 预装项。
- `app_settings.rs::check_happy_available` 命令及 `lib.rs` 注册。
- `src/test/skill-selector-filter.test.tsx` 中的 happy（那是 aib skill 引用，与本项目 happy 启动无关）。

---

## 4. 数据流

```
AppSettingsDialog (开关 + 模式)
   └─ invoke save_app_settings → ~/.nezha/settings.json
                                      │
run_task / resume_task (Rust)         │ 读取
   ├─ 加载 AppSettings ───────────────┘
   ├─ Claude else 分支
   │    └─ if fable5_enabled:
   │         ensure_fable5_prompt() → ~/.lingmiao/CLAUDE-FABLE-5.md (含版本/sha 校验释放)
   │         c.arg(append|replace flag); c.arg(path)
   └─ 启动 PTY
```

---

## 5. 错误处理与降级

| 场景 | 行为 |
|------|------|
| `ensure_fable5_prompt` 释放失败（磁盘/权限） | 记 warn，跳过注入，任务正常启动（不阻断） |
| `~/.lingmiao/` 不可写 | 同上降级 |
| sidecar 损坏 | 视为用户文件，不覆盖；文件缺失才释放 |
| replace 模式削弱编码能力 | 由用户知情选择（UI 旁注说明 append 为推荐） |
| resume 与 `--session-id` 冲突 | 实现时验证；冲突则 resume 跳过注入 |

---

## 6. 测试计划

**Rust 单测（`lingmiao.rs`，临时目录注入 HOME/lingmiao 根）：**
1. 文件不存在 → 释放成功，内容 == 内置，sidecar version/sha 正确。
2. 文件存在 + sha 与 sidecar 一致 + sidecar.version < 内置 → 升级覆盖，sidecar 更新。
3. 文件存在 + sha 与 sidecar 不一致（模拟用户改过）→ 不覆盖。
4. 文件存在 + 同版本 → 不动。
5. sidecar 缺失 + 文件存在 → 不覆盖。

**前端：**
- 移除 useHappy 后 `pnpm test` 无回归；`skill-selector-filter.test.tsx` 不受影响。

**编译与构建验证：**
- `cargo +stable build`（nezha 必须 +stable，默认 nightly 会因 pathfinder_simd 报错）。
- `pnpm build`（tsc + vite）+ `pnpm lint`。

**手动验证：**
- 开关 append 模式启动 claude 任务 → 命令含 `--append-system-prompt-file <~/.lingmiao 路径>`。
- 切 replace → 命令变 `--system-prompt-file`。
- 手改 `~/.lingmiao/CLAUDE-FABLE-5.md` 后重启 → 文件不被覆盖。
- 恢复（resume）任务 → 注入生效或按兼容性结论跳过。

---

## 7. 待实现阶段确认的开放点

1. `--system-prompt-file` 与 `--session-id`/恢复会话的共存性（决定 resume 是否注入）。
2. `claude_long_context_1m` 在 TS 侧的实际键名（确定新字段命名约定）。
3. `build_claude_cmd`/`build_codex_cmd` 的 `prefix_args` 移除 happy 后是否还有其它来源。
4. 内置源文件落盘：`ctx_fetch_and_index` 已完整索引上游 117KB；实现阶段从该缓存导出到 `src-tauri/assets/CLAUDE-FABLE-5.md`，若失败请用户提供完整文件。

---

## 8. 不做（YAGNI / 范围外）

- 不支持项目级 / 任务级 Fable5 开关（仅全局）。
- 不为 Codex 注入。
- 不在 happy 启动路径注入 Fable5（happy 启动逻辑本次直接移除）。
- 不移除 happy 的 NPM 预装与 `check_happy_available`（留待 happy 关系重新设计）。
- 不提供 UI 内编辑提示词内容的功能（用户直接编辑 `~/.lingmiao/CLAUDE-FABLE-5.md`）。
