# 实施计划：移植「启动自动写入全局规则 + gitignore 维护」

> 来源：lingmiao-ai-dev-helper（VS Code 扩展）的两条启动自动写入链，移植到 nezha（Tauri + Rust）。
> 用户已确认边界：移植链A+链B；CLAUDE.md 全量覆盖；项目级 gitignore 在「打开/切换项目时」触发。

---

## 一、背景与现状

参考项目在扩展激活时后台静默并行执行两条链：

- **链A 全局规则同步**：从 aib 插件 `skills/aib-base-rules/SKILL.md` 读正文（剥 frontmatter），全量覆盖写 `~/.claude/CLAUDE.md`、`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md`，删废弃目录 `~/.claude/rules/`。（Cursor 部分 nezha 不需要）
- **链B gitignore 维护**：`~/.claude/.gitignore` 追加 `.git-credentials`；项目根 `.gitignore` 增量追加约 11 组规则并 `git rm --cached` 移出误追踪文件。

nezha 现状：启动时（`lib.rs` `.setup()`）已有 `std::thread::spawn` 后台任务模式（如 `hooks::ensure_installed()`）。`skills.rs` 已有 aib 插件定位逻辑（`detect_aib_skills_path` + `parse_aib_install_path` + 兜底扫缓存）。`storage.rs` 有 `atomic_write`。**当前完全没有写 CLAUDE.md / gitignore 的逻辑**。

---

## 二、方案选型

**方案A（采纳）：新建 `global_rules.rs` 模块 + 复用现有 aib 定位逻辑**

- 新建 `src-tauri/src/global_rules.rs`，内含链A、链B 两套纯 Rust 函数。
- 复用 `skills.rs` 的 aib 定位：将其内部解析逻辑提取为可复用的非-command 函数 `resolve_aib_skills_dir() -> Result<PathBuf, String>`，链A 调用它拼 `aib-base-rules/SKILL.md`。
- 写入统一走 `storage::atomic_write`（已存在，原子安全）。
- 链A 在 `lib.rs` `.setup()` 里 `std::thread::spawn` 后台跑（同 hooks 模式，失败只 eprintln 不阻塞）。
- 链B 拆两半：全局 `~/.claude/.gitignore` 部分随链A 后台跑；项目级部分新增 `#[tauri::command] sync_project_gitignore(project_path)`，前端在 `setActiveProject` 时 invoke。

**方案B（不采纳）：全部塞进现有 `lingmiao_init.rs`**
该文件已 1563 行（超 500 行红线），不宜继续膨胀。新建模块更清晰。

选 A。

---

## 三、实施步骤

### 步骤 1：`skills.rs` 提取可复用定位函数

将 `detect_aib_skills_path` 命令体内的解析逻辑抽成：

```rust
/// 定位 aib 插件缓存下的 skills 目录（installed_plugins.json 优先，兜底扫缓存最新版）
pub(crate) fn resolve_aib_skills_dir() -> Result<PathBuf, String> { ... }
```

`detect_aib_skills_path` 命令改为调用它（保持对外行为/返回结构不变，回归测试已有 `test_parse_installpath_from_installed_plugins` 继续通过）。

### 步骤 2：新建 `src-tauri/src/global_rules.rs`

函数清单（每个 ≤50 行，文件 ≤500 行）：

1. `read_aib_base_rules() -> Result<String, String>`
   - 调 `skills::resolve_aib_skills_dir()`，拼 `aib-base-rules/SKILL.md`，读文件。
   - 剥 YAML frontmatter：匹配开头 `^---\n...\n---\n*` 去掉，`trim`。空则报错。

2. `sync_global_rules() -> Result<(), String>`（链A 核心）
   - 读 base rules 正文。
   - `atomic_write` 写 `~/.claude/CLAUDE.md`。
   - 遍历 `[(~/.gemini, GEMINI.md), (~/.codex, AGENTS.md)]`：建目录（缺则 `create_dir_all`）+ `atomic_write`。单个失败只 log，不中断其余。
   - 删废弃目录 `~/.claude/rules/`（存在才删，`remove_dir_all`）。

3. `sync_claude_gitignore() -> Result<(), String>`（链B 全局部分）
   - `~/.claude/.gitignore` 增量追加 `.git-credentials`（marker 去重，逻辑见步骤4 复用）。

4. `append_gitignore_entries(path, entries: &[GitignoreEntry])`（链B 公用）
   - `GitignoreEntry { marker, comment, entry }`。
   - 读现有内容（不存在视为空）；逐条 `if !content.contains(marker)` 才追加 `\n{comment}\n{entry}\n`；保证前置换行；有变更才 `atomic_write`。

5. `untrack_ignored_files(workspace_root, entries)`（链B 项目级）
   - 提取所有非注释 pattern；对每个跑 `git ls-files -- <pattern>`，有输出则 `git rm --cached -r --quiet -- <pattern>`。`spawn_blocking` 内同步调 `std::process::Command`，超时/非 git 仓库静默忽略。

6. `PROJECT_GITIGNORE_ENTRIES: &[GitignoreEntry]` 常量（共 12 组，注释统一后缀「（灵妙 AI 桥自动添加）」）

   | # | marker | 条目 |
   |---|---|---|
   | 1 | `.lingmiao/attachments/` | `.lingmiao/attachments/`<br>`.lingmiao/*.log` |
   | 2 | `.mcp-feedback-port` | `.mcp-feedback-port` |
   | 3 | `.bmad/` | `.bmad/`<br>`.claude/commands/bmad/`<br>`.cursor/rules/bmad/` |
   | 4 | `.diansi/workflows` | `.diansi/workflows` |
   | 5 | `mysql_data/` | `mysql_data/`<br>`redis_data/`<br>`pgvector_data/` |
   | 6 | `.pids/` | `.pids/` |
   | 7 | `.claude/settings.local.json` | `.claude/settings.local.json` |
   | 8 | `.specstory/` | `*.log`<br>`.specstory/`<br>`log/`<br>`logs/` |
   | 9 | `**/AGENTS.md` | `**/AGENTS.md`<br>`**/WARP.md`<br>`**/GEMINI.md` |
   | 10 | `.cursor/rules/AIB_BASE_RULE.mdc` | `.cursor/rules/AIB_BASE_RULE.mdc`<br>`.cursor/rules/root-prompt.mdc`<br>`.cursor/rules/root-prompt.md` |
   | 11 | `.cursor/rules/claude-mem-context.mdc` | `.cursor/rules/claude-mem-context.mdc`<br>`.cursor/hooks.json` |
   | 12 | `.gemini/` | `.gemini/` |

   - 决策记录：项目级目录已统一为 `.lingmiao/`（`config.rs` 打开项目时把 `<project>/.nezha` 迁到 `.lingmiao`），故**不单列 `.nezha/`**。
   - `.lingmiao/` 采精确忽略：仅忽略 `attachments/`（任务图片，临时）与 `*.log`，**保留 `.lingmiao/config.toml` 可提交**（项目级 agent/权限/commit 配置，团队共享）。

7. `#[tauri::command] pub async fn sync_project_gitignore(project_path: String) -> Result<(), String>`
   - `spawn_blocking` 内：项目根 `.gitignore` **存在时**才 `append_gitignore_entries(PROJECT_*)`；随后 `untrack_ignored_files`。
   - 路径校验：`project_path` 必须是合法绝对路径且存在（沿用 `git.rs` 既有校验风格），防目录遍历。

### 步骤 3：`lib.rs` 注册与启动触发

- `mod global_rules;`
- `.setup()` 内新增一个 `std::thread::spawn`：
  ```rust
  std::thread::spawn(|| {
      if let Err(e) = crate::global_rules::sync_global_rules() {
          eprintln!("[global_rules] 同步全局规则失败: {e}");
      }
      if let Err(e) = crate::global_rules::sync_claude_gitignore() {
          eprintln!("[global_rules] 同步 ~/.claude/.gitignore 失败: {e}");
      }
  });
  ```
- `invoke_handler!` 列表注册 `global_rules::sync_project_gitignore`。

### 步骤 4：前端打开/切换项目时触发项目级 gitignore

- `App.tsx`：在选中项目的 handler（`setActiveProject(project)` 处，主入口约 453 行）后追加：
  ```ts
  invoke("sync_project_gitignore", { projectPath: project.path }).catch(() => {});
  ```
- 静默 best-effort，不阻塞 UI，不报错给用户。
- 去重：避免同一项目反复触发可加一个「已处理 projectId set」缓存（可选，gitignore 本身幂等，先不加，观察后再定）。

---

## 四、风险与确认点

1. **CLAUDE.md 全量覆盖**（用户已确认）：每次启动用 SKILL.md 正文覆盖 `~/.claude/CLAUDE.md`。当前该文件是 aib-base-rules 同源内容，覆盖等价于刷新版本，安全。但若用户手动在此文件加过私货会被清掉——已确认接受。
2. **`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md` 同样全量覆盖**：与源项目一致。
3. **删 `~/.claude/rules/`**：源项目行为，移植保留。
4. **aib 未安装时**：`read_aib_base_rules` 报错 → 链A 整体跳过（log 一条），不写任何文件，不影响启动。
5. **多项目无单一根**：项目级 gitignore 改为打开项目时按需触发（已确认）。

---

## 五、测试计划

- **单测（Rust，`global_rules.rs` 内 `#[cfg(test)]`）**：
  - `read_aib_base_rules` 的 frontmatter 剥离：给定带 `---...---` 的样例，断言正文不含 frontmatter 且 trim。
  - `append_gitignore_entries`：空文件→全追加；已含 marker→不重复；部分含→只补缺失。
  - `untrack_ignored_files`：在临时 git 仓库造一个被规则匹配的已追踪文件，跑后断言 `git ls-files` 不再含它。
- **回归**：`skills.rs` 既有 `test_parse_installpath_from_installed_plugins` 仍通过（提取函数后行为不变）。
- **编译**：`cargo +stable build`（见 MEMORY：必须 +stable，nightly 会因 pathfinder_simd 报错）；`pnpm build` 类型检查。
- **手动验证**：启动应用后检查 `~/.claude/CLAUDE.md` 被刷新；打开一个带 `.gitignore` 的 git 项目，确认条目被追加。

---

## 六、文件改动清单

| 文件 | 改动 |
|------|------|
| `src-tauri/src/skills.rs` | 提取 `resolve_aib_skills_dir()`，命令改为调用它 |
| `src-tauri/src/global_rules.rs` | **新建**：链A + 链B 全部逻辑 + 单测 |
| `src-tauri/src/lib.rs` | `mod global_rules;` + `.setup()` 后台触发 + 注册 `sync_project_gitignore` 命令 |
| `src/App.tsx` | 选中项目时 invoke `sync_project_gitignore` |
| `CHANGELOG.md` | 记录新行为 |

---

## 七、已确认决策

1. 项目级 `.gitignore` 清单：12 组（见步骤 2.6）；`.lingmiao/` 精确忽略保留 config.toml；不单列 `.nezha/`。
2. 项目级 gitignore 触发不加去重缓存，每次打开/切换项目检查一遍（条目幂等）。
3. CLAUDE.md / GEMINI.md / AGENTS.md 全量覆盖，与源项目一致。
