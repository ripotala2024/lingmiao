# 修复：项目配置解析失败时静默返回全默认值

> 用途：新开一个会话，把本文内容作为首条提示词贴进去即可。
> 发现于 2026-10-24 的 nezha 命名清理（PR #14）收尾，当时判定超出范围未修。

## 问题

`src-tauri/src/config.rs` 有两处用 `toml::from_str(&raw).unwrap_or_default()` 解析项目级配置：

- `:131`（`init_project_config`，打开项目时触发）
- `:145`（`read_project_config`，设置面板 / 新任务视图 / 脚本面板读取时触发）

`unwrap_or_default()` 把解析失败和「文件内容合法但字段缺省」混为一谈：TOML 语法错误、或缺少任何一个**没有** `#[serde(default)]` 的必填字段，都会让整份配置被丢弃、静默替换成 `ProjectConfig::default()`。

当前的必填字段只有两个（其余都有 `#[serde(default)]` 或 `default = "..."`）：

| 字段 | 位置 |
|---|---|
| `agent.default` | `config.rs:34` |
| `git.commit_prompt` | `config.rs:48` |

所以一份这样的 `.lingmiao/config.toml`：

```toml
[agent]
prompt_prefix = "请用中文回答"
```

会被整段忽略 —— 用户看到的 `prompt_prefix` 是空的，`agent.default` 是 `claude`，而磁盘上他写的东西还在。没有任何提示。

**真实影响**：用户手改 config.toml 漏了字段或打错一个引号，他的 `prompt_prefix`（会拼到每个任务提示词前面）就无声失效；下次他在设置面板点保存，`write_project_config` 会把内存里那份默认值写回磁盘，**原内容被覆盖丢失**。

这个坑有实际杀伤力的证据：上次清理时我写端到端测试，fixture 只写了 `prompt_prefix`，结果读出来是空值，一度误判成「项目级 legacy 迁移丢数据」，查了一轮才定位到是 `unwrap_or_default()` 吞了解析错误。

## 要做什么

让解析失败变成可见的错误，同时不要让「配置坏了」升级成「项目打不开」。

两件事需要分开对待：

1. **文件不存在** → 保持现状，返回 `ProjectConfig::default()`。这是正常路径（新项目还没初始化）。
2. **文件存在但解析失败** → 不能再静默吞掉。

第 2 点怎么做，由你判断后给出方案再动手。至少考虑这两条路，并说明取舍：

- **返回 `Err`**：最直接。`read_project_config` / `init_project_config` 都已是 `Result`，前端三个调用方里 `SettingsDialog`（已有 `error` state）、`RunScriptsPanel`（已有 `setError`）、`App.tsx`（已有 `toast.initProjectConfigFailed`）都有现成的错误通路。代价是配置语法错误会让设置面板打不开 —— 而用户恰恰需要在那里修它。
- **返回默认值 + 另行告知**：比如多返回一个「本次解析失败」的标记，让前端提示「配置文件有语法错误，当前使用默认值」。功能不中断，但要动返回类型与前端。

### 已确认的数据覆盖链条（比「读不到」更严重，优先堵）

这一条我已经顺着代码核实过，不是推测：

1. `read_project_config` 解析失败 → 返回 `ProjectConfig::default()`
2. `SettingsDialog.tsx:103-115` 用这份默认值填充 `promptPrefix` / `commitPrompt` / `agentDefault` 等 state
3. 用户在设置面板点保存 → `SettingsDialog.tsx:213-227` 把这些 state 原样组装成完整 config
4. `write_project_config`（`config.rs:151`）写回磁盘 → **用户原文件被默认值覆盖，原内容永久丢失**

触发场景很日常：用户手改 config.toml 打错一个引号 → 打开设置面板看到的全是默认值（他以为自己的配置没保存上）→ 重新填一遍点保存 → 磁盘上原来那份连带没显示出来的字段一起被冲掉。

所以无论第 2 点选哪条路，都要保证「读失败」之后的保存动作不会静默覆盖。

## 约束

- `read_project_config` / `init_project_config` 是 `#[tauri::command]`，签名变更要同步 `lib.rs::invoke_handler!` 与全部前端调用方（共 6 处，见下）。
- **不要给 `agent.default` 或 `git.commit_prompt` 加 `#[serde(default)]` 来绕过问题。** 那只是把「解析失败」变成「悄悄用默认值」，问题没解决，只是更难发现了。
- 不要动 `migrate_legacy_project_dir`（`config.rs:95`）及其两个测试（`:235` `:252`）—— 那是老用户 `.nezha` → `.lingmiao` 的迁移路径，上次清理刚确认过它完好。
- `src-tauri` 的 cargo 命令必须加 `+stable`：默认 nightly 会因 `pathfinder_simd` 编译失败。

## 涉及的文件

**后端**
- `src-tauri/src/config.rs` — `:131` `:145` 两处 `unwrap_or_default()`；结构体定义在 `:33-73`
- `src-tauri/src/lib.rs:428-430` — 三个命令的注册（签名若变需同步）

**前端调用方**（改签名时全部要过一遍）
- `src/App.tsx:704` `:737` `:1675` — `init_project_config`，三处都是 `.catch()` + toast
- `src/components/SettingsDialog.tsx:103`（读）`:213`（写）— 已有 `error` state
- `src/components/RunScriptsPanel.tsx:37` — 已有 `setError`
- `src/components/NewTaskView.tsx:356` — **注意这里是 `.catch(() => {})` 静默吞错**（`:374`）。改成返回 `Err` 后它会继续静默，不会崩，但用户也不会知道配置没生效。是否给它加提示，你定。

**文案**
- `src/i18n.tsx` — 已有 `toast.initProjectConfigFailed`（`:755` en / `:1488` zh）。新增文案须 en/zh 两边同步，否则 `src/test/i18n-keys.test.ts` 的对称性断言会失败。

## 验证要求

必须有回归测试，且要先看它失败再实现（项目用 TDD）。至少覆盖：

- 合法完整配置 → 正常解析，字段值正确
- **语法错误的 TOML**（如少个引号）→ 按你选定的方案表现，不是静默默认值
- **缺必填字段**（只写 `prompt_prefix`）→ 同上
- 文件不存在 → 仍返回默认值，不报错
- **读失败后的保存不会覆盖用户原文件**（上面那条已确认的覆盖链条，这是本次最该钉住的回归）

`config.rs` 已有 `#[cfg(test)] mod tests`（`:233` 起），用 `std::env::temp_dir()` 建临时项目目录，temp 前缀用 `lingmiao-` 开头。

验证命令：

```bash
cd src-tauri && cargo +stable test config::
cargo +stable test                    # 全量，基线 265 passed / 1 ignored
cargo +stable clippy --all-targets    # 基线 27 warnings，不应新增
```

前端若有改动：

```bash
pnpm test    # 基线 969 passed / 146 files
pnpm lint
pnpm build
```

## 提交规范

- Conventional Commits：`fix(config): <祈使句小写开头>`
- commit body 写**为什么**（用户会遇到什么），不写做了什么
- 纯后端改动可跳过截图，但 PR 描述里写一句「无 UI 改动」；若动了前端提示则需补暗/亮主题截图（见 `AGENTS.md`）
- `origin` 是 `github.com/ripotala2024/lingmiao`，用 `gh pr create` 时**必须显式带 `--repo ripotala2024/lingmiao`**，否则 `gh` 会解析到 upstream（`hanshuaikang/nezha`）并报 403
- 这个仓库的 CI 第一步是 `cargo audit`，它失败会让后面的 ESLint / tests / web build 全部 skip。合并前确认 CI 是真绿而不是「红在第一步」
