# 灵妙体系功能调整 — 设计文档

- **日期**：2026-06-10
- **范围**：灵妙体系应用设置（5 项调整）
- **Tier**：2（单功能，3-7 天，多面板改造但无架构变更）
- **入口**：`AppSettingsDialog` 灵妙体系分类下的各面板

---

## 1. 背景与目标

当前灵妙体系在「应用设置」对话框里分散为：`account`（灵妙账号，错误地归在「应用」分类）、`lingmiao-init`（环境初始化）、`lingmiao-market`（插件市场），技能库（`skills`）也在「应用」分类下。三个灵妙面板都是「一键执行 + 打印日志」的粗粒度交互，缺少状态可见性与执行前确认。

本次做 5 项调整：

1. **灵妙账号 → 灵妙设置**：改名、移入灵妙体系分类、改为分区块布局（账号凭证 + 插件市场 Token），新增 GIT-TOKEN 用于拉取 aib 插件市场私有代码。
2. **ClaudeCode 配置去除 permissions**：应用灵妙配置（`apply_lingmiao_claude_config`）写入 `settings.json` 时删除顶层 `permissions` 字段。
3. **技能库智能定位**：自动定位当前使用中的 claude 插件缓存里 aib 的 `skills` 目录，展示给用户确认后锁定，便于快速检索 aib 技能。
4. **环境初始化详情页**：npm 全局包 / 插件市场 / agent-browser / RTK / LSP 等步骤不再直接执行，改为 master-detail 面板内二级详情页，先展示该步骤的全部子项与命令细节，再决定执行。
5. **插件市场状态管理**：展示各市场与插件的状态（已安装 / 启用 / 禁用 / 版本），支持单项更新 / 启用 / 禁用。

### 设计决策（已与用户确认）

| 项 | 决策 |
|----|------|
| GIT-TOKEN 存储 | 存入 `~/.nezha/lingmiao.json`（复用现有凭证文件，新增 `git_token` 字段） |
| 灵妙设置布局 | 分区块：账号凭证区 + 插件市场 Token 区 |
| permissions 去除时机 | 仅在 `apply_lingmiao_claude_config` 合并写入时删除 |
| 技能库目标目录 | 智能定位 `installed_plugins.json` 中 `aib@lingmiaoai` 的 `installPath/skills`，用户确认后锁定 |
| 环境初始化形态 | 面板内二级详情页（master-detail） |
| 插件状态读取 | 后端读文件合成状态；写操作走 `claude plugin` 子命令 |

---

## 2. 现状摸底（已读代码）

### 前端
- `AppSettingsDialog.tsx`：`NAV_ITEMS` 数组定义导航；`account` 项 `labelKey` 硬编码中文"灵妙账号"且 `section: "application"`；`skills` 项也在 `application`；渲染分支按 `activeNav` switch。
- `app-settings/types.ts`：`NavKey` 联合类型含 `account`、`skills`、`lingmiao-init`、`lingmiao-market`；`NavSection` 含 `lingmiao`。
- `LingmiaoAccountPanel.tsx`（109 行）：API Key + 序列号输入，`save_lingmiao_credentials` / `fetch_common_configs`。
- `LingmiaoInitPanel.tsx`（97 行）：`STEPS` 数组 6 步，每步一个「执行」按钮直接 `invoke`。
- `LingmiaoMarketplacePanel.tsx`（64 行）：`lingmiao_marketplace_list` 拿 raw stdout 展示，「更新全部」按钮 `lingmiao_sync_marketplaces`，无单项操作。
- `SkillsPanel.tsx`（127 行）：`openDialog({directory:true})` 手动选目录 → `set_skill_hub_path`。

### 后端
- `lingmiao_apply.rs`：`merge_claude_settings` 注释明确"permissions/hooks/... 完全不动"，测试 `test_merge_preserves_permissions_and_user_env` 断言 permissions 保留。**本次需反转此行为。**
- `lingmiao_init.rs`：`MARKETPLACES`/`INSTALL_PLUGINS`/`DISABLE_PLUGINS`/`NPM_PACKAGES` 常量；`lingmiao_plugin_action`（install/uninstall/enable/disable，已做名称白名单校验）已就绪；各 init 步骤命令已用 `spawn_blocking`。
- `common_config.rs`：`LingmiaoCredentials { api_key, serial }`；`save/load_lingmiao_credentials`；AES-GCM 解密拉取 OSS 配置。
- `skills.rs`：`set_skill_hub_path` 要求绝对路径 + canonicalize + 必须是目录；会把目录注册成一个 hidden project。
- `lib.rs:151-174`：上述命令均已注册。

### claude 状态文件（已实测结构）
- `~/.claude/plugins/installed_plugins.json`：`{ version, plugins: { "name@market": [{ scope, installPath, version, installedAt, lastUpdated, gitCommitSha }] } }`
- `~/.claude/settings.json`：`enabledPlugins: { "name@market": true/false }`
- `~/.claude/plugins/known_marketplaces.json`：市场清单
- `aib@lingmiaoai` 的 `installPath` 形如 `~/.claude/plugins/cache/lingmiaoai/aib/<version>`，`skills` 子目录即技能库目标。

---

## 3. 导航结构调整

灵妙体系分类（`section: "lingmiao"`）最终 4 项，顺序：

```
灵妙体系 (lingmiao)
├── 灵妙设置    lingmiao-settings   ← 原 account 改名 + 移入 + 分区块
├── 技能库      skills              ← 从 application 移入
├── 环境初始化  lingmiao-init       ← 改造为 master-detail
└── 插件市场    lingmiao-market     ← 改造为状态列表 + 单项操作
```

变更：
- `types.ts`：`NavKey` 删 `account`、增 `lingmiao-settings`（`skills` 保留）。
- `AppSettingsDialog.tsx`：`account` 项 → `lingmiao-settings`、`section: "lingmiao"`、`labelKey: "appSettings.lingmiao.settings"`、`icon: KeyRound`；`skills` 项 `section` 改 `"lingmiao"`；调整 NAV_ITEMS 顺序使灵妙 4 项连续；渲染分支 `account` 改 `lingmiao-settings`。
- `i18n.tsx`：新增 `appSettings.lingmiao.settings`（zh="灵妙设置" / en="LingMiao Settings"）。`skill.settings.navLabel` 复用作技能库标签。

---

## 4. 需求 1：灵妙设置（分区块 + GIT-TOKEN）

### 数据结构
后端 `LingmiaoCredentials` 增字段（保持向后兼容，`serde(default)`）：
```rust
pub struct LingmiaoCredentials {
    #[serde(default)] pub api_key: String,
    #[serde(default)] pub serial: String,
    #[serde(default)] pub git_token: String,   // 新增
}
```
`save_lingmiao_credentials(api_key, serial)` 改签名为 `(api_key, serial, git_token)`，或新增独立命令 `save_lingmiao_git_token(git_token)`。**取舍**：改签名会破坏现有调用点（`LingmiaoAccountPanel.save/verify`），故采用**独立命令** `save_lingmiao_git_token` + 读取仍走 `load_lingmiao_credentials`，避免动现有保存路径。

### 前端面板 `LingmiaoSettingsPanel.tsx`（取代 LingmiaoAccountPanel）
两个区块：
- **账号凭证区**：API Key（密码框 + 显隐）、序列号、保存、验证并拉取（沿用原 `LingmiaoAccountPanel` 全部逻辑）。
- **插件市场 Token 区**：GIT-TOKEN 输入（密码框 + 显隐）、保存按钮 → `save_lingmiao_git_token`。下方说明文字："用于 claude plugin marketplace add/update 拉取 aib 私有插件市场代码"。

### GIT-TOKEN 使用方式
后端 `sync_marketplaces_inner` 拉取灵妙私有市场（`lingmiaoai` → `cnb.cool`）时，若 `git_token` 非空，把市场 URL 改写为带凭证形式：
```
https://<token>@cnb.cool/lingmiaoai/lingmiao-marketplace.git
```
仅对私有市场（cnb.cool 灵妙源）注入，公开 GitHub 源不动。token 注入只发生在内存构造的命令行里，不落盘到 git 全局配置（符合用户「存入 lingmiao.json」的最小副作用选择）。

> 安全：token 出现在命令行参数中存在被 `ps` 窥探的理论风险，但与现有 `run_shell` 拼接 URL 的风格一致；日志输出（emit detail）须屏蔽 token（用 `<token>` 占位替换后再 emit）。

---

## 5. 需求 2：ClaudeCode 配置去除 permissions

`lingmiao_apply.rs::merge_claude_settings`：在现有 env merge + model 覆盖后，增加一行删除顶层 `permissions`：
```rust
obj.remove("permissions");
```
- 注释从"permissions 完全不动"改为"应用灵妙配置时移除 permissions（交由灵妙托管权限）"。
- 测试 `test_merge_preserves_permissions_and_user_env` 反转：改名为 `test_merge_removes_permissions`，断言 `out.get("permissions").is_none()`，其余（hooks 保留、user env 保留、灵妙 env 覆盖、model 覆盖）不变。
- `hooks`、`statusLine` 等其它字段仍保留，仅删 permissions。

---

## 6. 需求 3：技能库智能定位

### 后端新增命令 `detect_aib_skills_path() -> Result<DetectedSkillsPath, String>`
```rust
pub struct DetectedSkillsPath {
    pub path: String,        // <installPath>/skills
    pub plugin_version: String,
    pub exists: bool,        // skills 目录是否真实存在
    pub source: String,      // "installed_plugins.json" | "fallback-latest"
}
```
定位逻辑（spawn_blocking）：
1. 读 `~/.claude/plugins/installed_plugins.json`，取 `plugins["aib@lingmiaoai"][0].installPath`。
2. 拼 `installPath/skills`，检查存在性。
3. 兜底：installed_plugins 无记录时，扫 `~/.claude/plugins/cache/lingmiaoai/aib/*/skills`，按版本号降序取最新存在者，`source="fallback-latest"`。
4. 都找不到返回 Err。

### 前端 `SkillsPanel.tsx` 改造
- 挂载时调 `detect_aib_skills_path`，把探测到的路径展示在「智能定位结果」区（路径 + 版本 + 是否存在）。
- 按钮「使用此目录」→ 调现有 `set_skill_hub_path(detected.path)` 锁定。
- 保留「手动选择」与「重置」作为兜底（不破坏现有能力）。
- 当前已锁定路径若与探测路径不一致（aib 升级导致版本目录变化），提示「检测到新版本目录，可一键切换」。

> 设计取舍：不自动静默锁定，遵循用户「定位后让用户确认」要求。

---

## 7. 需求 4：环境初始化详情页（master-detail）

### 交互模型
`LingmiaoInitPanel` 改为两级：
- **列表级**：6 个步骤行（Git 清理 / npm 全局包 / 插件市场 / agent-browser / RTK / LSP），每行显示名称 + 状态点 + 「查看详情 ›」。**移除行内「执行」直接触发**，保留顶部「一键全跑」（全跑前可选保留二次确认）。
- **详情级**：点某步骤进入该步骤详情页，展示：
  - 步骤说明（做什么、为什么）
  - 将执行的**子项清单**（如 npm 步骤列出 `@anthropic-ai/claude-code`、`@openai/codex`、`happy`、`acemcp-node` 4 个包及对应 `npm install/update -g` 命令）
  - 将运行的 shell 命令原文（只读展示）
  - 「执行」按钮 + 实时进度日志
  - 「‹ 返回」回列表级

### 数据来源
步骤子项细节需后端暴露（前端不应硬编码与后端不同步的清单）。新增命令：
```rust
pub fn lingmiao_init_step_detail(step: String) -> Result<StepDetail, String>
pub struct StepDetail {
    pub key: String,
    pub label: String,
    pub description: String,
    pub items: Vec<StepItem>,   // { name, command }
}
```
- `npm`：来自 `NPM_PACKAGES`，command 经 `resolve_npm_cmd` 预览（但预览不实际执行 npm list，改为静态展示 `install/update -g <pkg>` 两种可能，避免详情页打开就触发子进程）。
- `market`：来自 `MARKETPLACES` + `INSTALL_PLUGINS` + `DISABLE_PLUGINS`。
- `git`/`browser`/`rtk`/`lsp`：静态命令文本。

> 取舍：详情页**只读展示**命令，打开详情页不跑任何子进程（避免副作用）；只有点「执行」才 invoke 对应命令，沿用现有 `lingmiao_init_*` 命令不变。

### 前端结构
- `lingmiao-init/InitStepList.tsx`：列表级。
- `lingmiao-init/InitStepDetail.tsx`：详情级。
- `LingmiaoInitPanel.tsx`：持 `selectedStep` 状态做 master-detail 切换 + 进度事件监听（沿用 `lingmiao-init-progress` / `lingmiao-market-progress`）。

---

## 8. 需求 5：插件市场状态管理

### 后端新增命令 `lingmiao_plugin_status() -> Result<MarketplaceStatus, String>`
读文件合成（spawn_blocking，不依赖 native binary）：
```rust
pub struct MarketplaceStatus {
    pub marketplaces: Vec<MarketInfo>,   // { name, url, known }
    pub plugins: Vec<PluginInfo>,
}
pub struct PluginInfo {
    pub name: String,          // "aib@lingmiaoai"
    pub installed: bool,
    pub enabled: bool,         // 来自 settings.json enabledPlugins
    pub version: String,       // 来自 installed_plugins.json
    pub last_updated: String,
    pub is_default: bool,      // 是否在 INSTALL_PLUGINS 清单内
}
```
- 已安装 + 版本：`installed_plugins.json`
- 启用态：`~/.claude/settings.json` 的 `enabledPlugins[name]`
- 市场：`known_marketplaces.json` 与 `MARKETPLACES` 常量对照
- 解析失败的单个文件降级为"未知"，不整体报错。

### 前端 `LingmiaoMarketplacePanel.tsx` 改造
- 表格/卡片列出每个插件：名称、版本、状态徽章（已启用绿 / 已禁用灰 / 未安装），行内操作按钮：
  - 未安装 → 「安装」（`lingmiao_plugin_action {install}`）
  - 已禁用 → 「启用」（`{enable}`）
  - 已启用 → 「禁用」（`{disable}`）
  - 不提供插件级「更新」按钮：claude 无单插件 update 子命令，插件更新统一通过其所属市场的「更新此市场」完成（更新市场源后重装/刷新插件）。
- 市场区：列出市场 + 「更新此市场」（`claude plugin marketplace update <name>`，需后端新增 `lingmiao_marketplace_update(name)` 单项命令）。这是用户需求中「可以单独更新」的落点。
- 保留「更新全部市场 + 同步插件」（`lingmiao_sync_marketplaces`）作为一键入口。
- 操作完成后重新调 `lingmiao_plugin_status` 刷新。

### 后端补充命令
- `lingmiao_marketplace_update(name: String)`：单市场更新，名称白名单校验（复用 `is_valid_plugin_name` 同款规则）。

---

## 9. 受影响文件清单

### 前端
| 文件 | 操作 |
|------|------|
| `src/components/app-settings/types.ts` | NavKey 增删 |
| `src/components/AppSettingsDialog.tsx` | NAV_ITEMS 调整、渲染分支改名 |
| `src/components/app-settings/LingmiaoSettingsPanel.tsx` | 新建（取代 LingmiaoAccountPanel） |
| `src/components/app-settings/LingmiaoAccountPanel.tsx` | 删除 |
| `src/components/app-settings/SkillsPanel.tsx` | 改造：智能定位 |
| `src/components/app-settings/LingmiaoInitPanel.tsx` | 改造：master-detail |
| `src/components/app-settings/lingmiao-init/InitStepList.tsx` | 新建 |
| `src/components/app-settings/lingmiao-init/InitStepDetail.tsx` | 新建 |
| `src/components/app-settings/LingmiaoMarketplacePanel.tsx` | 改造：状态 + 单项操作 |
| `src/components/app-settings/lingmiao-market/PluginRow.tsx` | 新建（行组件，memo 化） |
| `src/i18n.tsx` | 新增 `appSettings.lingmiao.settings` 等键 |
| `src/styles/dialogs*` | 新增灵妙面板样式（禁行内 style，遵循 CSS-in-JS 模块） |
| `src/types.ts` | 新增 DetectedSkillsPath / MarketplaceStatus / PluginInfo / StepDetail 接口 |

### 后端
| 文件 | 操作 |
|------|------|
| `src-tauri/src/common_config.rs` | LingmiaoCredentials 增 git_token；新增 save_lingmiao_git_token |
| `src-tauri/src/lingmiao_apply.rs` | merge_claude_settings 删 permissions；测试反转 |
| `src-tauri/src/lingmiao_init.rs` | 新增 lingmiao_init_step_detail / lingmiao_plugin_status / lingmiao_marketplace_update；sync_marketplaces_inner 注入 git_token（私有源）+ 日志脱敏 |
| `src-tauri/src/skills.rs` | 新增 detect_aib_skills_path |
| `src-tauri/src/lib.rs` | 注册 4 个新命令 |

---

## 10. 测试计划

### 后端单元测试
- `merge_claude_settings`：断言 permissions 被删、hooks/user-env/model 保留（反转后的 `test_merge_removes_permissions`）。
- `detect_aib_skills_path`：构造临时 installed_plugins.json，断言路径拼接正确；兜底扫描按版本降序取最新。
- `lingmiao_plugin_status`：构造临时 installed_plugins.json + settings.json，断言 installed/enabled/version 合成正确；单文件缺失降级不 panic。
- git_token 注入：断言私有源 URL 改写正确、公开源不变、emit detail 中 token 被脱敏。
- `lingmiao_marketplace_update` 名称白名单：非法名（含 `;`、前导 `-`、空）被拒。

### 前端
- 现有 Vitest 范围内补：SkillsPanel 智能定位渲染、MarketplacePanel 状态徽章映射、InitStep master-detail 切换。
- 真浏览器验证（agent-browser）留待 QA 阶段（gstack-qa）。

### 手动验证
- 灵妙设置保存 GIT-TOKEN 后 lingmiao.json 落盘正确。
- 应用灵妙配置后 ~/.claude/settings.json 的 permissions 被移除、其它字段完好。

---

## 11. 风险与回退

- **permissions 删除影响面**：用户原有 permissions 配置会在应用灵妙配置时丢失。属预期行为（用户明确要求），但需在灵妙设置「验证并拉取/应用」附近加一行说明文字提示。
- **git_token 命令行泄露**：日志脱敏缓解；不写 git 全局配置降低残留。
- **claude 状态文件 schema 漂移**：读文件方案依赖 claude 内部 schema，若 claude 大版本改格式需同步调整 `lingmiao_plugin_status`；降级策略（单文件失败→未知）避免崩溃。
- **技能库目录随 aib 升级变化**：detect 命令每次重新探测，UI 提示可切换，不会锁死旧版本。
- 所有改动局部可回退（git revert 单 commit）。

---

## 12. 实施顺序建议（交付计划阶段细化）

1. 后端数据层：common_config（git_token）+ lingmiao_apply（permissions）+ 测试。
2. 后端命令层：detect_aib_skills_path + lingmiao_plugin_status + step_detail + marketplace_update + lib.rs 注册 + 测试。
3. 前端导航 + 灵妙设置面板（分区块 + GIT-TOKEN）。
4. 前端技能库智能定位。
5. 前端环境初始化 master-detail。
6. 前端插件市场状态管理。
7. i18n + 样式收尾 + 全量 build/lint/test。
