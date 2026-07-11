# 设计文档：终端 URL 超链接 + 项目运行配置

**日期**：2026-07-11  
**状态**：已批准

---

## 一、终端链接（URL + 文件路径）

### 1.1 URL 超链接

在 `TerminalView`（任务终端）和 `ShellTerminalPanel`（嵌入式 Shell）中，自动识别输出内容里的 URL，渲染为可点击超链接，点击后调用系统默认浏览器打开。

**方案**：使用官方插件 `@xterm/addon-web-links`，不修改 PTY 输出热路径。

**关键约束**：
- `WebLinksAddon` 加载方式与 `WebglAddon` 保持一致：`term.loadAddon(addon)`，外层包 `try/catch`，失败只 dev-log 不抛
- 不在 PTY 输出回调里做任何正则操作
- `open_url` 后端需校验 URL scheme 必须为 `http://` 或 `https://`，拒绝其他 scheme

### 1.2 文件路径超链接

识别终端输出中的本地文件路径，渲染为可点击链接，点击后在 Nezha 右侧 **FileViewer** 面板打开预览。

#### 识别规则

使用 xterm.js `registerLinkProvider` API（自定义 provider，不依赖额外 npm 包）。

匹配正则（覆盖相对路径、绝对路径、`~/` 前缀，可选 `:行号`）：
```
((?:\.{0,2}\/|~\/)[^\s'"<>:]+\.(?:ts|tsx|js|jsx|rs|md|json|toml|yaml|yml|py|go|sh|css|html|txt|env)(?::\d+)?)
```

路径解析优先级：
1. `~/` → 展开为 home 目录（后端解析）
2. 绝对路径 → 直接使用
3. 相对路径 → 拼接 `projectPath` 解析

#### 执行链路

```
用户点击终端中的文件路径
  → registerLinkProvider handler 触发
  → 解析路径（绝对化 + 可选行号提取）
  → 调 onOpenFile(absPath, line?) 回调（TerminalView 新增 prop）
  → ProjectPage 收到 → 激活右侧 FileViewer，传入路径 + 行号
  → FileViewer 滚动到对应行并高亮
```

#### 新增 Props

```ts
// TerminalView.tsx 和 ShellTerminalPanel.tsx 新增可选 prop
onOpenFile?: (path: string, line?: number) => void;
```

#### 关键约束

- `registerLinkProvider` 在 `initTerminal` 之后、`loadWebglAddon` 之前调用，避免渲染层竞争
- 路径正则只匹配有明确后缀的路径，降低误匹配率
- 点击时先 `invoke("resolve_path", { path, projectPath })` 验证文件存在，不存在则 toast 提示而非静默失败
- 不在 PTY 写入热路径（`useTerminalManager` buffer/RAF 链路）里做任何处理

### 改动范围（Feature 1 合并）

| 文件 | 变更 |
|------|------|
| `package.json` | 新增 `@xterm/addon-web-links` |
| `src/components/TerminalView.tsx` | 加载 WebLinksAddon；注册文件路径 LinkProvider；新增 `onOpenFile` prop |
| `src/components/ShellTerminalPanel.tsx` | 同上 |
| `src-tauri/src/lib.rs` | 注册 `open_url`、`resolve_path` 命令 |
| `src-tauri/src/fs.rs` | 实现 `open_url`（scheme 校验 + shell::open）；实现 `resolve_path`（展开 ~ + 校验存在）|
| `src/components/ProjectPage.tsx` | 接收 `onOpenFile`，联动右侧 FileViewer |

---

## 二、项目运行配置（Run Scripts）

### 目标

在项目右侧功能区新增"运行配置"面板，支持：

1. 每个项目配置多条运行脚本（前端、后端、worker 等独立可运行单元）
2. 一键启动/停止，脚本在底部 ShellTerminalPanel 的独立 tab 中运行
3. AI 智能侦测项目结构，自动推荐脚本配置列表（haiku 模型）
4. 跨平台：每条脚本分别存 `mac_command` 和 `win_command`，运行时按当前 OS 自动选择

---

### 数据模型

#### TOML（`.nezha/config.toml` 新增）

```toml
[[scripts]]
name = "前端开发"
mac_command = "pnpm --filter web dev"
win_command = "pnpm --filter web dev"

[[scripts]]
name = "后端开发"
mac_command = "pnpm --filter api dev"
win_command = "pnpm --filter api dev"
```

#### Rust（`config.rs`）

```rust
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct ScriptConfig {
    pub name: String,
    #[serde(default)]
    pub mac_command: String,
    #[serde(default)]
    pub win_command: String,
}

// ProjectConfig 新增字段
pub struct ProjectConfig {
    pub agent: AgentConfig,
    pub git: GitConfig,
    #[serde(default)]
    pub scripts: Vec<ScriptConfig>,
}
```

#### TypeScript（`types.ts`）

```ts
interface ScriptConfig {
  name: string;
  mac_command: string;
  win_command: string;
}

// ProjectConfig 前端镜像新增
interface ProjectConfig {
  agent: { ... };
  git: { ... };
  scripts: ScriptConfig[];
}
```

> **双端同步原则**：`types.ts` 与 `config.rs` 的 `ScriptConfig` 字段必须一一对应，新增字段两端同步修改。

---

### AI 智能侦测

#### 触发方式

SettingsDialog Scripts tab 顶部放置 **"🪄 智能侦测"** 按钮，无需用户预先填写任何信息。

#### 后端扫描逻辑（`agent_assist.rs`：新函数 `suggest_scripts`）

扫描项目根目录以下文件，提取关键字段（不读全文），控制总摘要 ≤ 800 token：

| 文件 | 提取内容 |
|------|---------|
| `package.json` | `scripts` 字段、`workspaces`、`name` |
| `pnpm-workspace.yaml` | packages 列表 |
| `turbo.json` | `pipeline`/`tasks` key 列表 |
| `Makefile` | `.PHONY` targets + 非下划线开头的 target 名 |
| `docker-compose.yml/yaml` | services 名 + `command` 字段 |
| `Cargo.toml` | `[[bin]]` name 列表、`[workspace]` members |
| `pyproject.toml` | `[project.scripts]` 键 |
| `.env.example` / `.env` | 端口类变量（`*_PORT=`）辅助推断，不传密钥 |

#### Haiku Prompt 模板

```
You are a project run-configuration assistant.
Given the project structure summary below, suggest a complete list of commonly-needed run scripts.

Rules:
1. Identify distinct runnable units (frontend, backend, workers, databases, full-stack, build, test, etc.)
2. For each produce: a short Chinese name (≤10 chars), a macOS/Linux shell command, a Windows cmd command
3. If a command works cross-platform, use it for both fields
4. Prefer the project's own scripts (e.g. "pnpm dev") over raw commands
5. Include a "全栈启动" entry if a single command can start everything
6. Output ONLY valid JSON array, no markdown fences, no explanation:
[{"name":"前端开发","mac_command":"...","win_command":"..."},...]

Project structure summary:
{summary}
```

#### 前端预览与导入

推荐结果以勾选卡片形式展示，默认全选，用户可取消勾选不需要的，点击"添加选中项"后合并进现有列表（按 name 去重，已存在的不覆盖）。

---

### 执行流程

```
RunScriptsPanel
  用户点 ▷ 运行按钮
    → invoke("get_script_command", { projectPath, scriptName })
    → 后端：读 config.toml → 找对应脚本 → 按 std::env::consts::OS 选 mac/win 命令
    → 返回命令字符串
    → 前端：确保 ShellTerminalPanel 已打开
    → shellPanelRef.current.sendCommandToPath(projectPath, command)
       ↑ 已有接口，自动新建/复用 shell tab，tab 名设为脚本名

  用户点 ■ 停止按钮
    → shellPanelRef.current.sendCommandToPath(projectPath, "\x03")
    → 前端从 runningScripts Set 移除该脚本名
```

运行状态维护：前端 `useState<Set<string>>`（脚本名），不持久化。

---

### 前端组件结构

```
RightToolbar
└── 新增 Play 图标（lucide-react: Play）
    → 切换 "scripts" panel（RightPanel 联合类型加 "scripts"）

ProjectPage
└── activePanel === "scripts" → <RunScriptsPanel />

RunScriptsPanel（新建，src/components/RunScriptsPanel.tsx，目标 <180 行）
├── 脚本列表
│   └── 每行：名称 + [▷ / ■] 按钮 + 运行状态点
└── 底部 "管理脚本…" → 打开 SettingsDialog scripts tab

SettingsDialog
└── 新增 "脚本" tab
    ├── "🪄 智能侦测" 按钮 + 推荐预览弹窗
    ├── 脚本列表（增 / 删 / 拖拽排序）
    └── 每条展开编辑：name / mac_command / win_command 三个输入框
```

---

### 改动文件汇总

| 文件 | 变更类型 |
|------|---------|
| `package.json` | 新增依赖 `@xterm/addon-web-links` |
| `src/components/TerminalView.tsx` | 加载 WebLinksAddon |
| `src/components/ShellTerminalPanel.tsx` | 加载 WebLinksAddon |
| `src-tauri/src/lib.rs` | 注册 `open_url`、`get_script_command`、`suggest_scripts` |
| `src-tauri/src/fs.rs`（或 `shell.rs`） | 实现 `open_url` |
| `src-tauri/src/config.rs` | `ScriptConfig` 结构体 + `ProjectConfig.scripts` 字段 |
| `src-tauri/src/agent_assist.rs` | 新增 `suggest_scripts` 函数（haiku headless 调用）|
| `src/types.ts` | `ScriptConfig` 接口 + `ProjectConfig.scripts` |
| `src/components/RightToolbar.tsx` | Play 图标 + "scripts" panel 分支 |
| `src/components/RunScriptsPanel.tsx` | 新建 |
| `src/components/SettingsDialog.tsx` | Scripts 配置 tab |
| `src/styles/panels.ts`（或对应模块） | RunScriptsPanel 样式 |

---

## 三、不在本次范围内

- 脚本运行历史记录（持久化）
- 脚本环境变量配置
- 脚本运行超时自动停止
- 远程/SSH 项目支持
