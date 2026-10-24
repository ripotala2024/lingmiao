# nezha 命名残留清理 — 设计文档

- 日期：2026-10-24
- 状态：待实现
- 关联记忆：`lingmiao-rename-from-nezha`
- 前序工作：`docs/superpowers/specs/2026-06-10-nezha-to-lingmiao-rename-design.md`（上一轮改名，未清理干净）

## 1. 意图与动机

项目已改名「灵妙」(lingmiao)：`tauri.conf.json` 的 `productName` 是「灵妙」、`mainBinaryName` 是 `lingmiao`、`package.json` 的 `name` 是 `lingmiao`、运行时数据目录是 `~/.lingmiao/`。

但 2026-06-10 那轮改名没扫干净，残留散落在 95 个文件里。本设计把剩余的 nezha 命名清理掉。

**清理过程中发现一个真 bug**（见 §4.1），它比命名本身重要。

### 残留分布（2026-10-24 统计）

| 区域 | 文件数 |
|---|---|
| `src/` | 24 |
| `src-tauri/src/` | 15 |
| `docs/` | 46 |
| 根目录 | 5（`package.json`、`AGENTS.md`、`CHANGELOG.md`、`README.md`、`README_EN.md`） |

## 2. 目标 / 非目标 / 反目标

### 目标

- 用户可见文案里不再出现 Nezha
- 代码标识符（函数名、变量名、常量名）统一为 lingmiao 命名
- 文档与 README 更新
- **修复 §4.1 的 hooks 目录分居 bug**

### 非目标

- 不改 `tauri.conf.json` 的 `identifier`（见 §3.1，用户已决定保留）
- 不改 git 仓库地址与 GitHub 链接（见 §3.2）
- 不动 `docs/superpowers/` 下的历史 spec 与 plan 文件名及内容——它们是历史记录，改了就失去存档价值
- 不动 `.worktrees/` 下的副本（那是工作树，会随分支合并自然消失）

### 反目标（即使改完也算失败）

- **让已安装用户的数据丢失或失联**。这是本次清理唯一的真实风险来源，所有决策都以此为先
- 破坏 nezha 与已注入用户全局 Claude 配置的 hook 之间的契约（见 §3.3）
- 删掉 legacy 迁移路径，导致老用户的项目配置读不到（见 §3.4）

## 3. 用户决定的设计

### 3.1 保留 `identifier = "com.hanshutx.nezha"`

用户明确选择保留。

理由：改 identifier 会让已安装用户的应用数据目录、系统通知权限、keychain 条目全部换位置，等于用户数据丢失。而 identifier 是外部看不到的字符串，保留它没有任何实际代价。

**实现时不要「顺手」改它**，也不要在 PR 里提议改。

### 3.2 数据目录与新文件一律用 `~/.lingmiao/`

运行时数据目录已经是 `~/.lingmiao/`。新增任何文件直接落这里，不要再写 `.nezha`。

（本项决策来自用户在 CloudCLI spec 讨论中的指示：「保存到 `~/.lingmiao/cloudcli.json`」。）

## 4. 必须分类处理的残留（同一个字符串，不同性质）

这是本设计的核心：`nezha` 这个词在代码里有五种不同性质，**不能统一 sed 替换**。

### 4.1 【Bug】hooks 目录分居 — 必须修

`src-tauri/src/hooks.rs:80`：

```rust
Ok(home_dir()?.join(".nezha").join("hooks"))
```

而 `src-tauri/src/storage.rs:108` 的 `nezha_dir()`（函数名虽叫 nezha，实际返回 `~/.lingmiao`）是 `app_settings.rs` 等模块用的目录。

**结果：hooks 落在 `~/.nezha/hooks`，settings 落在 `~/.lingmiao/settings.json`，两者分居。** 实测用户机器上 `~/.nezha/` 与 `~/.lingmiao/` 都真实存在且都有 `hooks` 子目录与 `events` 子目录。

这是上一轮改名的漏改，不是命名风格问题。

修复要求：
- 统一到 `~/.lingmiao/hooks`
- **必须写迁移**：启动时若 `~/.nezha/hooks` 存在而 `~/.lingmiao/hooks` 不存在（或内容更旧），搬过去
- 同样检查 `~/.nezha/events`（`event_watcher.rs` 相关）是否有同样问题
- 迁移后的旧目录保留还是删除，由实现者决定，但不能静默删用户数据

> 实现者注意：这个 bug 意味着某些 hook 功能可能一直在用旧目录。修之前先确认当前哪条路径是实际生效的，别把正在用的目录搬空。

### 4.2 【契约】环境变量与标记字段 — 需评估后再动

- `src-tauri/src/nezha-hook.mjs:9,10,39`：`NEZHA_TASK_ID` / `NEZHA_EVENT_DIR` / `NEZHA_AGENT`
- `src-tauri/src/hooks.rs:36`：`const NEZHA_MARKER_FIELD: &str = "_nezha_managed"`

这些是**已注入到用户全局 Claude/Codex 配置里的 hook 与应用之间的契约**。`_nezha_managed` 标记字段用于识别「这条 hook 是我注入的」（`hooks.rs:245` 读它来判断）。

直接改名会导致：
- 已注入的 hook 配置里的标记字段不匹配 → 应用认不出自己注入的 hook → 可能重复注入或无法清理
- 环境变量名不匹配 → hook 脚本收不到 task id → 任务状态回传断掉

处理方式（实现者选择其一，并在 PR 说明）：
- **保守**：保留这些标识符不动，只在注释里说明历史原因。代价是代码里留下 nezha 字样
- **彻底**：改名 + 在 `regenerate_claude_settings` 里同时识别新旧两种标记字段，并在注入时写新字段。需要一个过渡期兼容逻辑

> 倾向保守。这些是外部不可见的内部契约，改名收益低、风险实在。

### 4.3 【Legacy 迁移路径】必须保留

`src-tauri/src/config.rs:97`、`:239`、`:245`、`:257`、`:259`：

```rust
let legacy = Path::new(project_path).join(".nezha");
```

这是**项目级配置目录**（`.nezha/config.toml` → `.lingmiao/config.toml`）的迁移逻辑，已有配套测试。老用户的项目目录里可能还有 `.nezha/`，删掉这段他们的配置就读不到了。

**保留不动。** 相关测试同样保留。

### 4.4 【内部标识符】可安全改名

- `src-tauri/src/storage.rs:108`：`pub(crate) fn nezha_dir()` → 改成 `lingmiao_dir()`（它返回的本来就是 `~/.lingmiao`，函数名已经名不副实）
- `src-tauri/src/app_settings.rs:11,790,1039`：对应的 import 与调用点
- `src/i18n.tsx:161`：`appSettings.nezhaDescription` 这个 **i18n key** 本身
- `src-tauri/src/nezha-hook.mjs` 这个**文件名**（改名需同步更新引用它的 `hooks.rs`）

这些纯内部，改名无外部影响。但 §4.2 的环境变量在该文件**内部**，两者要分开判断。

### 4.5 【用户可见文案】直接改

`src/i18n.tsx` 的若干处，包括：

- `:34` `"Thanks to everyone who has contributed code to Nezha."`
- `:37` `"Thanks to the following creators for sharing and supporting Nezha."`
- `:44` hook 说明里三处 Nezha
- `:111` `"Use the newer ConPTY bundled with Nezha"`
- `:113` ConPTY 说明里两处 Nezha
- `:161` `"Desktop task manager for AI coding agents"`（这条的 **key** 含 nezha，value 不含）

注意 i18n 有多语言，改英文文案时要同步检查中文等其他语言的对应条目。

### 4.6 【文档】按价值分级

- `README.md` / `README_EN.md` / `AGENTS.md`：改。`AGENTS.md` 开头就是「Nezha 是一款面向 AI 编程智能体的桌面任务管理器」
- `CHANGELOG.md`：**历史条目不改**（那是当时的真实记录），只在新增条目里用新名
- `docs/superpowers/` 下的历史 spec/plan：**不改**，包括文件名。它们是存档
- `package.json` 的 `homepage` / `repository` / `bugs` 三个 GitHub URL：见 §5

## 5. 留给实现者的判断

- `package.json` 里三个指向 `github.com/hanshuaikang/nezha` 的 URL：仓库实际是否已改名？若 GitHub 仓库名还是 nezha，这三个 URL 必须保持现状（改了就是坏链）。实现时先确认远端仓库名，再决定
- §4.2 选保守还是彻底
- §4.1 迁移后旧目录是否删除
- i18n key 改名的批次划分（一次全改还是分模块）
- 各文档的具体措辞

## 6. 验证方式

- `pnpm build`（tsc 类型检查 + Vite 打包）
- `pnpm lint`
- `pnpm test`
- `cargo +stable` 构建（记忆 `nezha-cargo-stable-toolchain`：默认 nightly 会因 pathfinder_simd 报错）
- **重点验证 §4.1**：
  - 全新环境启动 → hooks 落在 `~/.lingmiao/hooks`
  - 模拟老用户（只有 `~/.nezha/hooks`）启动 → 迁移发生，功能不中断
  - 两个目录都有 → 不丢数据、不重复注入
- **验证 §4.3 未被破坏**：项目目录里只有 `.nezha/config.toml` 时，配置仍能读到
- 回归检查：hook 事件回传是否正常（任务状态变更仍能到达前端）
- 清理后全库搜索 `nezha`，剩余命中应当只有：identifier、legacy 迁移路径、§4.2 契约标识符（若选保守）、CHANGELOG 历史条目、`docs/superpowers/` 存档。每一处都应有注释或文档说明为何保留
- UI 文案改动需按 `AGENTS.md` 要求提供截图（设置页的致谢、hook 说明、ConPTY 开关等受影响位置）
