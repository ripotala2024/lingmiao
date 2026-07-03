# 从 Git 导入项目 — 设计文档

- **日期**：2026-07-03
- **状态**：已批准，待实现
- **作者**：brainstorming 会话产出

---

## 1. 背景与动机

当前添加项目只有一条路径：`App.tsx::handleOpen` → `openDialog({ directory: true })` 选择本地已存在目录 → 建 `Project` → 持久化 → 挂载打开。用户若想接入一个远程 Git 仓库，必须先自己在终端 `git clone`，再回 APP「打开本地项目」。

本功能让用户在 APP 内直接输入 Git 地址，选择一个父目录，APP 自动克隆到 `父目录/仓库名`，克隆成功后自动导入并打开，省去手动 clone 与二次操作。

---

## 2. 已锁定的决策

| # | 决策点 | 结论 |
|---|--------|------|
| 1 | Clone 执行方式与进度反馈 | 后端一次性执行 + 前端 Loading（不做实时进度流） |
| 2 | 目标位置定义 | 用户选**父目录**，APP 自动从 URL 推导仓库名 |
| 3 | 私有仓库认证 | 靠**本机 git 环境**（凭证助手 / SSH agent / ~/.gitconfig），APP 不做凭证管理 |
| 4 | Clone 成功后 | **自动导入 + 自动打开** |
| 5 | 目标目录已存在同名文件夹 | **报错停下**，不覆盖、不合并 |
| 6 | Clone 过程中取消 | **不支持取消**（仅有超时保护） |
| 7 | 后端命令边界 | 后端只负责 clone 并返回路径；导入逻辑留在前端 |
| 8 | UI 入口形态 | 独立「从 Git 导入」按钮 + 独立对话框，与「打开本地项目」平级 |

---

## 3. 架构与数据流

```
用户点「从 Git 导入」
  → GitImportDialog 打开
  → 输入 Git URL + 选父目录 (openDialog directory:true)
  → 实时预览：目标路径 = 父目录 / deriveRepoName(url)
  → 点「克隆并导入」→ dialog 进入 loading（禁用输入）
  → invoke("clone_repository", { gitUrl, parentDir })
       后端：校验父目录 → 推导仓库名 → target 已存在? 报错
             → git clone -- <url> <name> (cwd=父目录, 带超时)
             → 成功返回 target 完整路径
  → 前端拿 path → 复用导入逻辑 importProjectByPath(path)
       （查重 / 建 Project / persist / mount / init_config / sync_gitignore / 打开）
  → 关闭 dialog
  ✗ 任一步失败 → dialog 内显示 git stderr，保持打开供修改
```

**边界原则**：clone 是后端职责（子进程 / 文件系统），导入是前端职责（Project id 生成、`persistProjects`、`mountProject`、React 状态迁移全在前端）。后端不碰前端状态，前端不碰子进程。

---

## 4. 后端设计（`src-tauri/src/git.rs`）

### 4.1 新增 Tauri 命令

```rust
#[tauri::command]
async fn clone_repository(git_url: String, parent_dir: String) -> Result<String, String>
```

- **返回**：克隆成功后仓库的完整绝对路径（`parent_dir/repo_name`），供前端导入。
- **注册**：须在 `lib.rs::invoke_handler!` 列表中添加 `clone_repository`。

### 4.2 父目录校验

- 绝对路径 + 存在 + 是目录（复用 `validate_project_path` 的校验思路，但目标是"父目录"而非"项目路径"）。
- 不通过 → 明确中文错误。

### 4.3 仓库名推导 `derive_repo_name(url) -> Result<String, String>`

规则（与前端 `deriveRepoName` 保持一致）：

1. 去尾部空白与尾斜杠。
2. 取最后一段路径分量（同时处理 `https://host/foo/bar.git`、`git@host:foo/bar.git`、`ssh://...`）。
3. 去掉 `.git` 后缀。
4. 去掉可能的 query / fragment（`?`、`#` 之后）。
5. 结果为空或含非法路径字符（`/`、`\`、`..`）→ `Err`。

示例：
| 输入 URL | 推导仓库名 |
|----------|-----------|
| `https://github.com/foo/bar.git` | `bar` |
| `https://github.com/foo/bar` | `bar` |
| `git@github.com:foo/bar.git` | `bar` |
| `https://github.com/foo/bar/` | `bar` |
| `ssh://git@host:22/foo/baz.git` | `baz` |

### 4.4 目标存在性检查

- `target = parent_dir.join(repo_name)`。
- `target.exists()` → `Err("目标目录已存在：<target>")`（i18n 由前端展示层处理，后端返回可读中文串）。

### 4.5 执行 clone

- 命令：`git clone -- <url> <repo_name>`，`current_dir = parent_dir`。
  - `--` 分隔符挡住以 `-` 开头的恶意 URL 被解析成 git 参数（参数注入防御）。
  - args 以数组传参，不经 shell，无 shell 注入面。
- 执行器：复用 `run_git_with_timeout` 的形态（`tokio::process::Command` + `kill_on_drop(true)` + `configure_background_tokio_command`）。
  - 注意 `run_git_with_timeout` 现有实现内部调用 `validate_project_path(&project_path)`，要求路径已存在——clone 的 cwd 是**父目录**（已存在），符合；不能把尚不存在的 target 作为 cwd。
- **超时**：默认 10 分钟（大仓库保护，非取消能力）。超时后 kill 子进程，返回超时错误。
- 退出码非零 → 透传 stderr（含认证失败 / 网络失败 / 无效 URL 的原始信息）为 `Err`。

### 4.6 安全清单

- [x] URL 用 `--` 分隔，防参数注入。
- [x] 父目录 canonicalize + 存在校验，防目录遍历。
- [x] 推导出的仓库名拒绝含 `/`、`\`、`..`，防逃逸出父目录。
- [x] 子进程 `kill_on_drop`，防超时后台泄漏。

---

## 5. 前端设计

### 5.1 新组件 `src/components/GitImportDialog.tsx`

- Radix Dialog，视觉与交互对齐现有 `BranchDialog`。
- 字段：
  - Git URL 文本输入。
  - 父目录：显示已选路径 + 「选择」按钮（`openDialog({ directory: true, multiple: false })`）。
  - 目标路径预览：`父目录 / deriveRepoName(url)`，随输入实时更新。
  - 「克隆并导入」主按钮。
  - loading 态（克隆中禁用全部输入与按钮）。
  - error 态（展示后端返回的 git stderr / 中文错误，dialog 不关闭）。
- 校验：URL 非空、父目录已选、仓库名可推导，三者满足才允许提交。

### 5.2 纯函数 `deriveRepoName(url: string): string | null`

- 与后端 `derive_repo_name` 规则对齐。
- 放在可被 vitest 单测的独立模块（建议 `src/components/*` 下或 `utils`），供 Dialog 预览与单测共用。
- 无法推导返回 `null`（预览显示占位提示，禁用提交）。

### 5.3 入口与 handler

- `App.tsx` 新增 `handleImportGit()`：打开 `GitImportDialog`（新增一个 `gitImportOpen` 状态）。与 `handleOpen` 平级。
- 抽出可复用的 `importProjectByPath(path: string)`：把 `handleOpen` 里"选到路径之后"的尾段（查重 / 建 Project / `persistProjects` / `setActiveProject` / `mountProject` / `updateProjectView` / `init_project_config` / `sync_project_gitignore`）提取成函数，`handleOpen` 与 clone 成功回调都调用它，避免重复。
- 入口按钮：
  - `WelcomePage`：在「打开本地项目」按钮旁（空态 `WelcomeEmpty` 与正常态）加「从 Git 导入」按钮。
  - `ProjectRail`：一并加入口（复用同一 handler，经 props 下传）。

### 5.4 样式与 i18n

- 样式进 `src/styles/dialogs`，**禁止 inline style**，动态态用 `className` + `data-*`。
- 所有文案走 `useI18n` / `t()`，新增 i18n key（中英）。

---

## 6. 错误处理

| 场景 | 表现 |
|------|------|
| URL 无效 / 认证失败 / 网络失败 | git 退出码非零，stderr 透传，dialog 内展示，保持打开 |
| 目标目录已存在 | 后端明确错误串，dialog 内展示 |
| 父目录不存在 / 非目录 | 后端校验错误，dialog 内展示 |
| clone 超时 | 现成超时错误文案，dialog 内展示 |
| 导入阶段失败（persist 等） | 复用现有 toast 提示路径 |

---

## 7. 测试

### 后端（`git.rs`，`cargo +stable test`）

- `derive_repo_name`：覆盖 https / ssh / scp-like / 尾斜杠 / `.git` 后缀 / query 各类 URL。
- target 已存在 → 报错。
- `-` 开头 URL 被 `--` 挡住（不被解析为参数）。
- 父目录不存在 → 报错。
- `file://` 本地临时 repo 真实 clone 集成测试（建一个本地裸仓库 clone 成功，校验返回路径正确）。

### 前端（vitest）

- `deriveRepoName` 纯函数单测，与后端用例对齐。

---

## 8. YAGNI（明确不做）

- 实时进度条 / 进度流。
- clone 取消能力。
- clone 深度（`--depth`）/ 指定分支 / 子模块选项。
- 凭证管理 UI（认证全部交给本机 git 环境）。
- 后端一站式导入（导入逻辑坚持留在前端）。

---

## 9. 影响面

- **后端**：`git.rs` 新增 `clone_repository` + `derive_repo_name`；`lib.rs` 注册命令。不触及终端性能红线，不改任何 PTY / 会话 / IME 路径。
- **前端**：新增 `GitImportDialog.tsx` + `deriveRepoName`；`App.tsx` 加 handler 与状态、抽 `importProjectByPath`；`WelcomePage` / `ProjectRail` 加入口按钮。
- **数据结构**：`Project` / `Task` 结构**不变**，无 schema 迁移。
- **样式**：`src/styles/dialogs` 新增；i18n 新增 key。
