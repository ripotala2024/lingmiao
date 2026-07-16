# Agents 版本升级功能 — 设计文档

- 日期：2026-07-16
- 范围：设置面板 agents 区（claude / codex / happy）版本显示行增加「最新版本」展示与「升级」按钮
- 状态：已与用户逐段确认

## 1. 目标

在现有 agents 设置区的版本显示行，追加：

1. 展示该 agent 的**最新可用版本**（查 npm registry 镜像）。
2. 当本地版本低于最新版本时，显示**升级按钮**；已是最新则显示「✓ 已最新」小标。
3. 点击升级按钮：把对应升级命令注入**内嵌 shell** 执行（用户可见实时输出、可交互）。
4. claude 特殊处理：判定 native 还是 npm 安装，选择不同升级命令。

## 2. 现状（代码事实）

- 前端 `src/components/app-settings/AgentPathSection.tsx`：claude/codex 共用；已有「已安装版本」只读框；`loadVersions` 调 `detect_agent_versions_for_settings` 拿本地版本。
- 前端 `src/components/app-settings/HappyPanel.tsx`：happy 独立面板，只做安装/登录/daemon 检测，**无版本显示**。
- 后端 `src-tauri/src/app_settings.rs`：`detect_version`（跑 `--version`）、`AgentVersions{claude_version, codex_version}`（**不含 happy**）、`parse_semver`。
- 后端 `src-tauri/src/notification.rs`：已有 `compare_versions` / `parse_semver`（当前非 pub）。
- 前端 `src/components/ProjectPage.tsx`：已有把命令注入内嵌 shell 的成熟范式 —— `OPEN_HAPPY_LOGIN_EVENT` + `pendingCmdRef` + `shellRef.sendCommand`。
- native 安装判定：**无现成代码**，需新写。

## 3. 架构

```
后端新增：
1. fetch_latest_agent_version(agent) — 联网查 npmmirror registry latest（缓存 + 超时）
2. detect_claude_install_method(settings) — 判定 claude 为 native / npm
3. 升级命令由前端拼接，复用「注入内嵌 shell」范式执行（不新增后端执行命令）

前端：
- AgentPathSection 版本行扩展：本地版本 | 最新版本 | [升级按钮 / ✓已最新]
- HappyPanel 安装卡片同样加最新版本 + 升级按钮（本地版本走 happy --version）
- 升级按钮点击 → dispatch OPEN_AGENT_UPGRADE_EVENT({command}) → ProjectPage 注入内嵌 shell
```

**核心取舍**：升级**不走后端 spawn**，而复用内嵌 shell 跑命令。理由：用户看得到实时输出、可交互（native `claude install` 可能需确认），且几乎零新后端执行代码。

## 4. 后端设计（`app_settings.rs`）

### 4.1 最新版本查询

```rust
fn agent_npm_package(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex"  => Some("@openai/codex"),
        "happy"  => Some("happy-coder"),
        _ => None,
    }
}

#[tauri::command]
async fn fetch_latest_agent_version(agent: String) -> Result<String, String>
// spawn_blocking + http GET https://registry.npmmirror.com/<pkg>/latest
// 解析 JSON version 字段；15min 内存缓存（OnceLock<Mutex<HashMap<String,(String,Instant)>>>）；超时 8s
```

实测端点均返回 `{"version":"x.y.z",...}`：claude 2.1.211 / codex 0.144.4 / happy 0.12.0。使用 npmmirror 国内镜像。

### 4.2 claude 安装方式判定

```rust
#[tauri::command]
async fn detect_claude_install_method(settings: AppSettings) -> Result<String, String>
// 返回 "native" | "npm"
// 判据（按优先级）：
//   1. 解析 claude 可执行文件真实路径（which + 跟随 symlink）
//   2. 路径含 ~/.claude/local 或 ~/.local/bin 且非 node_modules → native
//   3. 路径含 node_modules/.bin 或 npm 全局前缀 → npm
//   4. 兜底：默认 npm（重装命令幂等、安全）
```

### 4.3 happy 版本探测

happy 本地版本探测归 **HappyPanel 自己管**（happy_available 已在拿 path，补一个 `happy --version` 探测命令即可）。**不动 `AgentVersions` 结构**，降低耦合。

### 4.4 版本比对

复用 `notification.rs` 的 `compare_versions`（提为 `pub` 或迁至 `app_settings.rs`）。

## 5. 升级命令映射（前端拼接）

| agent | 安装方式 | 升级命令 |
|-------|---------|---------|
| claude | native | `claude install` |
| claude | npm | `npm install -g @anthropic-ai/claude-code@latest` |
| codex | — | `npm install -g @openai/codex@latest` |
| happy | — | `npm install -g happy-coder@latest` |

> claude native 升级命令按用户实测使用习惯定为 `claude install`（拉取最新 native build）。

## 6. 前端 UI 与交互

### 6.1 AgentPathSection（claude / codex）

版本行状态：

```
已安装版本: 2.1.180          最新: 2.1.211   [↑ 升级到 2.1.211]
已安装版本: 0.144.4          ✓ 已最新
```

- 加载本地版本后异步调 `fetch_latest_agent_version` 拿最新版。
- `compare_versions` 比对：本地 < 最新 → 升级按钮；相等/更高 → 绿色「✓已最新」小标。
- claude 升级按钮点击前先调 `detect_claude_install_method` 决定命令。
- 拿不到最新版（离线）→ **静默**：只留本地版本，不显示最新版段、不报错。

### 6.2 升级触发

新增 `OPEN_AGENT_UPGRADE_EVENT`（放 `app-settings/types.ts`），payload `{ command: string }`。ProjectPage 加监听器，类比现有 happy 登录段：有 shell 就 `sendCommand`，无则 `pendingCmdRef` + 打开 shell。

### 6.3 HappyPanel

happy 可用时，安装检测卡片补：`happy --version` 本地版本 + 最新版对比 + 升级按钮，同一套逻辑。

### 6.4 样式

- 遵守项目铁律：新增版本行样式走 `src/styles/` 模块 + className，**不写新 inline style**。
- `AgentPathSection.tsx` 存量 inline style（`inputStyle`/`labelStyle` 等）属已知技术债，本次**不强制迁移整个文件**（另属 PR 职责），仅保证新增部分不扩散 inline。

### 6.5 i18n

新增中英 key：`latestVersion` / `upToDate` / `upgradeToVersion` / `checkingLatest` 等。

## 7. 错误处理与边界

- **离线/registry 超时**：8s 超时失败返回 Err；前端 catch 后静默，只显示本地版本。
- **本地版本探测失败**（未安装）：本地版本为空 → 整个「最新版/升级」段不显示，维持 `notDetected` 占位。
- **版本号解析异常**（如 happy dev 版本带后缀）：`compare_versions` 遇非法 semver 保守判「已最新」，不显升级按钮，避免误导。
- **native 判定不确定**：兜底 npm 命令（幂等、安全）。
- **缓存**：最新版 15min 内存缓存；「刷新版本」按钮同时清缓存重查最新版。

## 8. 测试计划

- **Rust 单测**：`agent_npm_package` 映射；`detect_claude_install_method` 路径判据（造 native / npm 路径样本，参考 `lingmiao_init.rs` native install 单测风格）；版本比对边界（相等/更高/更低/非法）；`fetch_latest_agent_version` 只测 JSON 解析函数（喂固定 JSON），联网部分不写死单测。
- **前端测试**：`AgentPathSection` 版本行三态渲染（有新版显按钮 / 已最新显标 / 离线只显本地）；升级按钮点击 dispatch 正确 `OPEN_AGENT_UPGRADE_EVENT`（native→`claude install`，npm→`npm install -g ...`）。参考 `happy-panel.test.tsx` 事件派发范式。

## 9. 验证命令

- `pnpm build`（tsc + vite）
- `pnpm lint`
- `pnpm test`
- `cargo +stable build`（nezha 须 `+stable`，nightly 会因 pathfinder_simd 报错）
