# 从 VSCode 插件迁移功能到哪吒 — 设计文档

- 日期：2026-06-09
- 来源工程：`lingmiao-ai-dev-helper`（VSCode 插件，灵妙彩虹桥）
- 目标工程：`nezha`（哪吒，Tauri 2 + React 19 桌面应用）
- 状态：设计已与用户逐项确认，待评审后转实施计划

## 1. 背景与目标

灵妙基于哪吒做一次升级，从 VSCode 插件迁移**部分**功能过来（非完整迁移）。迁移范围聚焦 5 个方面：

1. 参数设置（API Key、序列号）
2. CC 环境写入（写 `~/.claude/settings.json` + codex 系统配置）
3. 系统初始化（灵妙体系正常运行所需的软件 / npm 包 / cli 工具）
4. 插件市场（aib 市场更新 + 默认安装的其它市场和插件）
5. 开发工具（代码索引、记忆管理，放到右侧竖条）

与 VSCode 插件的核心差异：**多环境已取消**，统一一个环境。Claude 走 `https://api.nexus.lingmiaoai.com`，Codex 也统一走 `api.nexus.lingmiaoai.com`（原插件 codex 用的是 `opus.nexus.lingmiaoai.com/v1`，本次改为统一域名）。

## 2. 落点总览

| 方面 | nezha 落点 | 形态 |
|---|---|---|
| 1 参数设置 | `AppSettingsDialog` → application 组新增「灵妙账号」页 | API Key + 序列号输入框 |
| 2 CC 环境写入 | `AppSettingsDialog` → agents/claude + agents/codex 子页 | 「一键应用灵妙配置」按钮 |
| 3 系统初始化 | `AppSettingsDialog` → 新增「灵妙体系」组「环境初始化」页 | 分步初始化面板 |
| 4 插件市场 | `AppSettingsDialog` → 「灵妙体系」组「插件市场」页 | 市场 / 插件管理 |
| 5 开发工具 | `RightToolbar` 右侧竖条 | 代码索引 + 记忆管理 2 个面板 |

后端新增 Rust 模块：`common_config.rs`、`system_init.rs`、`marketplace.rs`、`dev_tools.rs`；扩展 `config.rs` / `app_settings.rs` 的 agent 写入能力。

新增 crate：`aes-gcm`、`flate2`、`pbkdf2`（或 `ring`）。

## 3. 跨方面基础设施：序列号与加密配置

### 3.1 加密算法（必须与插件严格一致）

源头：`lingmiao-ai-dev-helper/scripts/encrypt-config.ts` 与 `src/utils/cryptoHelper.ts`。

- 算法：`AES-256-GCM`
- 密钥派生：`PBKDF2(serialNumber, salt, 100000, 32, sha256)`
  - 固定 salt：`lingmiao-rainbow-bridge-2024`
- 文件格式：`[IV(16 bytes) | ciphertext | authTag(16 bytes)]`
- 加密前先 `gzip` 压缩明文；解密后先验 authTag、再 gunzip

nezha Rust 后端实现解密时，上述所有参数必须逐一对齐，否则解不开 OSS 上的 `.enc`。

### 3.2 OSS 配置文件

远程地址模板（OSS bucket `lingmiao-download`）：

| 文件 | URL 模板 | 内容 |
|---|---|---|
| apiConfigs | `https://lingmiao-download.oss-cn-beijing.aliyuncs.com/ccs/{serial}/apiConfigs.enc` | 环境配置数组（env + model） |
| commonConfigs | `https://lingmiao-download.oss-cn-beijing.aliyuncs.com/ccs/{serial}/commonConfigs.enc` | acemcp token、记忆服务密码等公共配置 |
| search-ak | `https://lingmiao-download.oss-cn-beijing.aliyuncs.com/ccs/{serial}/search-ak.enc` | 搜索 AK（按需） |

`apiConfigs.enc` 解密后是一个**渠道数组**，每个元素 `{ name, config: { env, model, ... } }`。多环境取消后，nezha 取数组中 Claude 主线路那一项的 `env` + `model`。

`commonConfigs.enc` 解密后结构（来自插件 `envSwitcher/types.ts` 的 `CommonConfigs`）：

```
{
  acemcp:  { baseUrl, token },      // 代码索引服务用
  diansi:  { devServerPort },
  dify?:   { apiUrl, apiKey, datasetId },
  // 记忆服务密码等
}
```

### 3.3 后端模块 `common_config.rs`

职责：序列号管理 + OSS 拉取 + 解密 + 本地缓存。

命令：
- `save_lingmiao_credentials(api_key, serial)` / `load_lingmiao_credentials()` — 存到 `~/.nezha/lingmiao.json`（明文，与现有 nezha 配置一致）
- `fetch_common_configs(serial)` — reqwest 拉 `commonConfigs.enc` → 解密 → gunzip → 存 `~/.nezha/common_configs.json`，返回结构体
- `fetch_api_configs(serial)` — 同上拉 `apiConfigs.enc`，返回环境配置（供 CC 写入用）

所有网络 / 文件 I/O 走 `tokio::task::spawn_blocking`（遵守 AGENTS.md 后端防劣化规则）。

## 4. 方面一：参数设置（灵妙账号页）

### 4.1 位置与 UI

`AppSettingsDialog` 的 `application` 组新增 `account` 页，图标 lucide `KeyRound`，排在 general/theme/fonts/shortcuts/skills 之后。

内容：
- **API Key 输入框** — 动态路由密钥，密码态可切明文。
- **序列号输入框** — 用于拉取 OSS 公共配置。
- **「验证并拉取」按钮** — 点击 → 后端 `fetch_common_configs(serial)` → 成功后显示「上次拉取时间 + 成功状态」，失败显示错误（序列号无效 / 解密失败 / 网络）。

### 4.2 存储

API Key + 序列号存 `~/.nezha/lingmiao.json`（明文 JSON，与 nezha 其它配置一致）。
公共配置缓存 `~/.nezha/common_configs.json`。

### 4.3 与其它方面的关系

- API Key → 方面二写入 agent 配置时注入。
- 序列号 → 方面二拉 apiConfigs；方面五（代码索引）拉 acemcp token。

## 5. 方面二：CC 环境写入（agents 子页一键应用）

### 5.1 位置

`AppSettingsDialog` 的 `agents/claude` 与 `agents/codex` 两个子页。现有 `AgentConfigPanel` 已是 settings 文件编辑器，在其顶部各加一个**「一键应用灵妙配置」**按钮。

### 5.2 settings.json 字段同步策略（核心）

写入 `~/.claude/settings.json` 采用**字段级非覆盖 merge**，不整体覆盖。字段来源分两条路径，职责分清：

| 字段 | 源头 | 写入策略 | 负责方 |
|---|---|---|---|
| `env` | OSS apiConfigs.enc 解密 + 本地 API Key 注入 `ANTHROPIC_API_KEY` | 字段级 merge，保留用户自定义 key | 一键应用 |
| `model` | OSS apiConfigs.enc 解密（去掉 `[1m]`/`[200k]` 等上下文后缀） | 覆盖 | 一键应用 |
| `statusLine` | 系统初始化（claude-hud，本机生成，带本机路径/动态 glob） | — | 系统初始化 |
| `hooks` | 系统初始化（aib 等装的，如 context-mode 钩子） | merge | 系统初始化 |
| `enabledPlugins` | 系统初始化（插件市场装完后写） | merge | 系统初始化 |
| `extraKnownMarketplaces` | 系统初始化（市场步骤） | merge | 系统初始化 |
| `effortLevel` / `language` / `skipDangerousModePermissionPrompt` | 系统初始化固定项 | 覆盖 | 系统初始化 |
| `permissions` | 不动 | **完全不同步** | — |

要点：
- **「一键应用灵妙配置」只负责 `env` + `model` 两块**，源头是 OSS 解密结果，确保与 OSS 对得上（一份数据，避免漂移）。
- statusLine/hooks/enabledPlugins/markets 等是本机初始化生成的（statusLine 带本机绝对路径与动态 glob，不能当固定模板写给别人），交给系统初始化步骤生成。
- `permissions` 任何路径都不动。

`env` 字段中由 OSS + 本地组成的内容：
- 来自 OSS：`ANTHROPIC_BASE_URL`（= `api.nexus.lingmiaoai.com`）、各 `CLAUDE_CODE_*` 开关、`ANTHROPIC_DEFAULT_*_MODEL` 等
- 本地注入：`ANTHROPIC_AUTH_TOKEN` = `ANTHROPIC_API_KEY` = 用户填的 API Key

### 5.3 附带写入文件（claude 一键应用时）

照搬插件 `envManager` 的附带动作：
- `~/.claude/config.json` → `primaryApiKey: "lingmiaoai"`（Claude Code 标识 API 提供方）
- `~/.claude.json` → `hasCompletedOnboarding: true`（跳过引导）

### 5.4 codex 一键应用

写两个文件（源：插件 `codexConfigManager.ts`，base_url 改为统一域名）：

`~/.codex/config.toml`：
```toml
disable_response_storage = true
model = "..."                 # 待定具体模型名
model_provider = "lingmiaoai"
model_reasoning_effort = "xhigh"
model_verbosity = "high"

[features]
web_search_request = true

[model_providers.lingmiaoai]
base_url = "https://api.nexus.lingmiaoai.com/v1"   # 改为统一域名（原 opus.nexus）
name = "lingmiaoai"
requires_openai_auth = true
wire_api = "responses"
```

`~/.codex/auth.json`：
```json
{ "OPENAI_API_KEY": "<API Key>" }
```

> 待确认：codex 改用 `api.nexus.lingmiaoai.com` 后，模型名是否仍为 `gpt-5.5`、路径是否带 `/v1`，需后端确认。

### 5.5 后端

扩展 `config.rs` / `app_settings.rs`（或新增小模块）：
- `apply_lingmiao_claude_config()` — 拉 apiConfigs + 注入 API Key → merge 写 settings.json + 附带 config.json/.claude.json
- `apply_lingmiao_codex_config()` — 写 config.toml + auth.json

merge 逻辑用 `serde_json::Value` 做字段级合并，保留未列入同步清单的既有字段。

## 6. 方面三：系统初始化（灵妙体系组）

### 6.1 位置

`AppSettingsDialog` 新增 `lingmiao` section（与 application/agents/about 并列），含「环境初始化」页。

### 6.2 形态

分步面板：每步一行，显示状态（pending/checking/ready/running/success/error），支持单步执行与一键全跑。状态经 Tauri event 推前端（沿用 nezha 现有 event 模式）。

### 6.3 保留的步骤（已筛选）

| 步骤 | 动作 |
|---|---|
| Git 残留清理 | 清 `~/.claude` 的 git 残留配置 |
| npm 全局包 | 检测 + 安装（含版本探测 / 升级），见 §8 清单 |
| 插件市场更新 | 加 / 更新市场 + 装默认插件（与方面四共用底层），见 §8 |
| agent-browser | 安装 AI 无头浏览器 CLI |
| claude-mem 记忆系统 | 安装插件 + 管理本地 Worker 服务 |
| RTK Token 压缩 | 安装 RTK CLI |
| LSP 环境 | `npm i -g typescript-language-server typescript` + `pip install python-lsp-server` |

砍掉（nezha 非 VSCode 扩展宿主）：VSCode 扩展安装、VSCode 扩展清理、PowerShell 执行策略。

### 6.4 后端

新增 `system_init.rs`：每步一个执行命令 + 一个检测命令。所有 spawn 走 `spawn_blocking`，输出经 event 推前端。

## 7. 方面四：插件市场（灵妙体系组「插件市场」页）

### 7.1 位置与内容

同 `lingmiao` section 下独立一页：
- 8 个市场列表（见 §8）
- 灵妙市场渠道切换：production(cnb) / development(cnb)
- 默认安装 / 卸载 / 禁用插件清单
- 一键「更新全部市场 + 同步插件」

### 7.2 后端

新增 `marketplace.rs`，封装：
- `claude plugin marketplace add/update {url|name}`
- `claude plugin install/uninstall/disable/enable {plugin}`

## 8. npm 包 / 市场 / 插件清单（已筛选定稿）

### 8.1 npm 全局包

保留：
- `@anthropic-ai/claude-code`
- `@openai/codex`
- `happy`
- `acemcp-node`
- `typescript-language-server`（LSP 步骤）
- `python-lsp-server`（pip，LSP 步骤）

去除（不再检测/安装）：`claude-config-switch`、`task-master-ai`、`claude-code-statusline`(ccline)、`@fission-ai/openspec`。

> 注：去掉 `claude-code-statusline` 后，statusLine 改用 claude-hud（见 8.3）。

### 8.2 插件市场（8 个）

| 市场名 | 仓库 |
|---|---|
| lingmiaoai | cnb.cool（production/development 双渠道） |
| anthropic-agent-skills | github.com/anthropics/skills.git |
| claude-plugins-official | github.com/anthropics/claude-plugins-official.git |
| claude-code-lsps | github.com/Piebald-AI/claude-code-lsps.git |
| ui-ux-pro-max-skill | github.com/nextlevelbuilder/ui-ux-pro-max-skill.git |
| thedotmack | github.com/thedotmack/claude-mem.git |
| openai-codex | github.com/openai/codex-plugin-cc.git |
| **claude-hud**（新增） | github.com/jarrodwatts/claude-hud（source: github, repo: jarrodwatts/claude-hud） |

### 8.3 默认安装插件（9 个）

- `aib@lingmiaoai`（核心）
- `document-skills@anthropic-agent-skills`
- `pyright-lsp@claude-plugins-official`
- `typescript-lsp@claude-plugins-official`
- `frontend-design@claude-plugins-official`
- `ui-ux-pro-max@ui-ux-pro-max-skill`
- `claude-mem@thedotmack`
- `codex@openai-codex`
- **`claude-hud@claude-hud`**（新增，承担 statusLine）

去除：`ralph-loop@claude-plugins-official`。
默认禁用（装但不启用）：`example-skills@anthropic-agent-skills`。

claude-hud 从原插件的卸载清单移出，改为安装清单 + 市场清单。statusLine 命令由 claude-hud setup 在本机生成（带本机路径 / 动态 glob），属系统初始化职责。

### 8.4 卸载清单（清理历史遗留）

沿用插件 `POST_UPDATE_PLUGIN_COMMANDS.UNINSTALL_PLUGINS`，但把 `claude-hud@claude-hud` 从中移除（改为安装）。其余保留：jdtls-lsp、superpowers 旧版、memory@lingmiaoai、旧灵妙独立插件（git/diansi/jeecg/openspec/bmad/acemcp/cc/banana @lingmiaoai）、code-review、commit-commands、code-simplifier、feature-dev、taskmaster 等。

## 9. 方面五：开发工具（右侧竖条）

### 9.1 位置

`RightToolbar` 在 files/git-changes/git-history/terminal 组里新增 2 个图标，作为新的 `RightPanel` 类型，复用现有单面板切换机制。

| 工具 | 图标(lucide) | 行为 |
|---|---|---|
| 代码索引 | `Search` 或 `Database` | 确保 acemcp-node 服务起（:34988）→ 右侧面板 iframe 嵌 `http://localhost:34988` |
| 记忆管理 | `Brain` 或 `Database` | 确保 claude-mem worker 起（:37777）→ 右侧面板 iframe 嵌 `http://localhost:37777` |

源：插件 `codeIndexPanel.ts` / `memoryPanel.ts`，本质都是「确保本地服务起 + iframe 嵌 localhost Web」。Tauri webview 嵌 localhost 可行。

### 9.2 后端 `dev_tools.rs`

- `ensure_acemcp_running()` — 查端口 34988 → 未起则后台 spawn `npx acemcp-node`；配置写 `~/.acemcp/settings.toml`，其中 `BASE_URL`/`TOKEN` 来自 §3 拉取的 commonConfigs.acemcp。
- `ensure_claude_mem_running()` — 查端口 37777 → 未起则启动 claude-mem worker。

代码索引依赖序列号拉取的 commonConfigs（acemcp token），与方面一形成闭环。

## 10. 上传脚本迁移

只拷脚本进 nezha `scripts/`，不进 UI，用户手动跑：
- `scripts/upload.sh` — 对 `apiConfigs-cc.json` / `commonConfigs.json` / `search-ak.yaml` 加密 + `ossutil cp` 上传到 `oss://lingmiao-download/ccs/{SERIAL}/*.enc`；`upload.sh worker` 子命令单独传 `setup-worker.sh`。
- `scripts/encrypt-config.ts` — 加密实现（AES-256-GCM + gzip，参数同 §3.1）。
- 配套 `configs/` 源文件结构说明：`apiConfigs-cc.json`（渠道数组）、`commonConfigs.json`、`search-ak.yaml`。

依赖：`ossutil`（需本机装并配置）、`npx ts-node`。环境变量 `SERIAL_NUMBER`。

> 这是「生产端」工具——nezha 既能消费 OSS 配置（拉取+解密+写入），也能用脚本生产/上传 OSS 配置。两端加解密参数必须一致。

## 11. 后端模块与依赖汇总

新增 Rust 模块（均在 `src-tauri/src/`，命令注册进 `lib.rs` 的 invoke_handler）：

| 模块 | 职责 |
|---|---|
| `common_config.rs` | 凭证存取、OSS 拉取、AES-GCM 解密、本地缓存 |
| `system_init.rs` | 分步初始化（Git清理/npm/市场/agent-browser/claude-mem/RTK/LSP） |
| `marketplace.rs` | 市场 add/update + 插件 install/uninstall/disable/enable |
| `dev_tools.rs` | acemcp-node / claude-mem 本地服务确保与启动 |

扩展现有模块：
- `config.rs` / `app_settings.rs` — agent 配置一键写入（claude settings.json merge + 附带文件；codex config.toml + auth.json）

新增 crate：`aes-gcm`、`flate2`、`pbkdf2`（或统一用 `ring`）。已有可复用：`reqwest`、`base64`、`toml`、`serde_json`。

所有文件 I/O、进程启动、网络请求一律 `tokio::task::spawn_blocking`；接受路径参数的命令做路径合法性校验（遵守 AGENTS.md）。

## 12. 待确认项（实施前需敲定）

1. **codex 模型与路径**：改用 `api.nexus.lingmiaoai.com` 后，model 名（原 `gpt-5.5`）、是否带 `/v1`、provider 配置是否要调整。
2. **claude-hud statusLine 命令**：迁移时查 claude-hud 的 setup 方式，确认本机生成 statusLine 命令的具体逻辑。
3. **apiConfigs 渠道选取**：解密出的渠道数组，确认取「Claude模型专用线路」那一项，还是按名称匹配规则。
4. **crate 选型**：`aes-gcm`+`flate2`+`pbkdf2` 三件套 vs 统一 `ring`，编译产物体积权衡。

## 13. 实施分期建议（供 writing-plans 参考）

- 第一期：方面一（参数设置）+ §3 基础设施（拉取/解密）+ 方面二（CC 写入）——打通「填密钥 → 拉配置 → 写入 agent」主链路。
- 第二期：方面三（系统初始化）+ 方面四（插件市场）——共用市场底层。
- 第三期：方面五（开发工具右侧竖条）。
- 脚本迁移（§10）随第一期带入。
