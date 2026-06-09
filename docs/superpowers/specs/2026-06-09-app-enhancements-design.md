# Nezha 五项增强 — 设计文档

> 日期：2026-06-09
> 范围：图标转换、默认权限、技能预加载、happy 集成、dev.sh
> 状态：已批准，待转实施计划

## 概述

本批包含 5 个相对独立的增强，覆盖打包、新建任务交互、本地开发体验三个面。各需求可独立实施，但 needs 3/4 共享「新建任务界面 + prompt 构造 + 命令构造」三条链路，实施时合并触达以减少重复改动。

---

## 需求1：APP 图标转换（icns / ico）

### 现状

- `src-tauri/icons/` 含：`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.icns`、`icon.png`
- `icon.png` 已替换为新图标，其余尺寸与 icns/ico 尚未更新
- `tauri.conf.json > bundle.icon` 已引用上述文件名

### 方案

无需手动转换或引入第三方工具。Tauri CLI 内置图标生成：

```bash
pnpm tauri icon src-tauri/icons/icon.png
```

从单张源 png（建议 ≥ 1024×1024）生成全部目标格式（含 macOS `.icns`、Windows `.ico` 及各 png 尺寸），直接覆盖写入 `src-tauri/icons/`。`tauri.conf.json` 的 icon 列表已匹配文件名，零配置改动。

### 交付

- 不写业务代码
- 在 `dev.sh` 中封装 `icon` 子命令（见需求5）以便复用
- 执行后人工确认 `icon.icns` / `icon.ico` 已刷新

---

## 需求2：新建任务默认 FullAccess

### 现状（默认值两层）

1. UI 层：`src/components/NewTaskView.tsx:92`
   `useState<PermissionMode>(initialDraft?.permMode ?? "ask")`
2. 项目配置层：`src-tauri/src/config.rs:13`（toml 模板）+ `config.rs:40` `default_permission_mode()` 返回 `"ask"`

`NewTaskView.tsx:185-203` 会读取 config.toml 的 `default_permission_mode` 覆盖 UI 默认值。

### 方案（两层都改）

- `NewTaskView.tsx:92` 默认值 `"ask"` → `"full_access"`
- `config.rs` toml 模板与 `default_permission_mode()` 返回值 → `"full_access"`

### 权限映射回顾

| 模式 | Claude 标志 | Codex 标志 |
|------|------------|-----------|
| `full_access` | `--dangerously-skip-permissions` | `--dangerously-bypass-approvals-and-sandbox` |

### 已确认风险

默认值改为最高危模式（跳过所有权限确认）。用户已明确接受此默认。已有项目的 config.toml 若已写入 `ask` 不受影响（仅影响 UI 初值与新项目）。

---

## 需求3：预加载 ClaudeCode 技能

### 背景

claude CLI 无 `--skill` 参数。技能仅能通过在 prompt 文本中写 `/技能名` 触发（claude --help 原文：`Skills still resolve via /skill-name`）。因此「预加载」= 在 prompt 开头注入 `/技能名`。本期仅做 Claude，Codex 后续。

### 技能来源与斜杠名映射

后端新增命令 `list_claude_skills(project_path) -> Vec<SkillInfo>`，扫描三处：

| 来源 | 路径模式 | 斜杠名 |
|------|---------|--------|
| 用户级 | `~/.claude/skills/<name>/SKILL.md` | `/<name>` |
| 项目级 | `<project_path>/.claude/skills/<name>/SKILL.md` | `/<name>` |
| 插件缓存 | `~/.claude/plugins/cache/<owner>/<plugin>/<ver?>/skills/<name>/SKILL.md` | `/<plugin>:<name>` |

> 注意：插件技能的斜杠调用名带命名空间（如 `/superpowers-brainstorming` 在插件体系下实际为 `aib:superpowers-brainstorming`）。映射规则：从 SKILL.md 所在路径反推 `<plugin>` 段，命名空间名 = `<plugin>:<name>`。无法可靠推导命名空间的，回退为 `/<name>` 并在 tooltip 标注来源路径，避免误导。

`SkillInfo` 字段：`{ name: String, slash_name: String, description: String, source: "user" | "project" | "plugin" }`。description 取自 SKILL.md frontmatter 的 `description` 字段（读取前若干行解析，避免全文件加载）。

### 前端

- 新组件 `src/components/new-task/SkillSelector.tsx`：多选下拉（Radix Select/Popover + checkbox 风格，复用现有 LaunchModeSelector 交互模式），仅在 `agent === "claude"` 时渲染
- 选中技能持久化进 NewTaskView 的 draft 缓存（与 `permMode`/`launchMode` 同级）
- 提交时注入顺序：`prompt_prefix`（后端拼） → `/技能名 列表` → 用户 prompt 内容
  - 注入在前端完成（拼进 prompt 文本一并提交），还是后端完成，由实施计划定；倾向前端拼接以便用户在终端看到完整 prompt

### 性能约束（遵循 AGENTS.md）

- `list_claude_skills` 涉及目录遍历 + 文件读取，必须 `tokio::task::spawn_blocking`
- 仅读 SKILL.md frontmatter（前若干行），不全文件加载
- 结果在前端按 project 缓存，避免每次开界面重扫

---

## 需求4：happy CLI 集成开关

### 背景

happy（v1.1.10）已安装。其行为：
- `happy` 默认即启动 claude（happy 本身就是 claude 包装器）
- `happy codex` 启动 codex
- 宣称透传所有 claude flag（`happy --yolo` = `--dangerously-skip-permissions`）

### 关键风险（必须先实测）

Nezha 的会话自动发现依赖两个机制：
1. 预生成 `--session-id`（Claude ≥ 2.1.87，`pty.rs:527-551`）
2. positional prompt 参数（`pty.rs:553-555`）

happy 经内部 runner（`spawn("node", [RUNNER_PATH, JSON.stringify(args)])`）转发参数给 claude，`--session-id` 与 positional prompt 能否原样透传**未经验证**。

### 实施顺序（强制）

1. **第一步：最小实测脚本**。验证 `happy --session-id <uuid> "<prompt>"` 是否：(a) 用指定 session id 创建会话文件；(b) 把 prompt 作为首轮输入。同理验证 `happy codex`。
2. 透传成功 → happy 模式下保留 `--session-id` + positional prompt，仅替换 program
3. 透传失败 → happy 模式下**禁用** `--session-id`，回退到「终端输出兜底提取 session id」路径（session.rs 已有该兜底），并在设计/代码注释记录实测结论

### 前端

- 新增开关 `useHappy`（默认开），仅在 happy 可用时显示
- 状态进 draft 缓存
- 开关 UI 紧邻权限/技能选择器

### 后端

- 新增命令 `check_happy_available() -> bool`：探测 happy 可执行（`which happy` / PATH 解析），结果缓存（参照 `app_settings` 的版本缓存模式）
- `run_task` / `resume_task` 命令构造：当 `use_happy && happy 可用` 时
  - claude：program 由 `claude` 改为 `happy`，其余 args 不变（视实测结论决定是否保留 `--session-id`）
  - codex：program=`happy`，在现有 codex args 前插入首参 `codex`
- 探测失败时静默忽略 useHappy，按原逻辑启动

### 数据模型同步（AGENTS.md 铁律）

`Task` 新增 `useHappy?: boolean` 字段，**必须同步**：
- `src/types.ts` 的 `Task` 接口
- `src-tauri/src/storage.rs` 的 `Task` 结构体（serde）

否则新字段序列化时静默丢失。`run_task` 的 Tauri 命令签名需新增 `use_happy: Option<bool>` 参数，前端 `invoke` 同步传参。

---

## 需求5：dev.sh 本地 GUI 调试管理

仓库根目录新建 `dev.sh`，管理 `pnpm tauri dev` 的生命周期。运行态文件放 `.dev/`（PID、日志），加入 `.gitignore`。

### 子命令

| 命令 | 行为 |
|------|------|
| `start` | 后台启动 `pnpm tauri dev`，PID 写 `.dev/tauri.pid`，stdout/stderr 重定向 `.dev/tauri.log`；已在运行则提示 |
| `stop` | 读 PID 杀进程树（tauri dev 派生 vite + cargo + app 子进程，需杀进程组）；清理 PID 文件 |
| `restart` | stop → start |
| `status` | 检查 PID 存活 + 端口 1420 占用情况 |
| `logs` | `tail -f .dev/tauri.log` |
| `clean` | 删除 `dist/`、`.dev/`，释放 1420 端口残留进程 |
| `icon` | 封装 `pnpm tauri icon src-tauri/icons/icon.png`（需求1 复用） |

### 实现要点

- `#!/usr/bin/env bash` + `set -euo pipefail`
- macOS/Linux 兼容（项目主力 macOS）；杀进程组用 `kill -- -<pgid>` 或 `pkill -P`
- 端口检查用 `lsof -ti:1420`
- 后台启动用 `nohup ... &` 或 `setsid`，记录 pgid 以便整组清理
- 中文提示输出

---

## 实施顺序建议

1. 需求5 `dev.sh`（独立，先有调试工具）+ 需求1 图标（一条命令）
2. 需求2 默认权限（最小改动，2 处）
3. 需求4 第一步 happy 实测脚本 → 据结论实现
4. 需求3 技能预加载（最大功能块）+ 需求4 前端开关（共享新建任务界面，合并触达）

## 验证

- 需求1：执行后确认 icns/ico 刷新，`pnpm tauri build` 打包图标正确
- 需求2：新项目首开 config.toml 默认 full_access；UI 初值 full_access
- 需求3：选中技能后提交，终端 prompt 开头含 `/技能名`；扫描覆盖三类来源
- 需求4：实测脚本结论记录在案；开关开/关两态分别验证会话发现是否正常
- 需求5：start/stop/restart/status/logs/clean 各子命令实测；`pnpm lint`/`pnpm test` 不回归
