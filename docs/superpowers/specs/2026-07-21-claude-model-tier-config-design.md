# Claude Code 三档模型配置

## 背景与需求

扩展 Claude Code 设置面板，支持配置三档模型（Opus/Sonnet/Haiku）并分别写入
`~/.claude/settings.json`。用户可为每档选择预设模型或手动输入自定义模型 ID，
Opus 和 Sonnet 档各带独立的 1M 长上下文开关。

替代并扩展了旧的单一 `claude_long_context_1m` bool 字段（原 spec
`2026-07-21-claude-default-model-design.md` 内容已被本 spec 取代，不再实施）。

## 三档模型说明

| 档位 | settings.json 写入路径 | 预设选项 | 默认值 | 1M开关 |
|------|----------------------|---------|--------|--------|
| Opus | 顶层 `model` 字段 | opus / claude-fable-5 / gpt-5.6-sol | `"opus"` | ✓ |
| Sonnet | `env.ANTHROPIC_DEFAULT_SONNET_MODEL` | gpt-5.6-terra / grok-4.5 | `"claude-sonnet-5"` | ✓ |
| Haiku | `env.ANTHROPIC_DEFAULT_HAIKU_MODEL` | gpt-5.6-luna / grok-4.5 | `"claude-haiku-4-5"` | ✗ |

## settings.json 最终结构示例

```json
{
  "model": "opus[1m]",
  "env": {
    "ANTHROPIC_BASE_URL": "...",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "gpt-5.6-terra[1m]",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "gpt-5.6-luna",
    "..."
  }
}
```

- Opus 写顶层 `model` 字段（现有机制不变）
- Sonnet/Haiku 写 `env` 块内的对应 env var（`merge_claude_settings` 处理）
- 每次 apply 无条件全量覆盖三个字段

## 存值约定

AppSettings 每档存**最终写入的 model 字符串**（可以是预设基名或自定义输入值，
不含 `[1m]` 后缀；后缀由后端按 1M 开关拼接）。

UI 加载时：若存值匹配某预设 → 选中对应 radio；否则 → 填入自定义输入框并禁用 radio。

## 数据结构

### `src-tauri/src/app_settings.rs`

移除旧字段：`claude_long_context_1m`（已弃用）

新增 5 个字段：

```rust
/// Opus 档模型基名或自定义 ID，默认 "opus"
#[serde(default = "default_claude_opus_model")]
pub claude_default_model: String,

/// Opus 档 1M 长上下文开关，默认 false
#[serde(default)]
pub claude_long_context_1m: bool,

/// Sonnet 档模型基名或自定义 ID，默认 "claude-sonnet-5"
#[serde(default = "default_claude_sonnet_model")]
pub claude_sonnet_model: String,

/// Sonnet 档 1M 长上下文开关，默认 false
#[serde(default)]
pub claude_sonnet_1m: bool,

/// Haiku 档模型基名或自定义 ID，默认 "claude-haiku-4-5"
#[serde(default = "default_claude_haiku_model")]
pub claude_haiku_model: String,
```

默认值函数：

```rust
fn default_claude_opus_model()   -> String { "opus".to_string() }
fn default_claude_sonnet_model() -> String { "claude-sonnet-5".to_string() }
fn default_claude_haiku_model()  -> String { "claude-haiku-4-5".to_string() }
```

- 所有 5 个字段同步加入 `Default::default` 和 `normalize_settings`
- `normalize_settings` 中 `claude_default_model` 做白名单校验（见下方）；
  sonnet/haiku 直接透传（允许任意字符串，由 UI 的模型可用性检测把关）

### `src/components/app-settings/types.ts`

`AppSettings` 接口同步：
- 移除 `claude_long_context_1m: boolean`（已不再单独存在）
- 新增：
  ```ts
  claude_default_model: string;   // 默认 "opus"
  claude_long_context_1m: boolean; // 保留，默认 false
  claude_sonnet_model: string;    // 默认 "claude-sonnet-5"
  claude_sonnet_1m: boolean;      // 默认 false
  claude_haiku_model: string;     // 默认 "claude-haiku-4-5"
  ```
- `DEFAULT_APP_SETTINGS` 默认值对象同步

## 后端写入逻辑

### `src-tauri/src/lingmiao_apply.rs`

**常量与白名单**

```rust
const DEFAULT_MODEL: &str = "opus";
const ALLOWED_OPUS_MODELS:   &[&str] = &["opus", "claude-fable-5", "gpt-5.6-sol"];
const ALLOWED_SONNET_MODELS: &[&str] = &["gpt-5.6-terra", "grok-4.5"];
const ALLOWED_HAIKU_MODELS:  &[&str] = &["gpt-5.6-luna", "grok-4.5"];

/// 拼接 [1m] 后缀。base 不在白名单时回落 fallback。
fn resolve_model(base: &str, allowed: &[&str], fallback: &str, use_1m: bool) -> String {
    let b = if allowed.contains(&base) || !base.is_empty() { base } else { fallback };
    if use_1m { format!("{b}[1m]") } else { b.to_string() }
}
```

注意：自定义输入（不在白名单但非空）直接使用，不触发回落。只有空字符串时才用 fallback。

**`write_claude_config` 改动**

```rust
let settings = crate::app_settings::load_settings_internal();

// Opus：顶层 model 字段
let opus_model = resolve_model(
    &settings.claude_default_model,
    ALLOWED_OPUS_MODELS,
    DEFAULT_MODEL,
    settings.claude_long_context_1m,
);

// Sonnet：env 变量
let sonnet_model = resolve_model(
    &settings.claude_sonnet_model,
    ALLOWED_SONNET_MODELS,
    "claude-sonnet-5",
    settings.claude_sonnet_1m,
);

// Haiku：env 变量（无 1M）
let haiku_model = resolve_model(
    &settings.claude_haiku_model,
    ALLOWED_HAIKU_MODELS,
    "claude-haiku-4-5",
    false,
);
```

**`merge_claude_settings` 改动**

函数签名扩展（或新增参数），在合并 env 时注入：

```rust
lm_env.insert("ANTHROPIC_DEFAULT_SONNET_MODEL".into(), Value::String(sonnet_model));
lm_env.insert("ANTHROPIC_DEFAULT_HAIKU_MODEL".into(),  Value::String(haiku_model));
```

以及调用 `merge_claude_settings(existing, &lm_env, &opus_model)` 传入 opus_model。

### 新增 Tauri 命令：`check_model_available`

**`src-tauri/src/app_settings.rs`（或 `lingmiao_apply.rs`）**

```rust
/// 调用灵妙网关 GET /v1/models，检查指定 model_id 是否在列表中。
/// 返回 Ok(true) = 可用，Ok(false) = 不在列表，Err = 请求失败。
#[tauri::command]
pub async fn check_model_available(model_id: String) -> Result<bool, String> {
    let settings = load_settings_internal();
    let base_url = /* 从 settings.json env.ANTHROPIC_BASE_URL 或默认值读取 */;
    let api_key  = /* 从 credentials 读取 */;

    let resp = reqwest::Client::new()
        .get(format!("{base_url}/v1/models"))
        .header("x-api-key", &api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let found = body["data"]
        .as_array()
        .map(|arr| arr.iter().any(|m| m["id"].as_str() == Some(&model_id)))
        .unwrap_or(false);

    Ok(found)
}
```

在 `lib.rs::invoke_handler!` 注册 `check_model_available`。

> **注意**：`reqwest` 已在依赖项中（`common_config.rs` 等已使用）。

## UI 设计

### `src/components/app-settings/AgentConfigPanel.tsx`

**移除**：旧 1M checkbox 行（line 361-370）及 `toggleLongContext1m` 函数。

**新增**：「模型配置」区块，位于 Fable5 开关之上（与原 1M 开关相同位置），
包含三排，每排**紧凑单行**布局：

```
默认模型配置

Opus   ● Opus  ○ Claude Fable 5  ○ GPT-5.6-Sol  [_______][✓]  ☑ 1M
Sonnet ● GPT-5.6-Terra  ○ Grok-4.5              [_______]     ☑ 1M
Haiku  ● GPT-5.6-Luna   ○ Grok-4.5              [_______]
```

- radio + 自定义输入框 + （可选）1M checkbox 均在同一行
- 自定义输入框有值时：radio 禁用（灰色）；输入框失焦触发 `check_model_available`，
  显示 ✓（绿）/ ✗（红）+ tooltip（"模型可用" / "未在网关模型列表中"）
- 自定义输入框清空时：radio 恢复可用，使用上次选中的 radio 值

**State（新增）：**

```ts
const [opusModel, setOpusModel] = useState("opus");
const [opusCustom, setOpusCustom] = useState("");
const [opusCustomStatus, setOpusCustomStatus] = useState<"idle"|"checking"|"ok"|"error">("idle");
const [opus1m, setOpus1m] = useState(false);

const [sonnetModel, setSonnetModel] = useState("claude-sonnet-5");
const [sonnetCustom, setSonnetCustom] = useState("");
const [sonnetCustomStatus, setSonnetCustomStatus] = useState<"idle"|"checking"|"ok"|"error">("idle");
const [sonnet1m, setSonnet1m] = useState(false);

const [haikuModel, setHaikuModel] = useState("claude-haiku-4-5");
const [haikuCustom, setHaikuCustom] = useState("");
const [haikuCustomStatus, setHaikuCustomStatus] = useState<"idle"|"checking"|"ok"|"error">("idle");
```

加载时（useEffect）：从 `settings.claude_default_model` 判断是否为预设，分配给
radio state 或 custom state。sonnet/haiku 同理。

**保存逻辑：**

各控件变更时调 `save_app_settings`，写入 `claude_default_model`（取 custom 或 radio 值）、
`claude_long_context_1m`、`claude_sonnet_model`、`claude_sonnet_1m`、`claude_haiku_model`。
自定义验证失败（status=error）时仍允许保存，但 toast 提示"该模型未在网关列表中，
apply 后可能失败"。

### `src/i18n.tsx`

en + zh 各新增：
- 区块标题「默认模型配置」/ "Default Model Config"
- 三档标题 Opus / Sonnet / Haiku（直接用英文，无需翻译）
- 自定义输入 placeholder「自定义模型 ID」/ "Custom model ID"
- 1M 开关 label「启用 1M 长上下文」/ "Enable 1M context"
- 校验状态文案：「模型可用」/ "Model available"、「未在网关模型列表中」/ "Not in gateway model list"、「检测中…」/ "Checking…"

移除已弃用的旧 1M 相关 key（若有独立 key）。

## 改动清单

| 文件 | 改动 |
|------|------|
| `src-tauri/src/app_settings.rs` | 删 `claude_long_context_1m`旧单体用法；加 5 字段 + 3 默认函数 + `check_model_available` 命令 |
| `src-tauri/src/lingmiao_apply.rs` | 新增 `resolve_model`；`write_claude_config` 写3档；`merge_claude_settings` 注入 sonnet/haiku env |
| `src-tauri/src/lib.rs` | 注册 `check_model_available` |
| `src/components/app-settings/AgentConfigPanel.tsx` | 删旧 1M 行，加三档模型配置 UI |
| `src/components/app-settings/types.ts` | AppSettings 接口 + 默认值对象同步 |
| `src/i18n.tsx` | en+zh 新增文案，删废弃 key |

## 测试

**Rust 单测（`lingmiao_apply.rs`）：**
- `resolve_model("opus", ALLOWED_OPUS_MODELS, "opus", true)` → `"opus[1m]"`
- `resolve_model("gpt-5.6-sol", ALLOWED_OPUS_MODELS, "opus", false)` → `"gpt-5.6-sol"`
- `resolve_model("my-custom", ALLOWED_OPUS_MODELS, "opus", true)` → `"my-custom[1m]"`（自定义不回落）
- `resolve_model("", ALLOWED_OPUS_MODELS, "opus", false)` → `"opus"`（空字符串回落）
- `merge_claude_settings` 验证 `env.ANTHROPIC_DEFAULT_SONNET_MODEL` 和
  `env.ANTHROPIC_DEFAULT_HAIKU_MODEL` 正确写入

**app_settings 测试**：构造 `AppSettings` 处同步加入新字段。

## 非目标

- 不配置 `ANTHROPIC_DEFAULT_FABLE_MODEL`（Fable5 档通过 model 别名覆盖）
- 不配置 `ANTHROPIC_DEFAULT_OPUS_MODEL`（opus 已通过顶层 `model` 字段控制）
- 不新增前端单测（面板类组件靠手测）
- 不做旧 settings.json 迁移（serde default 自动回落）
