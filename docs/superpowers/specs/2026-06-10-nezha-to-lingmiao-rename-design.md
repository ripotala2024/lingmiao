# nezha → lingmiao 全面改名设计

**日期：** 2026-06-10
**目标：** 把应用包名、磁盘数据目录从 `nezha` / `.nezha` 全面改为 `lingmiao` / `.lingmiao`，彻底脱离 upstream 标识以免冲突；老用户数据自动平滑迁移，无感升级。

---

## 1. 背景与范围

项目 fork 自 upstream `hanshuaikang/nezha`，已部分品牌化（`productName` 已是「灵妙」）。但磁盘目录、bundle identifier、包名、内部标识符仍带 `nezha`，与 upstream 共用同一套身份，存在以下冲突风险：

- `~/.nezha/` 全局数据目录与 upstream 原版应用共享，互相覆盖
- bundle identifier `com.hanshutx.nezha` 让 OS 把本 fork 与原版视为同一应用
- 二进制名 / crate 名 / 包名沿用 nezha

本设计将 `nezha` 标识全量替换为 `lingmiao`，并提供老数据自动迁移。

### 范围决策（已与用户确认）

| 项 | 决策 |
|----|------|
| 全局数据目录 `~/.nezha/` → `~/.lingmiao/` | 改，**启动时自动迁移并保留兼容** |
| 项目内目录 `<project>/.nezha/` → `.lingmiao/` | 改，**打开项目时就地迁移（保留配置）** |
| bundle identifier | `com.hanshutx.nezha` → **`com.lingmiaoai.app`** |
| 包名 / crate / 二进制名 | **全部改为 `lingmiao`**（含 crate `nezha_lib` → `lingmiao_lib`） |
| 代码标识符与可见文案 | 全部改 |
| `productName` | 不改，保持「灵妙」 |
| 历史文档 / 历史 spec / plan 中的 `.nezha` 字样 | **不改**（属历史记录） |
| `dist/` 构建产物 | 不手动改，重新构建即覆盖 |

---

## 2. 改名清单（What changes）

### A. 全局数据目录 `~/.nezha/` → `~/.lingmiao/`

代码中存在 5 处各自独立的 `home.join(".nezha")`：

| 文件 | 行 | 处理 |
|------|-----|------|
| `src-tauri/src/storage.rs` | `nezha_dir()` | 改为 `.lingmiao`，重命名为 `lingmiao_dir()`（权威实现） |
| `src-tauri/src/app_settings.rs` | ~97 | 改为复用 `storage::lingmiao_dir()`，消除重复 |
| `src-tauri/src/common_config.rs` | ~36 | 同上，复用 |
| `src-tauri/src/notification.rs` | ~90 | 同上，复用 |
| `src-tauri/src/dev_tools.rs` | ~18 | 同上，复用 |

> 收敛重复：让 `lingmiao_dir()` 成为唯一返回全局数据根目录的函数，其余模块统一调用，避免未来再次出现「改一处漏四处」。

### B. 项目内目录 `<project>/.nezha/` → `<project>/.lingmiao/`

| 文件 | 涉及内容 |
|------|---------|
| `src-tauri/src/config.rs` | `init_project_config` / `read_project_config` / `write_project_config` 中的 `.nezha` 路径与注释 |
| `src-tauri/src/pty.rs` | attachments 目录（`.nezha/attachments/`），注释 |
| `src-tauri/src/git.rs` | `worktrees` 路径（`.nezha/worktrees/`）、路径保护白名单 `PROTECTED_FIRST_SEGMENTS`、相关注释与测试断言 |
| `src-tauri/src/fs.rs` | 路径保护白名单 `PROTECTED_FIRST_SEGMENTS` |

> 路径保护白名单 `&[".git", ".nezha"]` → `&[".git", ".lingmiao"]`。需确认迁移后老的 `.nezha` 是否仍需保护——迁移会就地 rename 掉，故只保护 `.lingmiao` 即可。

### C. 应用身份与包名

| 文件 | 字段 | 新值 |
|------|------|------|
| `src-tauri/tauri.conf.json` | `identifier` | `com.lingmiaoai.app` |
| `src-tauri/tauri.conf.json` | `mainBinaryName` | `lingmiao` |
| `package.json` | `name` | `lingmiao` |
| `src-tauri/Cargo.toml` | `[package] name` | `lingmiao` |
| `src-tauri/Cargo.toml` | `[lib] name`（显式声明，第 20 行）| `lingmiao_lib` |
| `src-tauri/src/main.rs` | `nezha_lib::run()` | `lingmiao_lib::run()` |

> `Cargo.toml` 在 `[lib]` 段**显式声明** `name = "nezha_lib"`（第 20 行），须一并改为 `lingmiao_lib`，并同步 `main.rs:5` 的 `nezha_lib::run()`。源码中 `nezha_lib` 仅这两处引用（其余出现在 `target/` 构建产物，重新构建即覆盖，无需手动改）。

### D. 代码标识符与可见文案

| 文件 | 内容 | 新值 |
|------|------|------|
| `storage.rs` | `nezha_dir()` / `ensure_nezha_dirs()` | `lingmiao_dir()` / `ensure_lingmiao_dirs()` |
| `skills.rs` | import 与调用 `nezha_dir` / `ensure_nezha_dirs` | 同步改名 |
| 其余调用方 | 引用上述函数处 | 全局同步 |
| `usage.rs` | `clientInfo.name = "nezha"` | `"lingmiao"` |
| `src/i18n.tsx` | key `appSettings.nezhaDescription`（中英两份） | `appSettings.lingmiaoDescription` |
| `src/components/app-settings/AboutPanel.tsx` | `t("appSettings.nezhaDescription")` | 同步改 key |
| `lingmiao_init.rs` 测试 | 临时目录名 `nezha_orphan_test_` / `nezha_no_such_cache_` | 改为 `lingmiao_*` |
| `session.rs` 测试 | `__nezha_export_test__` / `nezha-validate-output.md` | 改为 `lingmiao_*` |

> `App.tsx:310` 的注释 `// Load projects from ~/.nezha/projects.json` 同步改为 `~/.lingmiao/`。

---

## 3. 自动迁移机制（How to migrate）

核心原则：**启动时一次性把老目录搬到新目录，幂等、安全、无感、单向。**

### 3.1 全局目录迁移

**触发点：** 应用启动早期，在 `lib.rs::run()` 中、任何数据读取之前，调用一次 `migrate_legacy_global_dir()`。

**逻辑：**
```
let new = ~/.lingmiao
let old = ~/.nezha

if new.exists()        → 跳过   // 已迁移过，或全新安装已建新目录
else if old.exists()   → fs::rename(old, new)   // 原子、瞬间、保留全部内容
else                   → 跳过   // 全新用户，后续按需创建 ~/.lingmiao
```

**安全降级：** `fs::rename` 失败（极少见，如 `~/.nezha` 与 `~/.lingmiao` 跨文件系统）时，降级为「递归复制 old → new，保留 old 不删」并记录日志。**绝不删除源目录**。

### 3.2 项目内目录迁移

不能在启动时全局迁移（应用不知道用户机器上所有项目位置）。采用**打开项目时就地迁移**：

**触发点：** `init_project_config(project_path)` 入口最前。

**逻辑：**
```
let new = <project>/.lingmiao
let old = <project>/.nezha

if !new.exists() && old.exists()  → fs::rename(old, new)
// 之后正常走 init 逻辑（基于 .lingmiao）
```

用户打开哪个项目就迁哪个，自然分摊，只动实际在用的项目，且保留原有 `config.toml`（含 `prompt_prefix`、版本字段等）、`attachments/`、`worktrees/`。

### 3.3 兼容策略

- **单向迁移：** `.nezha` → `.lingmiao`，迁移后老目录不复存在。
- **不双轨：** 代码只认 `.lingmiao`，不保留「同时读两个目录」逻辑。rename 已使迁移瞬间完成，双轨只会增加长期复杂度。

---

## 4. 验证

### 单元测试

- `migrate_legacy_global_dir()` 三分支：
  1. 新目录已存在 → 不动老目录
  2. 仅老目录存在 → rename 后老目录消失、新目录含原内容
  3. 都不存在 → 无操作
- 项目内迁移：`.nezha` 存在且 `.lingmiao` 不存在 → 就地 rename，配置内容保留
- 路径保护白名单测试（git.rs）更新断言为 `.lingmiao`

### 构建验证

- `cargo +stable build`（后端，须加 `+stable`，见项目记忆）
- `pnpm build`（tsc 类型检查 + Vite 打包）
- `pnpm test`（Vitest 前端测试）
- `pnpm lint`

### 手动冒烟（构建后）

- 全新环境：无 `~/.nezha` / `~/.lingmiao` → 启动后正常创建 `~/.lingmiao`
- 老数据环境：存在 `~/.nezha` → 启动后数据出现在 `~/.lingmiao`，项目/任务可见
- 打开带 `.nezha/config.toml` 的老项目 → 配置迁移到 `.lingmiao/`，prompt_prefix 等保留

---

## 5. 风险与注意

- **identifier 变更副作用：** OS 视为全新应用，已安装版本的系统权限授予（如 macOS 屏幕录制/通知权限）、`com.hanshutx.nezha` 命名空间下的偏好将重置。属预期，符合「脱离 upstream」目标。
- **crate 改名波及面：** `lingmiao_lib` 改名涉及 `Cargo.toml:20` 的 `[lib] name` 与 `main.rs:5` 的调用，源码仅此两处（已核实）；`target/` 下的引用为构建产物，重新构建覆盖。
- **跨盘 rename 降级：** 复制降级保留源目录，可能造成短期数据双份占用，可接受（用户可手动清理 `~/.nezha`）。
- **路径保护时间窗：** 若用户在迁移前手动持有指向 `.nezha` 的 worktree，迁移后路径失效——属边缘场景，本设计不处理。

---

## 6. 不做（YAGNI）

- 不做双轨读取兼容层
- 不做迁移回滚 / 撤销
- 不改历史文档与历史 spec/plan
- 不改 productName（已是「灵妙」）
- 不提供「迁移后自动清理 `~/.nezha`」开关（rename 已无残留；降级场景保留源由用户决定）
