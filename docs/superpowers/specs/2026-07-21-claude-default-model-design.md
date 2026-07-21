# Claude Code 默认模型选择

## 背景

Claude Code 设置面板现有一个「启用 1M 长上下文（opus[1m]）」布尔开关，控制
「一键应用灵妙配置」时写入 `~/.claude/settings.json` 的 `model` 字段：开关关闭写
`opus`，开启写 `opus[1m]`。

现需引入第二个模型 `gpt-5.6-sol`，并让用户在 opus 与 gpt-5.6-sol 之间选择默认
模型。两个模型都固定走 1M 长上下文，因此实际写入的 model 字符串分别为
`opus[1m]` 与 `gpt-5.6-sol[1m]`。原来的 1M 布尔开关被这个二选一选择器取代。

## 需求与约束

- 移除现有「启用 1M 长上下文」布尔开关。
- 新增「默认模型」二选一选择器：`opus` / `gpt-5.6-sol`，默认 `opus`。
- 两个模型都自带 `[1m]` 后缀（`opus[1m]`、`gpt-5.6-sol[1m]`），后缀由后端统一拼接。
- 两个模型走同一个灵妙 anthropic 兼容网关（同 `ANTHROPIC_BASE_URL`、同 API key），
  仅 `model` 字符串不同。渠道选择与 env 注入逻辑保持不变。
- 不做数据迁移：旧的 `claude_long_context_1m` 字段直接弃用；老配置文件缺新字段时
  回落默认值 `opus`。

## 存值约定

新字段 `claude_default_model` 存**模型基名**（`"opus"` / `"gpt-5.6-sol"`），**不含**
`[1m]` 后缀。后缀在后端写入 settings.json 时拼接。这样把「用户选什么模型」（UI 关心
的基名）与「实际写入什么字符串」（后端关心的 `[1m]` 策略）分离，后缀策略集中可控。

## 架构与改动

### 1. 数据结构

**`src-tauri/src/app_settings.rs`**

移除 `claude_long_context_1m` 字段，涉及：
- struct `AppSettings` 定义（约 line 80）
- `impl Default for AppSettings`（约 line 113）
- `normalize_settings` 的逐字段拷贝（约 line 390）
- 测试模块里构造 `AppSettings` 处（约 line 418）

新增字段与默认值函数：

```rust
#[serde(default = "default_claude_model")]
pub claude_default_model: String,   // "opus" | "gpt-5.6-sol"，默认 "opus"

fn default_claude_model() -> String {
    "opus".to_string()
}
```

- `#[serde(default = ...)]` 保证老配置文件缺此字段时回落 `"opus"`。
- serde 默认忽略未知字段，老配置里残留的 `claude_long_context_1m` key 不会报错。
- `Default::default` 与 `normalize_settings` 同步加入 `claude_default_model`。

**`src/components/app-settings/types.ts`**

前端 `AppSettings` 接口镜像同步：移除 `claude_long_context_1m: boolean`，加
`claude_default_model: string`；默认值对象同步（`claude_default_model: "opus"`）。

### 2. 写入逻辑（后端拼接 [1m]）

**`src-tauri/src/lingmiao_apply.rs`**

移除 `MODEL_1M` 常量，保留 `DEFAULT_MODEL`，新增白名单与拼接辅助：

```rust
const DEFAULT_MODEL: &str = "opus";
/// 允许的模型基名白名单。非法/缺失值回落 DEFAULT_MODEL，避免脏值写入 settings.json。
const ALLOWED_MODELS: &[&str] = &["opus", "gpt-5.6-sol"];

/// 基名 → 带 [1m] 后缀的完整 model 字符串。两个模型当前都走 1M 长上下文。
fn resolve_model(base: &str) -> String {
    let base = if ALLOWED_MODELS.contains(&base) { base } else { DEFAULT_MODEL };
    format!("{base}[1m]")
}
```

`write_claude_config` 内的取值逻辑改为：

```rust
let base = crate::app_settings::load_settings_internal().claude_default_model;
let model = resolve_model(&base);
```

- 白名单校验防止前端传入或配置被手改成非法值时把脏字符串写进 settings.json；
  非法回落 `opus[1m]`。
- `merge_claude_settings(existing, &lm_env, &model)` 签名不变，仍收完整 model 字符串。
- env / 渠道选择逻辑完全不动。

**结果**：选 opus 写 `"opus[1m]"`，选 gpt-5.6-sol 写 `"gpt-5.6-sol[1m]"`。

### 3. UI（AgentConfigPanel）

**`src/components/app-settings/AgentConfigPanel.tsx`**

移除现有「启用 1M 长上下文（opus[1m]）」checkbox 行（约 line 361-370）及其
`longContext1m` state（line 68）、`toggleLongContext1m` 函数（line 195-207）。

新增「默认模型」选择器，放在原 1M 开关的位置（Fable5 开关之上，保持视觉层级）。
复用现有 Fable5 append/replace 单选组的 radio 视觉，保持面板一致性：

```
默认模型
  ● Opus        ○ GPT-5.6-sol
  两者均启用 1M 长上下文
```

- 选项显示模型名 `Opus` / `GPT-5.6-sol`，下方一行灰字副标题「两者均启用 1M 长上下文」。
- state：`const [defaultModel, setDefaultModel] = useState("opus")`。
- 初值加载：并入现有 `agentKey === "claude"` 的 useEffect（line 81-90），读
  `settings.claude_default_model`。
- 切换：新增 `changeDefaultModel(model)`，照搬 `changeFable5Mode`（line 223-235）的
  乐观更新 + 失败回滚 + toast 模式：
  `load_app_settings` → `save_app_settings({ ...current, claude_default_model: model })`。
- 两个选项存值 `"opus"` / `"gpt-5.6-sol"`。

**`src/i18n.tsx`**（en + zh 两份）

- 新增：默认模型标题（"默认模型" / "Default model"）、两个选项 label、副标题
  「两者均启用 1M 长上下文」/「Both use 1M long context」。
- 移除已废弃的 1M 长上下文相关文案 key（若有独立 key）。

### 4. 测试

**`src-tauri/src/lingmiao_apply.rs` 测试模块**
- 现有测试（约 line 248-249）用写死的 `"opus[1m]"`，适配新 `resolve_model`。
- `resolve_model("opus")` → `"opus[1m]"`
- `resolve_model("gpt-5.6-sol")` → `"gpt-5.6-sol[1m]"`
- `resolve_model("非法值")` → 回落 `"opus[1m]"`（白名单校验）
- `merge_claude_settings` 用 `gpt-5.6-sol[1m]` 验证 `model` 字段正确写入。

**`src-tauri/src/app_settings.rs` 测试**
- 约 line 418 构造 `AppSettings` 处删 `claude_long_context_1m: false`，加
  `claude_default_model: "opus".into()`。

**前端**
- AgentConfigPanel 无现成单测，跟随现有惯例（面板类组件靠手测/e2e），不新增单测。

## 改动清单

| 文件 | 改动 |
|------|------|
| `src-tauri/src/app_settings.rs` | 删 `claude_long_context_1m`（4 处），加 `claude_default_model` + `default_claude_model()` |
| `src-tauri/src/lingmiao_apply.rs` | 删 `MODEL_1M`，加 `ALLOWED_MODELS` + `resolve_model()`，改 `write_claude_config` 取值；适配测试 |
| `src/components/app-settings/AgentConfigPanel.tsx` | 删 1M checkbox + 相关 state/fn，加模型 radio 组 + `changeDefaultModel` |
| `src/components/app-settings/types.ts` | AppSettings 镜像同步 |
| `src/i18n.tsx` | en+zh：加默认模型文案，删废弃 1M key |

## 非目标

- 不改渠道选择 / env 注入逻辑（同网关只换 model）。
- 不做 `claude_long_context_1m` 旧值迁移。
- 不新增前端单测。
- 不引入「某模型不带 1m」的配置能力（当前两个模型都强制 1m）。
