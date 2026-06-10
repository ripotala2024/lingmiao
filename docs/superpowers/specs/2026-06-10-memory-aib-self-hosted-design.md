# 记忆管理改走 aib 插件自带 claude-mem — 设计文档

- 日期：2026-06-10
- 范围：nezha 桌面应用后端（`src-tauri/`）
- 类型：bug 修复 + 配置调整 + 新增清理逻辑

## 背景

nezha 右侧工具条的「记忆管理」按钮点开后报错：

> 未安装 claude-mem 插件，请先在「环境初始化」执行插件市场同步

根因：记忆系统（claude-mem）原先依赖**官版市场插件** `claude-mem@thedotmack`，
但现在记忆能力已**随 aib 插件自带**（`lingmiaoai/aib` 把同源 claude-mem
vendoring 进插件内，版本 `claude-mem-plugin` 13.5.5），不再需要单独安装官版。

nezha 后端仍按官版路径与固定端口去定位/探测 worker，导致功能失效。

### 现状关键事实（已核实）

| 项 | 旧（官版） | 新（aib 自带） |
|----|-----------|----------------|
| worker-cli.js 路径 | `~/.claude/plugins/cache/thedotmack/claude-mem/<版本>/scripts/worker-cli.js` | `~/.claude/plugins/cache/lingmiaoai/aib/<版本>/mcp/claude-mem/scripts/worker-cli.js` |
| 官版缓存目录 | 已不存在（未安装） | — |
| worker 端口 | nezha 硬编码 `37777` | `37700 + uid%100`，由 `~/.claude-mem/settings.json` 的 `CLAUDE_MEM_WORKER_PORT` 持久化（实测 uid=501 → 37701） |
| 数据目录 | `~/.claude-mem/`（SQLite + chroma + corpora） | **同一个** `~/.claude-mem/` |

> 数据目录官版与 aib 自带共用，迁移过程对记忆数据零影响。

### 涉及代码

- `src-tauri/src/dev_tools.rs`
  - `CLAUDE_MEM_PORT: u16 = 37777`（line 5）
  - `ensure_claude_mem_running`（line 136）
  - `locate_claude_mem_cli`（line 178，路径写死 thedotmack）
- `src-tauri/src/lingmiao_init.rs`
  - `MARKETPLACES`（line 27 含 thedotmack 市场）
  - `INSTALL_PLUGINS`（line 42 含 `claude-mem@thedotmack`）
  - `sync_marketplaces_inner`（line 256，同步流程）
  - `disable_already_satisfied`（line 354，语义满足判定，可复用风格）
  - `test_merge_plugin_status`（line 873，用 claude-mem 当样例）
- 前端 `src/components/DevToolPanel.tsx`：薄封装，消费 `ensure_claude_mem_running` 返回的
  `{running, url, message}`，**无需改动**。

## 目标

1. 「记忆管理」按钮恢复可用：定位 aib 自带 worker-cli.js，按真实端口探测并嵌入 iframe。
2. 环境初始化不再安装官版 `claude-mem@thedotmack`。
3. 同步时若检测到官版已安装，自动卸载并清理其插件缓存（不动数据目录）。

## 非目标

- 不改前端 `DevToolPanel.tsx`（除非端口/URL 行为需要，目前不需要）。
- 不删除/迁移 `~/.claude-mem/` 数据目录。
- 不为真实 worker 启动写端到端测试。
- 不动 acemcp（`ensure_acemcp_running`）相关逻辑。

## 设计

### 域 A：记忆管理修复（dev_tools.rs）

#### A1 — worker-cli.js 路径重定向

改写 `locate_claude_mem_cli()`：

- 基目录从 `~/.claude/plugins/cache/thedotmack/claude-mem`
  改为 `~/.claude/plugins/cache/lingmiaoai/aib`。
- 在 aib 版本目录（字典序末位取最新）下拼 `mcp/claude-mem/scripts/worker-cli.js`。
- 找不到 aib 缓存目录或 worker-cli.js 时，返回明确中文错误，指向 aib 而非「插件市场同步」：
  - 缺 aib 缓存：`"未检测到 aib 插件，记忆服务随 aib 自带，请确认 aib 已安装"`
  - 缺 worker-cli.js：`"未找到 aib 自带记忆服务的 worker-cli.js: <path>"`

> 版本目录选取沿用现有「字典序末位」策略（当前仅 `2.4.17`）。语义为「取最新版本」，
> 与官版逻辑一致；多版本共存时仍取末位。

#### A2 — 端口动态解析

移除常量 `CLAUDE_MEM_PORT = 37777`，新增纯函数：

```rust
/// 解析 aib 自带 claude-mem worker 端口：
/// 1) 优先读 ~/.claude-mem/settings.json 的 CLAUDE_MEM_WORKER_PORT
/// 2) 回退 37700 + uid%100（与 worker 默认公式一致）
/// 3) 无 uid（Windows）时回退固定值 37777
fn claude_mem_port() -> u16
```

`ensure_claude_mem_running` 内所有端口使用点（`port_in_use` 探测、`wait_port`、
`url` 拼接）改为调用 `claude_mem_port()`，保证「运行判定 / iframe URL / 启动后探测」
三处端口一致。

> 端口策略经确认采用「读 settings.json 优先」，与 worker 实际行为完全对齐，
> 用户手动改端口也能跟上。

### 域 B：初始化不再安装官版 claude-mem（lingmiao_init.rs）

- `INSTALL_PLUGINS` 移除 `"claude-mem@thedotmack"`。
- `MARKETPLACES` 移除 `("thedotmack", "https://github.com/thedotmack/claude-mem.git")`。
- 同步进度 `total`（`MARKETPLACES.len() + INSTALL_PLUGINS.len() + DISABLE_PLUGINS.len()`）
  自动收缩，无需手改。
- 前端市场列表数据源自 `MARKETPLACES`，移除后 thedotmack 市场不再展示（符合预期）。

### 域 C：自动卸载官版 claude-mem（lingmiao_init.rs）

在 `sync_marketplaces_inner` 的 `INSTALL_PLUGINS` 循环之后、`DISABLE_PLUGINS`
循环附近，新增「清理过时插件」步骤：

1. `claude plugin uninstall claude-mem@thedotmack`
2. `claude plugin marketplace remove thedotmack`
3. 扫除残留缓存目录 `~/.claude/plugins/cache/thedotmack/claude-mem`（`fs::remove_dir_all`）

规则：

- **幂等**：插件/市场本就不存在时 CLI 报错，用「语义已满足」判定
  （`not found` / `not installed` / `does not exist` 等，复用
  `disable_already_satisfied` 同款规则）视为成功。
- **不计入失败统计**：属清理项，类比现有「清理旧版本缓存」那条，仅 `emit` 一条进度
  （`"清理过时插件 claude-mem@thedotmack"`）。
- **绝不触碰** `~/.claude-mem/` 数据目录，仅删插件代码缓存。

## 数据安全

- 卸载官版插件 + 清官版插件缓存（`~/.claude/plugins/cache/thedotmack/`）**不影响**
  `~/.claude-mem/` 数据（SQLite/chroma/corpora）。
- aib 自带 worker 启动后读同一个 `~/.claude-mem/`，历史记忆无缝延续。

## 错误处理

| 场景 | 行为 |
|------|------|
| aib 缓存/worker-cli.js 缺失 | `locate_claude_mem_cli` 返回中文错误，DevToolPanel 直接显示 |
| worker 启动失败/超时 | 沿用 `running:false` + message 模式 |
| 卸载/移除官版时本就不存在 | 语义满足判定视为成功 |
| 清缓存目录失败 | 仅 emit 告知，不阻断整体同步 |

## 测试

Rust 单测（`#[cfg(test)]`）：

- `claude_mem_port()`：
  - settings.json 含 `CLAUDE_MEM_WORKER_PORT` → 返回该值；
  - 缺失 → 返回 `37700 + uid%100`（或将公式抽成可注入 uid 的纯函数以便断言）。
- `locate_claude_mem_cli`：构造临时 aib 缓存目录树 → 断言定位到正确 worker-cli.js；
  目录/文件缺失 → 返回错误。
- 卸载语义满足判定：纯函数测试（复用/扩展 `disable_already_satisfied` 风格）。
- 修 `test_merge_plugin_status`：将 `claude-mem@thedotmack` 样例替换为中性名
  （如 `example-skills@anthropic-agent-skills`），保持「未安装插件状态合并」测试意图不变。

不做：真实 worker 启动的端到端测试（依赖外部进程）。

## 验收标准

1. 点击「记忆管理」按钮：worker 已运行则直接嵌 iframe（指向真实端口）；
   未运行则自动 stop+start 后嵌入；aib 缺失时显示指向 aib 的明确错误。
2. 环境初始化同步不再出现「安装 claude-mem@thedotmack」步骤。
3. 同步时若官版已装，出现「清理过时插件」进度且执行成功；`~/.claude-mem/` 数据完好。
4. `cargo +stable test`（lingmiao_init、dev_tools 相关）全绿。
