# 灵妙体系功能调整 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 调整灵妙体系应用设置：灵妙设置分区块+GIT-TOKEN、应用配置去除 permissions、技能库智能定位、环境初始化详情页、插件市场状态管理。

**Architecture:** 后端按模块新增/改造 Tauri 命令（common_config / lingmiao_apply / lingmiao_init / skills），读 claude 状态文件合成插件状态、写操作仍走 `claude plugin` 子命令；前端在 `AppSettingsDialog` 灵妙分类下重组 4 个面板（灵妙设置 / 技能库 / 环境初始化 master-detail / 插件市场状态），状态从 `App.tsx` 无关，均为面板内自治。

**Tech Stack:** Rust + Tauri 2（spawn_blocking、parking_lot）· React 19 + TypeScript（CSS-in-JS 模块、Radix）· Vitest · cargo test（须 `+stable`）

**Spec:** `docs/superpowers/specs/2026-06-10-lingmiao-settings-redesign-design.md`

**实施顺序：** 后端数据层 → 后端命令层 → 前端导航+灵妙设置 → 技能库 → 环境初始化 → 插件市场 → i18n/样式收尾。

---

### Task 1: 后端 — LingmiaoCredentials 增 git_token + 保存命令

**Files:**
- Modify: `src-tauri/src/common_config.rs:24-30`（结构体）、`:79-90`（save 命令区）
- Modify: `src-tauri/src/lib.rs`（注册新命令）

- [ ] **Step 1: 写失败测试**

在 `common_config.rs` 的 `#[cfg(test)] mod tests` 内追加：

```rust
#[test]
fn test_credentials_git_token_default_and_roundtrip() {
    // 旧 JSON（无 git_token）反序列化应得空串，不报错
    let old: LingmiaoCredentials =
        serde_json::from_str(r#"{"api_key":"k","serial":"s"}"#).unwrap();
    assert_eq!(old.git_token, "");
    // 带 git_token 的往返
    let c = LingmiaoCredentials {
        api_key: "k".into(),
        serial: "s".into(),
        git_token: "ghp_xxx".into(),
    };
    let raw = serde_json::to_string(&c).unwrap();
    let back: LingmiaoCredentials = serde_json::from_str(&raw).unwrap();
    assert_eq!(back.git_token, "ghp_xxx");
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_credentials_git_token -- --nocapture`
Expected: 编译失败（`LingmiaoCredentials` 无 `git_token` 字段）

- [ ] **Step 3: 改结构体 + 新增保存命令**

`common_config.rs` 结构体改为：

```rust
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct LingmiaoCredentials {
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub git_token: String,
}
```

在 `load_lingmiao_credentials` 命令之后新增（保留原 `save_lingmiao_credentials` 签名不变，避免破坏现有调用）：

```rust
/// 仅更新 git_token，保留已有 api_key/serial（读改写）
#[tauri::command]
pub async fn save_lingmiao_git_token(git_token: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = nezha_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = credentials_path()?;
        let mut creds: LingmiaoCredentials = if path.exists() {
            let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            serde_json::from_str(&raw).unwrap_or_default()
        } else {
            LingmiaoCredentials::default()
        };
        creds.git_token = git_token;
        let raw = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;
        std::fs::write(path, raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 4: 注册命令**

`lib.rs` 的 invoke_handler 列表中，`save_lingmiao_credentials,` 之后加一行：

```rust
            save_lingmiao_git_token,
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_credentials_git_token`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/common_config.rs src-tauri/src/lib.rs
git commit -m "feat(backend): LingmiaoCredentials 增 git_token 字段与 save_lingmiao_git_token 命令"
```

---

### Task 2: 后端 — merge_claude_settings 去除 permissions

**Files:**
- Modify: `src-tauri/src/lingmiao_apply.rs:22-52`（函数 + 注释）、`:160-189`（测试）

- [ ] **Step 1: 反转测试**

把 `test_merge_preserves_permissions_and_user_env` 整体替换为：

```rust
    #[test]
    fn test_merge_removes_permissions_keeps_rest() {
        let existing = json!({
            "permissions": {"allow": ["Read"]},
            "env": {"USER_CUSTOM": "keep", "ANTHROPIC_BASE_URL": "old"},
            "model": "sonnet",
            "hooks": {"SessionStart": []}
        });
        let mut lm = serde_json::Map::new();
        lm.insert("ANTHROPIC_BASE_URL".into(), json!("https://api.nexus.lingmiaoai.com"));
        lm.insert("ANTHROPIC_AUTH_TOKEN".into(), json!("KEY123"));

        let out = merge_claude_settings(existing, &lm, "opus");
        // permissions 被移除
        assert!(out.get("permissions").is_none());
        // hooks 保留
        assert!(out["hooks"].is_object());
        // 用户自定义 env 保留
        assert_eq!(out["env"]["USER_CUSTOM"], "keep");
        // 灵妙 env 覆盖同名 + 新增
        assert_eq!(out["env"]["ANTHROPIC_BASE_URL"], "https://api.nexus.lingmiaoai.com");
        assert_eq!(out["env"]["ANTHROPIC_AUTH_TOKEN"], "KEY123");
        // model 覆盖
        assert_eq!(out["model"], "opus");
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_merge_removes_permissions`
Expected: FAIL（permissions 仍在）

- [ ] **Step 3: 改实现**

`merge_claude_settings` 函数头注释第 25 行改为：

```rust
/// - 其它字段（hooks/statusLine/...）：保留不动
/// - permissions：应用灵妙配置时移除（权限交由灵妙托管）
```

在 `obj.insert("model".to_string(), Value::String(model.to_string()));` 之后、`existing` 返回之前加：

```rust
    // 移除 permissions，权限交由灵妙托管
    obj.remove("permissions");
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_merge`
Expected: PASS（`test_merge_removes_permissions_keeps_rest` 与 `test_strip_model_suffix` 均通过）

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/lingmiao_apply.rs
git commit -m "feat(backend): 应用灵妙配置时移除 settings.json 的 permissions 字段"
```

---

### Task 3: 后端 — detect_aib_skills_path 智能定位

**Files:**
- Modify: `src-tauri/src/skills.rs`（新增结构体 + 命令 + 测试）
- Modify: `src-tauri/src/lib.rs`（注册）

- [ ] **Step 1: 写失败测试**

`skills.rs` 末尾新增（若无 tests mod 则创建）：

```rust
#[cfg(test)]
mod detect_tests {
    use super::*;

    #[test]
    fn test_parse_installpath_from_installed_plugins() {
        let json = serde_json::json!({
            "version": 2,
            "plugins": {
                "aib@lingmiaoai": [
                    { "scope": "user",
                      "installPath": "/tmp/cache/lingmiaoai/aib/2.4.16",
                      "version": "2.4.16" }
                ]
            }
        });
        let got = parse_aib_install_path(&json);
        assert_eq!(got.as_deref(), Some("/tmp/cache/lingmiaoai/aib/2.4.16"));
    }

    #[test]
    fn test_parse_installpath_missing() {
        let json = serde_json::json!({ "version": 2, "plugins": {} });
        assert!(parse_aib_install_path(&json).is_none());
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml parse_aib_install_path`
Expected: 编译失败（`parse_aib_install_path` 未定义）

- [ ] **Step 3: 实现纯函数 + 结构体 + 命令**

`skills.rs` 新增结构体（放在 SkillHubConfig 附近）：

```rust
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSkillsPath {
    pub path: String,
    pub plugin_version: String,
    pub exists: bool,
    pub source: String, // "installed_plugins.json" | "fallback-latest"
}
```

新增纯函数（可单测，不碰文件系统）：

```rust
/// 从 installed_plugins.json 的 Value 中取 aib@lingmiaoai 的 installPath
fn parse_aib_install_path(v: &serde_json::Value) -> Option<String> {
    v.get("plugins")?
        .get("aib@lingmiaoai")?
        .as_array()?
        .first()?
        .get("installPath")?
        .as_str()
        .map(|s| s.to_string())
}

/// 从 installPath 取版本号（路径末段）
fn version_from_install_path(p: &str) -> String {
    std::path::Path::new(p)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}
```

新增命令：

```rust
/// 智能定位 aib 插件缓存下的 skills 目录。
/// 优先 installed_plugins.json 记录的 installPath，兜底扫 cache/lingmiaoai/aib/* 取最新版本。
#[tauri::command]
pub async fn detect_aib_skills_path() -> Result<DetectedSkillsPath, String> {
    tokio::task::spawn_blocking(|| {
        let home = crate::platform::home_dir().ok_or("找不到用户目录")?;
        let plugins_dir = home.join(".claude").join("plugins");

        // 1. installed_plugins.json
        let installed = plugins_dir.join("installed_plugins.json");
        if let Ok(raw) = std::fs::read_to_string(&installed) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(ip) = parse_aib_install_path(&v) {
                    let skills = std::path::Path::new(&ip).join("skills");
                    return Ok(DetectedSkillsPath {
                        plugin_version: version_from_install_path(&ip),
                        exists: skills.is_dir(),
                        path: skills.to_string_lossy().into_owned(),
                        source: "installed_plugins.json".into(),
                    });
                }
            }
        }

        // 2. 兜底：cache/lingmiaoai/aib/<version>/skills，按目录名降序取最新存在者
        let aib_cache = plugins_dir.join("cache").join("lingmiaoai").join("aib");
        let mut versions: Vec<String> = std::fs::read_dir(&aib_cache)
            .map_err(|_| "未找到 aib 插件缓存目录".to_string())?
            .filter_map(|e| e.ok())
            .filter(|e| e.path().join("skills").is_dir())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        versions.sort();
        let latest = versions.pop().ok_or("aib 缓存下无含 skills 的版本目录")?;
        let skills = aib_cache.join(&latest).join("skills");
        Ok(DetectedSkillsPath {
            path: skills.to_string_lossy().into_owned(),
            plugin_version: latest,
            exists: true,
            source: "fallback-latest".into(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 4: 注册命令**

`lib.rs` 在 `clear_skill_hub,` 之后加：

```rust
            detect_aib_skills_path,
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml parse_aib_install_path`
Expected: PASS（2 个用例）

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/skills.rs src-tauri/src/lib.rs
git commit -m "feat(backend): detect_aib_skills_path 智能定位 aib 技能目录"
```

---

### Task 4: 后端 — lingmiao_plugin_status 读文件合成状态

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（新增结构体 + 纯函数 + 命令 + 测试）
- Modify: `src-tauri/src/lib.rs`（注册）

- [ ] **Step 1: 写失败测试**

`lingmiao_init.rs` 的 `#[cfg(test)] mod tests` 内追加：

```rust
    #[test]
    fn test_merge_plugin_status() {
        let installed = serde_json::json!({
            "plugins": {
                "aib@lingmiaoai": [{ "installPath": "/x/aib/2.4.16", "version": "2.4.16", "lastUpdated": "2026-06-04T09:25:30Z" }]
            }
        });
        let settings = serde_json::json!({
            "enabledPlugins": { "aib@lingmiaoai": true, "claude-mem@thedotmack": false }
        });
        let plugins = super::merge_plugin_status(&installed, &settings);
        let aib = plugins.iter().find(|p| p.name == "aib@lingmiaoai").unwrap();
        assert!(aib.installed && aib.enabled);
        assert_eq!(aib.version, "2.4.16");
        assert!(aib.is_default); // 在 INSTALL_PLUGINS 内
        // 已禁用但安装态由 installed_plugins 决定：claude-mem 不在 installed -> installed=false
        let mem = plugins.iter().find(|p| p.name == "claude-mem@thedotmack").unwrap();
        assert!(!mem.installed && !mem.enabled);
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_merge_plugin_status`
Expected: 编译失败（`merge_plugin_status` / `PluginInfo` 未定义）

- [ ] **Step 3: 实现结构体 + 纯函数 + 命令**

`lingmiao_init.rs` 新增结构体：

```rust
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub name: String,
    pub installed: bool,
    pub enabled: bool,
    pub version: String,
    pub last_updated: String,
    pub is_default: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MarketInfo {
    pub name: String,
    pub url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceStatus {
    pub marketplaces: Vec<MarketInfo>,
    pub plugins: Vec<PluginInfo>,
}
```

纯函数（以 INSTALL_PLUGINS 为基准全集，叠加 installed/enabled 状态）：

```rust
/// 合成插件状态：以 INSTALL_PLUGINS 为展示全集，从两份 json 读取安装/启用态。
pub(crate) fn merge_plugin_status(
    installed: &serde_json::Value,
    settings: &serde_json::Value,
) -> Vec<PluginInfo> {
    let installed_map = installed.get("plugins").and_then(|v| v.as_object());
    let enabled_map = settings.get("enabledPlugins").and_then(|v| v.as_object());
    INSTALL_PLUGINS
        .iter()
        .map(|name| {
            let entry = installed_map
                .and_then(|m| m.get(*name))
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let installed = entry.is_some();
            let version = entry
                .and_then(|e| e.get("version"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let last_updated = entry
                .and_then(|e| e.get("lastUpdated"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let enabled = enabled_map
                .and_then(|m| m.get(*name))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            PluginInfo {
                name: (*name).to_string(),
                installed,
                enabled,
                version,
                last_updated,
                is_default: true,
            }
        })
        .collect()
}
```

命令（读两份 json，单文件缺失降级为空 Value）：

```rust
#[tauri::command]
pub async fn lingmiao_plugin_status() -> Result<MarketplaceStatus, String> {
    tokio::task::spawn_blocking(|| {
        let home = crate::platform::home_dir().ok_or("找不到用户目录")?;
        let read_json = |p: std::path::PathBuf| -> serde_json::Value {
            std::fs::read_to_string(&p)
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or(serde_json::Value::Null)
        };
        let installed = read_json(home.join(".claude/plugins/installed_plugins.json"));
        let settings = read_json(home.join(".claude/settings.json"));
        let plugins = merge_plugin_status(&installed, &settings);
        let marketplaces = MARKETPLACES
            .iter()
            .map(|(name, url)| MarketInfo { name: (*name).to_string(), url: (*url).to_string() })
            .collect();
        Ok(MarketplaceStatus { marketplaces, plugins })
    })
    .await
    .map_err(|e| e.to_string())?
}
```

- [ ] **Step 4: 注册命令**

`lib.rs` 在 `lingmiao_plugin_action,` 之后加：

```rust
            lingmiao_plugin_status,
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_merge_plugin_status`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(backend): lingmiao_plugin_status 读文件合成插件/市场状态"
```

---

### Task 5: 后端 — lingmiao_marketplace_update 单市场更新 + step_detail

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs`（新增 2 命令 + 结构体 + 测试）
- Modify: `src-tauri/src/lib.rs`（注册）

- [ ] **Step 1: 写失败测试（市场名校验 + step 细节）**

`lingmiao_init.rs` tests mod 内追加：

```rust
    #[test]
    fn test_market_name_validation_reuses_plugin_rule() {
        // 复用 is_valid_plugin_name：合法市场名通过，注入字符拒绝
        assert!(super::is_valid_plugin_name("lingmiaoai"));
        assert!(!super::is_valid_plugin_name("foo; rm -rf /"));
        assert!(!super::is_valid_plugin_name("-evil"));
    }

    #[test]
    fn test_step_detail_npm_lists_packages() {
        let d = super::build_step_detail("npm").unwrap();
        assert_eq!(d.key, "npm");
        // 4 个 npm 包都在 items 内
        assert!(d.items.iter().any(|i| i.name == "@anthropic-ai/claude-code"));
        assert_eq!(d.items.len(), super::NPM_PACKAGES.len());
    }

    #[test]
    fn test_step_detail_unknown_key() {
        assert!(super::build_step_detail("nope").is_none());
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_step_detail`
Expected: 编译失败（`build_step_detail` / `StepDetail` 未定义）

- [ ] **Step 3: 实现 step_detail 结构体 + 纯函数**

`lingmiao_init.rs` 新增：

```rust
#[derive(Serialize, Clone)]
pub struct StepItem {
    pub name: String,
    pub command: String,
}

#[derive(Serialize, Clone)]
pub struct StepDetail {
    pub key: String,
    pub label: String,
    pub description: String,
    pub items: Vec<StepItem>,
}

/// 构造步骤详情（只读预览，不执行任何子进程）。未知 key 返回 None。
pub(crate) fn build_step_detail(key: &str) -> Option<StepDetail> {
    let item = |name: &str, command: String| StepItem { name: name.to_string(), command };
    match key {
        "git" => Some(StepDetail {
            key: "git".into(), label: "Git 残留清理".into(),
            description: "删除 ~/.claude 下的 .git 目录与 .gitignore（不递归整个 .claude）".into(),
            items: vec![
                item("~/.claude/.git", "rm -rf ~/.claude/.git".into()),
                item("~/.claude/.gitignore", "rm -f ~/.claude/.gitignore".into()),
            ],
        }),
        "npm" => Some(StepDetail {
            key: "npm".into(), label: "npm 全局包".into(),
            description: "已安装则 update，否则 install -g".into(),
            items: NPM_PACKAGES.iter()
                .map(|p| item(p, format!("npm install/update -g {p}")))
                .collect(),
        }),
        "market" => Some(StepDetail {
            key: "market".into(), label: "插件市场 + 默认插件".into(),
            description: "添加/更新全部市场，安装默认插件，禁用清单插件".into(),
            items: MARKETPLACES.iter()
                .map(|(n, u)| item(&format!("市场 {n}"), format!("claude plugin marketplace add {u}")))
                .chain(INSTALL_PLUGINS.iter().map(|p| item(&format!("安装 {p}"), format!("claude plugin install {p}"))))
                .chain(DISABLE_PLUGINS.iter().map(|p| item(&format!("禁用 {p}"), format!("claude plugin disable {p}"))))
                .collect(),
        }),
        "browser" => Some(StepDetail {
            key: "browser".into(), label: "agent-browser".into(),
            description: "npm 安装 agent-browser + 下载 Chromium".into(),
            items: vec![
                item("安装", "npm install -g agent-browser".into()),
                item("下载浏览器", "agent-browser install".into()),
            ],
        }),
        "rtk" => Some(StepDetail {
            key: "rtk".into(), label: "RTK Token 压缩".into(),
            description: "curl 安装脚本".into(),
            items: vec![item("安装脚本", format!("curl -fsSL {RTK_INSTALL_SCRIPT_URL} | sh"))],
        }),
        "lsp" => Some(StepDetail {
            key: "lsp".into(), label: "LSP 环境".into(),
            description: "TypeScript LSP（npm）+ Python LSP（pipx/pip）".into(),
            items: vec![
                item("TypeScript LSP", "npm install -g typescript-language-server typescript".into()),
                item("Python LSP", "pipx install python-lsp-server || pip install --user python-lsp-server".into()),
            ],
        }),
        _ => None,
    }
}
```

- [ ] **Step 4: 新增两个 Tauri 命令**

```rust
#[tauri::command]
pub async fn lingmiao_init_step_detail(step: String) -> Result<StepDetail, String> {
    build_step_detail(&step).ok_or_else(|| format!("未知步骤: {step}"))
}

/// 单市场更新。市场名复用 is_valid_plugin_name 白名单（防 flag/注入）。
#[tauri::command]
pub async fn lingmiao_marketplace_update(name: String) -> Result<CmdResult, String> {
    if !is_valid_plugin_name(&name) {
        return Err("市场名非法".to_string());
    }
    let line = format!("claude plugin marketplace update {name}");
    tokio::task::spawn_blocking(move || run_shell(&line))
        .await
        .map_err(|e| e.to_string())
}
```

- [ ] **Step 5: 注册命令**

`lib.rs` 在 `lingmiao_plugin_status,` 之后加：

```rust
            lingmiao_init_step_detail,
            lingmiao_marketplace_update,
```

- [ ] **Step 6: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml --lib lingmiao_init`
Expected: PASS（含 step_detail、market 校验、原有插件名校验）

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/lib.rs
git commit -m "feat(backend): step_detail 只读预览 + 单市场更新命令"
```

---

### Task 6: 后端 — git_token 注入私有市场 URL + 日志脱敏

**Files:**
- Modify: `src-tauri/src/lingmiao_init.rs:92-113`（`sync_marketplaces_inner`）+ 测试

**说明：** 私有市场 `lingmiaoai` 源为 `https://cnb.cool/...`。若 `lingmiao.json` 有 `git_token`，把该源 URL 改写为 `https://<token>@cnb.cool/...`，仅对 cnb.cool 灵妙源生效；公开 GitHub 源不动。emit 的 detail 必须脱敏。

- [ ] **Step 1: 写失败测试（纯函数）**

`lingmiao_init.rs` tests mod 内追加：

```rust
    #[test]
    fn test_inject_token_only_private_source() {
        // 私有源注入
        let u = super::inject_git_token("https://cnb.cool/lingmiaoai/lingmiao-marketplace.git", "TOK");
        assert_eq!(u, "https://TOK@cnb.cool/lingmiaoai/lingmiao-marketplace.git");
        // 公开 github 源不动
        let g = super::inject_git_token("https://github.com/anthropics/skills.git", "TOK");
        assert_eq!(g, "https://github.com/anthropics/skills.git");
        // owner/repo 简写不动
        let s = super::inject_git_token("jarrodwatts/claude-hud", "TOK");
        assert_eq!(s, "jarrodwatts/claude-hud");
        // 空 token 不动
        let e = super::inject_git_token("https://cnb.cool/x.git", "");
        assert_eq!(e, "https://cnb.cool/x.git");
    }

    #[test]
    fn test_mask_token_in_detail() {
        let masked = super::mask_token("clone https://TOK@cnb.cool/x.git ok", "TOK");
        assert_eq!(masked, "clone https://<token>@cnb.cool/x.git ok");
        // 空 token 原样返回
        assert_eq!(super::mask_token("nothing", ""), "nothing");
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_inject_token`
Expected: 编译失败（`inject_git_token` / `mask_token` 未定义）

- [ ] **Step 3: 实现纯函数**

`lingmiao_init.rs` 新增（放在 `sync_marketplaces_inner` 之前）：

```rust
/// 仅对 cnb.cool 私有源注入 token，其它源原样返回。token 为空也原样返回。
pub(crate) fn inject_git_token(url: &str, token: &str) -> String {
    if token.is_empty() || !url.starts_with("https://cnb.cool/") {
        return url.to_string();
    }
    url.replacen("https://", &format!("https://{token}@"), 1)
}

/// 把 detail 中出现的 token 替换为 <token> 占位，避免日志泄露。
pub(crate) fn mask_token(detail: &str, token: &str) -> String {
    if token.is_empty() {
        return detail.to_string();
    }
    detail.replace(token, "<token>")
}
```

- [ ] **Step 4: 改 sync_marketplaces_inner 使用 token**

读取 token 并在 add 时注入、emit 时脱敏。函数签名增 `token: &str`，调用方 `lingmiao_sync_marketplaces` 先 load 凭证：

```rust
fn sync_marketplaces_inner(app: &tauri::AppHandle, token: &str) {
    for (name, url) in MARKETPLACES {
        let real_url = inject_git_token(url, token);
        let add = run_shell(&format!("claude plugin marketplace add {real_url}"));
        let upd = run_shell(&format!("claude plugin marketplace update {name}"));
        let ok = upd.ok || add.ok;
        let raw_detail = if upd.ok { &upd.stdout } else { &upd.stderr };
        let detail = mask_token(raw_detail, token);
        emit(app, "lingmiao-market-progress", &format!("市场 {name}"), ok, &detail);
    }
    for plugin in INSTALL_PLUGINS {
        let r = run_shell(&format!("claude plugin install {plugin}"));
        let detail = mask_token(if r.ok { &r.stdout } else { &r.stderr }, token);
        emit(app, "lingmiao-market-progress", &format!("安装 {plugin}"), r.ok, &detail);
    }
    for plugin in DISABLE_PLUGINS {
        let r = run_shell(&format!("claude plugin disable {plugin}"));
        let detail = mask_token(if r.ok { &r.stdout } else { &r.stderr }, token);
        emit(app, "lingmiao-market-progress", &format!("禁用 {plugin}"), r.ok, &detail);
    }
    emit(app, "lingmiao-market-progress", "完成", true, "全部市场与插件同步结束");
}
```

`lingmiao_sync_marketplaces` 命令体改为先读 token：

```rust
#[tauri::command]
pub async fn lingmiao_sync_marketplaces(app: tauri::AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let token = crate::common_config::load_git_token_blocking();
        sync_marketplaces_inner(&app, &token)
    })
    .await
    .map_err(|e| e.to_string())
}
```

在 `common_config.rs` 新增同步辅助（供 init 复用，不暴露为命令）：

```rust
/// 同步读取 git_token（无则空串），供 lingmiao_init 注入使用。
pub fn load_git_token_blocking() -> String {
    credentials_path()
        .ok()
        .filter(|p| p.exists())
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<LingmiaoCredentials>(&raw).ok())
        .map(|c| c.git_token)
        .unwrap_or_default()
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml test_inject_token test_mask_token`
Expected: PASS

- [ ] **Step 6: 全量后端编译 + 测试**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml`
Expected: 全绿（含前述所有新测试）

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/lingmiao_init.rs src-tauri/src/common_config.rs
git commit -m "feat(backend): 私有市场拉取注入 git_token 并对日志脱敏"
```

---

### Task 7: 前端 — TypeScript 接口 + i18n 键

**Files:**
- Modify: `src/types.ts`（新增灵妙相关接口）
- Modify: `src/i18n.tsx`（en + zh 各新增键）

- [ ] **Step 1: 新增类型接口**

`src/types.ts` 的 `// ── Skill Hub` 区块附近追加：

```typescript
// ── 灵妙体系 ──────────────────────────────────────────────────────────────────

export interface DetectedSkillsPath {
  path: string;
  pluginVersion: string;
  exists: boolean;
  source: string;
}

export interface PluginInfo {
  name: string;
  installed: boolean;
  enabled: boolean;
  version: string;
  lastUpdated: string;
  isDefault: boolean;
}

export interface MarketInfo {
  name: string;
  url: string;
}

export interface MarketplaceStatus {
  marketplaces: MarketInfo[];
  plugins: PluginInfo[];
}

export interface StepItem {
  name: string;
  command: string;
}

export interface StepDetail {
  key: string;
  label: string;
  description: string;
  items: StepItem[];
}

export interface LingmiaoCmdResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}
```

- [ ] **Step 2: 新增 i18n 键（en 段）**

`src/i18n.tsx` 在 `"appSettings.lingmiao.market": "Plugin Marketplace",` 之后加：

```typescript
    "appSettings.lingmiao.settings": "LingMiao Settings",
    "appSettings.lingmiao.skills": "Skills",
```

- [ ] **Step 3: 新增 i18n 键（zh 段）**

`src/i18n.tsx` 在 `"appSettings.lingmiao.market": "插件市场",` 之后加：

```typescript
    "appSettings.lingmiao.settings": "灵妙设置",
    "appSettings.lingmiao.skills": "技能库",
```

- [ ] **Step 4: 类型检查**

Run: `pnpm build`
Expected: tsc 通过（新接口无引用错误；i18n 仅新增键）

- [ ] **Step 5: 提交**

```bash
git add src/types.ts src/i18n.tsx
git commit -m "feat(types): 灵妙体系新增接口与 i18n 键"
```

---

### Task 8: 前端 — 导航调整 + 灵妙设置面板（分区块 + GIT-TOKEN）

**Files:**
- Modify: `src/components/app-settings/types.ts:4`（NavKey）
- Modify: `src/components/AppSettingsDialog.tsx`（NAV_ITEMS + 渲染分支 + import）
- Create: `src/components/app-settings/LingmiaoSettingsPanel.tsx`
- Delete: `src/components/app-settings/LingmiaoAccountPanel.tsx`

- [ ] **Step 1: 改 NavKey**

`app-settings/types.ts` 第 4 行：去掉 `"account"`、加 `"lingmiao-settings"`：

```typescript
export type NavKey = "general" | "theme" | "fonts" | "shortcuts" | "skills" | "about" | "claude" | "codex" | "lingmiao-settings" | "lingmiao-init" | "lingmiao-market";
```

- [ ] **Step 2: 创建 LingmiaoSettingsPanel.tsx**

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import s from "../../styles";

interface Credentials {
  api_key: string;
  serial: string;
  git_token: string;
}

export function LingmiaoSettingsPanel() {
  const [apiKey, setApiKey] = useState("");
  const [serial, setSerial] = useState("");
  const [gitToken, setGitToken] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<Credentials>("load_lingmiao_credentials")
      .then((c) => {
        setApiKey(c.api_key ?? "");
        setSerial(c.serial ?? "");
        setGitToken(c.git_token ?? "");
      })
      .catch(() => {});
  }, []);

  const saveCreds = async () => {
    setBusy(true);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      setStatus({ ok: true, msg: "账号已保存" });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      await invoke("fetch_common_configs", { serial });
      setStatus({ ok: true, msg: `拉取成功 · ${new Date().toLocaleString()}` });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const saveToken = async () => {
    setBusy(true);
    try {
      await invoke("save_lingmiao_git_token", { gitToken });
      setStatus({ ok: true, msg: "GIT-TOKEN 已保存" });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={s.lingmiaoPanelBody}>
      <section style={s.lingmiaoSection}>
        <div style={s.lingmiaoSectionTitle}>账号凭证</div>
        <label style={s.lingmiaoLabel}>API Key</label>
        <div style={s.lingmiaoInputRow}>
          <input
            type={showKey ? "text" : "password"}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            style={s.lingmiaoInput}
          />
          <button onClick={() => setShowKey((v) => !v)} style={s.lingmiaoBtn}>
            {showKey ? "隐藏" : "显示"}
          </button>
        </div>
        <label style={s.lingmiaoLabel}>序列号</label>
        <input value={serial} onChange={(e) => setSerial(e.target.value)} style={s.lingmiaoInput} />
        <div style={s.lingmiaoInputRow}>
          <button onClick={saveCreds} disabled={busy} style={s.lingmiaoBtn}>保存</button>
          <button onClick={verify} disabled={busy || !serial} style={s.lingmiaoBtn}>验证并拉取</button>
        </div>
        <div style={s.lingmiaoHint}>应用灵妙配置时会移除 ~/.claude/settings.json 的 permissions 字段。</div>
      </section>

      <section style={s.lingmiaoSection}>
        <div style={s.lingmiaoSectionTitle}>插件市场 Token</div>
        <label style={s.lingmiaoLabel}>GIT-TOKEN</label>
        <div style={s.lingmiaoInputRow}>
          <input
            type={showToken ? "text" : "password"}
            value={gitToken}
            onChange={(e) => setGitToken(e.target.value)}
            style={s.lingmiaoInput}
          />
          <button onClick={() => setShowToken((v) => !v)} style={s.lingmiaoBtn}>
            {showToken ? "隐藏" : "显示"}
          </button>
        </div>
        <button onClick={saveToken} disabled={busy} style={s.lingmiaoBtn}>保存 Token</button>
        <div style={s.lingmiaoHint}>用于 claude plugin marketplace 拉取 aib 私有插件市场（cnb.cool）代码。</div>
      </section>

      {status && (
        <div style={{ ...s.lingmiaoStatus, color: status.ok ? "var(--text-success, #3fb950)" : "var(--text-error, #f85149)" }}>
          {status.msg}
        </div>
      )}
    </div>
  );
}
```

> 样式键 `s.lingmiao*` 在本任务 Step 3 创建的 `src/styles/lingmiao.ts` 中定义并注册到 `index.ts`，后续 Task 10/11 复用同一模块继续追加键。

- [ ] **Step 3: 创建样式模块 `src/styles/lingmiao.ts` 并注册**

新建 `src/styles/lingmiao.ts`：

```typescript
import type React from "react";

export const lingmiao = {
  lingmiaoPanelBody: { padding: 20, display: "flex", flexDirection: "column", gap: 20, overflow: "auto" },
  lingmiaoSection: { display: "flex", flexDirection: "column", gap: 10 },
  lingmiaoSectionTitle: { fontSize: 14, fontWeight: 600, color: "var(--text-primary)" },
  lingmiaoLabel: { fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" },
  lingmiaoInput: {
    flex: 1, padding: "6px 10px", background: "var(--bg-input)",
    border: "1px solid var(--border-dim)", borderRadius: 6, color: "var(--text-primary)",
  },
  lingmiaoInputRow: { display: "flex", gap: 8, alignItems: "center" },
  lingmiaoBtn: { padding: "6px 14px", alignSelf: "flex-start" },
  lingmiaoHint: { fontSize: 11, color: "var(--text-secondary)", opacity: 0.8 },
  lingmiaoStatus: { fontSize: 12 },
} satisfies Record<string, React.CSSProperties>;
```

在 `src/styles/index.ts`：import 行加 `import { lingmiao } from "./lingmiao";`，spread 区加 `...lingmiao,`，末尾 export 列表加 `lingmiao`。

- [ ] **Step 4: 改 AppSettingsDialog.tsx**

import 区：删 `LingmiaoAccountPanel` import，加：

```tsx
import { LingmiaoSettingsPanel } from "./app-settings/LingmiaoSettingsPanel";
```

NAV_ITEMS 中删除 `account` 项，把灵妙 4 项按顺序排列（替换原 `lingmiao-init`/`lingmiao-market` 两行及移除 account 行）：

```tsx
  { key: "lingmiao-settings", labelKey: "appSettings.lingmiao.settings", section: "lingmiao", icon: KeyRound },
  { key: "skills", labelKey: "appSettings.lingmiao.skills", section: "lingmiao", icon: Blocks },
  { key: "lingmiao-init", labelKey: "appSettings.lingmiao.init", section: "lingmiao", icon: Boxes },
  { key: "lingmiao-market", labelKey: "appSettings.lingmiao.market", section: "lingmiao", icon: Store },
```

> 注意：原 `skills` 项（在 application 段）需删除，避免重复。原 `account` 项删除。

渲染分支：把 `activeNav === "account"` 分支改为 `activeNav === "lingmiao-settings"`，组件换成 `<LingmiaoSettingsPanel key="lingmiao-settings" />`。`skills` 分支保持不变（SkillsPanel 仍渲染，Task 9 改造其内部）。

- [ ] **Step 5: 删除旧面板**

```bash
git rm src/components/app-settings/LingmiaoAccountPanel.tsx
```

- [ ] **Step 6: 类型检查**

Run: `pnpm build`
Expected: tsc 通过；灵妙设置导航项出现在「灵妙体系」分类，技能库不再出现在「应用」分类。

- [ ] **Step 7: 提交**

```bash
git add -A src/components/AppSettingsDialog.tsx src/components/app-settings/ src/styles/
git commit -m "feat(ui): 灵妙设置面板（分区块+GIT-TOKEN），技能库移入灵妙分类"
```

---

### Task 9: 前端 — 技能库智能定位

**Files:**
- Modify: `src/components/app-settings/SkillsPanel.tsx`
- Modify: `src/styles/skill-hub.ts`（追加少量样式键，复用现有 skillsPanel* 风格）

- [ ] **Step 1: 在 SkillsPanel 顶部加智能定位区**

`SkillsPanel.tsx` 引入类型与状态。在现有 `useState` 区加：

```tsx
import type { DetectedSkillsPath } from "../../types";
// ...
  const [detected, setDetected] = useState<DetectedSkillsPath | null>(null);
```

挂载时探测（新增 useEffect）：

```tsx
  useEffect(() => {
    invoke<DetectedSkillsPath>("detect_aib_skills_path")
      .then((d) => setDetected(d))
      .catch(() => setDetected(null));
  }, []);
```

新增「使用此目录」处理：

```tsx
  const handleUseDetected = useCallback(async () => {
    if (!detected) return;
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<SetSkillHubResult>("set_skill_hub_path", {
        path: detected.path,
      });
      setConfig(result.config);
      setHubProjectName(result.project.name);
      window.dispatchEvent(
        new CustomEvent(SKILL_HUB_CHANGED_EVENT, { detail: { projects: result.projects } }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [detected]);
```

- [ ] **Step 2: 渲染智能定位区**

在 `return` 的最外层 div 内、现有 `skillsPanelField` 之前插入：

```tsx
      {detected ? (
        <div style={s.skillsDetectBox}>
          <div style={s.skillsDetectTitle}>检测到 aib 技能目录（v{detected.pluginVersion}）</div>
          <div style={s.skillsDetectPath}>{detected.path}</div>
          {!detected.exists ? (
            <div style={s.skillsPanelError}>目录不存在，可能 aib 未安装或缓存已清理</div>
          ) : null}
          <button
            type="button"
            style={s.skillsPanelPickBtn}
            onClick={handleUseDetected}
            disabled={busy || !detected.exists || hubPath === detected.path}
          >
            {hubPath === detected.path ? "已使用此目录" : "使用此目录"}
          </button>
        </div>
      ) : null}
```

- [ ] **Step 3: 追加样式键**

`src/styles/skill-hub.ts` 的 skillHub 对象内加：

```typescript
  skillsDetectBox: {
    display: "flex", flexDirection: "column", gap: 6, padding: 12,
    background: "var(--bg-sidebar)", borderRadius: 8, marginBottom: 16,
  },
  skillsDetectTitle: { fontSize: 13, fontWeight: 600, color: "var(--text-primary)" },
  skillsDetectPath: {
    fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-secondary)",
    wordBreak: "break-all",
  },
```

- [ ] **Step 4: 写组件测试**

Create: `src/test/skills-panel-detect.test.tsx`

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { SkillsPanel } from "../components/app-settings/SkillsPanel";

describe("SkillsPanel 智能定位", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_skill_hub_config") return Promise.resolve(null);
      if (cmd === "detect_aib_skills_path")
        return Promise.resolve({ path: "/x/aib/2.4.16/skills", pluginVersion: "2.4.16", exists: true, source: "installed_plugins.json" });
      return Promise.resolve(null);
    });
  });

  it("展示探测到的路径与版本", async () => {
    render(<SkillsPanel />);
    await waitFor(() => expect(screen.getByText(/2.4.16/)).toBeTruthy());
    expect(screen.getByText("/x/aib/2.4.16/skills")).toBeTruthy();
  });
});
```

- [ ] **Step 5: 运行测试**

Run: `pnpm test src/test/skills-panel-detect.test.tsx`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/components/app-settings/SkillsPanel.tsx src/styles/skill-hub.ts src/test/skills-panel-detect.test.tsx
git commit -m "feat(ui): 技能库智能定位 aib 技能目录"
```

---

### Task 10: 前端 — 环境初始化 master-detail

**Files:**
- Create: `src/components/app-settings/lingmiao-init/InitStepList.tsx`
- Create: `src/components/app-settings/lingmiao-init/InitStepDetail.tsx`
- Modify: `src/components/app-settings/LingmiaoInitPanel.tsx`（改为 master-detail 容器）
- Modify: `src/styles/lingmiao.ts`（追加键）

**步骤与命令映射（沿用现有，集中定义）：** `git`→`lingmiao_init_cleanup_git`、`npm`→`lingmiao_init_npm_packages`(emitsProgress)、`market`→`lingmiao_sync_marketplaces`(emitsProgress)、`browser`→`lingmiao_init_agent_browser`、`rtk`→`lingmiao_init_rtk`、`lsp`→`lingmiao_init_lsp`(emitsProgress)。

- [ ] **Step 1: 创建 InitStepList.tsx**

```tsx
import s from "../../../styles";

export interface InitStep {
  key: string;
  label: string;
  command: string;
  emitsProgress?: boolean;
}

export const INIT_STEPS: InitStep[] = [
  { key: "git", label: "Git 残留清理", command: "lingmiao_init_cleanup_git" },
  { key: "npm", label: "npm 全局包", command: "lingmiao_init_npm_packages", emitsProgress: true },
  { key: "market", label: "插件市场 + 默认插件", command: "lingmiao_sync_marketplaces", emitsProgress: true },
  { key: "browser", label: "agent-browser", command: "lingmiao_init_agent_browser" },
  { key: "rtk", label: "RTK Token 压缩", command: "lingmiao_init_rtk" },
  { key: "lsp", label: "LSP 环境", command: "lingmiao_init_lsp", emitsProgress: true },
];

type Status = "idle" | "running" | "ok" | "error";

const dot = (st: Status) =>
  st === "ok" ? "#3fb950" : st === "error" ? "#f85149" : st === "running" ? "#d29922" : "var(--border-dim)";

export function InitStepList({
  status,
  onOpen,
}: {
  status: Record<string, Status>;
  onOpen: (step: InitStep) => void;
}) {
  return (
    <div style={s.lingmiaoPanelBody}>
      <div style={s.lingmiaoSectionTitle}>环境初始化</div>
      <div style={s.lingmiaoHint}>点击步骤查看将执行的细节，确认后再执行。</div>
      {INIT_STEPS.map((step) => (
        <button key={step.key} style={s.initStepRow} onClick={() => onOpen(step)}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: dot(status[step.key] ?? "idle") }} />
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)", textAlign: "left" }}>{step.label}</span>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>查看详情 ›</span>
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: 创建 InitStepDetail.tsx**

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { StepDetail } from "../../../types";
import s from "../../../styles";
import type { InitStep } from "./InitStepList";

export function InitStepDetail({
  step,
  running,
  logs,
  onRun,
  onBack,
}: {
  step: InitStep;
  running: boolean;
  logs: string[];
  onRun: (step: InitStep) => void;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<StepDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    invoke<StepDetail>("lingmiao_init_step_detail", { step: step.key })
      .then(setDetail)
      .catch((e) => setErr(String(e)));
  }, [step.key]);

  return (
    <div style={s.lingmiaoPanelBody}>
      <button style={s.lingmiaoBtn} onClick={onBack}>‹ 返回</button>
      <div style={s.lingmiaoSectionTitle}>{detail?.label ?? step.label}</div>
      {detail ? <div style={s.lingmiaoHint}>{detail.description}</div> : null}
      {err ? <div style={s.skillsPanelError}>{err}</div> : null}

      <div style={s.lingmiaoSectionTitle}>将执行的子项</div>
      <div style={s.initItemList}>
        {detail?.items.map((it, i) => (
          <div key={i} style={s.initItemRow}>
            <span style={{ fontSize: 12, color: "var(--text-primary)" }}>{it.name}</span>
            <code style={s.initItemCmd}>{it.command}</code>
          </div>
        ))}
      </div>

      <button style={s.lingmiaoBtn} onClick={() => onRun(step)} disabled={running}>
        {running ? "执行中…" : "执行"}
      </button>

      {logs.length > 0 ? <pre style={s.initLogBox}>{logs.join("\n")}</pre> : null}
    </div>
  );
}
```

- [ ] **Step 3: 重写 LingmiaoInitPanel.tsx 为容器**

```tsx
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LingmiaoCmdResult } from "../../types";
import { InitStepList, INIT_STEPS, type InitStep } from "./lingmiao-init/InitStepList";
import { InitStepDetail } from "./lingmiao-init/InitStepDetail";

type Status = "idle" | "running" | "ok" | "error";

export function LingmiaoInitPanel() {
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [selected, setSelected] = useState<InitStep | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const handlers = ["lingmiao-init-progress", "lingmiao-market-progress"].map((ev) =>
      listen<{ label: string; ok: boolean; detail: string }>(ev, (e) => {
        setLogs((l) => [...l, `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`]);
      }),
    );
    return () => { handlers.forEach((h) => h.then((f) => f())); };
  }, []);

  const runStep = async (step: InitStep) => {
    setRunning(true);
    setLogs([]);
    setStatus((s) => ({ ...s, [step.key]: "running" }));
    try {
      if (step.emitsProgress) {
        await invoke(step.command);
        setStatus((s) => ({ ...s, [step.key]: "ok" }));
      } else {
        const r = await invoke<LingmiaoCmdResult>(step.command);
        setStatus((s) => ({ ...s, [step.key]: r.ok ? "ok" : "error" }));
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${step.label}: ${r.ok ? r.stdout.slice(0, 200) : r.stderr.slice(0, 200)}`]);
      }
    } catch (e) {
      setStatus((s) => ({ ...s, [step.key]: "error" }));
      setLogs((l) => [...l, `✗ ${step.label}: ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      setRunning(false);
    }
  };

  if (selected) {
    return (
      <InitStepDetail
        step={selected}
        running={running}
        logs={logs}
        onRun={runStep}
        onBack={() => { setSelected(null); setLogs([]); }}
      />
    );
  }
  // INIT_STEPS 在列表组件内渲染；此处仅传 status
  return <InitStepList status={status} onOpen={(step) => { setSelected(step); setLogs([]); }} />;
}
```

- [ ] **Step 4: 追加样式键到 `src/styles/lingmiao.ts`**

lingmiao 对象内加：

```typescript
  initStepRow: {
    display: "flex", alignItems: "center", gap: 10, padding: "8px 10px",
    background: "var(--bg-input)", border: "1px solid var(--border-dim)",
    borderRadius: 6, cursor: "pointer", width: "100%",
  },
  initItemList: { display: "flex", flexDirection: "column", gap: 6, maxHeight: 240, overflow: "auto" },
  initItemRow: { display: "flex", flexDirection: "column", gap: 2, padding: "6px 8px", background: "var(--bg-sidebar)", borderRadius: 4 },
  initItemCmd: { fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-secondary)", wordBreak: "break-all" },
  initLogBox: { fontSize: 11, background: "var(--bg-sidebar)", padding: 10, borderRadius: 6, overflow: "auto", maxHeight: 260, color: "var(--text-primary)" },
```

- [ ] **Step 5: 类型检查**

Run: `pnpm build`
Expected: tsc 通过。

- [ ] **Step 6: 提交**

```bash
git add src/components/app-settings/LingmiaoInitPanel.tsx src/components/app-settings/lingmiao-init/ src/styles/lingmiao.ts
git commit -m "feat(ui): 环境初始化改为 master-detail 详情页，执行前展示细节"
```

---

### Task 11: 前端 — 插件市场状态管理

**Files:**
- Create: `src/components/app-settings/lingmiao-market/PluginRow.tsx`
- Modify: `src/components/app-settings/LingmiaoMarketplacePanel.tsx`（重写）
- Modify: `src/styles/lingmiao.ts`（追加键）

- [ ] **Step 1: 创建 PluginRow.tsx（memo 化行组件）**

```tsx
import { memo } from "react";
import type { PluginInfo } from "../../../types";
import s from "../../../styles";

function PluginRowInner({
  plugin,
  busy,
  onAction,
}: {
  plugin: PluginInfo;
  busy: boolean;
  onAction: (name: string, action: "install" | "enable" | "disable") => void;
}) {
  const badge = !plugin.installed
    ? { text: "未安装", color: "var(--text-secondary)" }
    : plugin.enabled
      ? { text: "已启用", color: "#3fb950" }
      : { text: "已禁用", color: "var(--text-secondary)" };

  return (
    <div style={s.pluginRow}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 13, color: "var(--text-primary)" }}>{plugin.name}</span>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
          {plugin.version ? `v${plugin.version}` : "—"}
        </span>
      </div>
      <span style={{ fontSize: 11, color: badge.color, minWidth: 48 }}>{badge.text}</span>
      {!plugin.installed ? (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "install")}>安装</button>
      ) : plugin.enabled ? (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "disable")}>禁用</button>
      ) : (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "enable")}>启用</button>
      )}
    </div>
  );
}

export const PluginRow = memo(PluginRowInner);
```

- [ ] **Step 2: 重写 LingmiaoMarketplacePanel.tsx**

```tsx
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MarketplaceStatus, LingmiaoCmdResult } from "../../types";
import { PluginRow } from "./lingmiao-market/PluginRow";
import s from "../../styles";

export function LingmiaoMarketplacePanel() {
  const [data, setData] = useState<MarketplaceStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const refresh = useCallback(() => {
    invoke<MarketplaceStatus>("lingmiao_plugin_status")
      .then(setData)
      .catch((e) => setLogs((l) => [...l, `状态读取失败: ${String(e)}`]));
  }, []);

  useEffect(() => {
    refresh();
    const un = listen<{ label: string; ok: boolean; detail: string }>("lingmiao-market-progress", (e) => {
      setLogs((l) => [...l, `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`]);
    });
    return () => { un.then((f) => f()); };
  }, [refresh]);

  const onAction = useCallback(async (plugin: string, action: "install" | "enable" | "disable") => {
    setBusy(true);
    try {
      const r = await invoke<LingmiaoCmdResult>("lingmiao_plugin_action", { req: { plugin, action } });
      setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${action} ${plugin}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
      refresh();
    } catch (e) {
      setLogs((l) => [...l, `✗ ${action} ${plugin}: ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const updateMarket = useCallback(async (name: string) => {
    setBusy(true);
    try {
      const r = await invoke<LingmiaoCmdResult>("lingmiao_marketplace_update", { name });
      setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} 更新市场 ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
      refresh();
    } catch (e) {
      setLogs((l) => [...l, `✗ 更新市场 ${name}: ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const syncAll = useCallback(async () => {
    setBusy(true);
    setLogs([]);
    try {
      await invoke("lingmiao_sync_marketplaces");
      refresh();
    } catch (e) {
      setLogs((l) => [...l, `✗ 同步失败: ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  return (
    <div style={s.lingmiaoPanelBody}>
      <div style={s.lingmiaoInputRow}>
        <div style={{ flex: 1 }}>
          <div style={s.lingmiaoSectionTitle}>插件市场</div>
        </div>
        <button style={s.lingmiaoBtn} disabled={busy} onClick={syncAll}>
          {busy ? "处理中…" : "更新全部 + 同步"}
        </button>
      </div>

      <div style={s.lingmiaoSectionTitle}>市场</div>
      {data?.marketplaces.map((m) => (
        <div key={m.name} style={s.pluginRow}>
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{m.name}</span>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => updateMarket(m.name)}>更新此市场</button>
        </div>
      ))}

      <div style={s.lingmiaoSectionTitle}>插件</div>
      {data?.plugins.map((p) => (
        <PluginRow key={p.name} plugin={p} busy={busy} onAction={onAction} />
      ))}

      {logs.length > 0 ? <pre style={s.initLogBox}>{logs.join("\n")}</pre> : null}
    </div>
  );
}
```

> 注意 `lingmiao_plugin_action` 后端参数名是 `req`（`PluginAction { plugin, action }`），invoke 须传 `{ req: { plugin, action } }`。

- [ ] **Step 3: 追加样式键**

`src/styles/lingmiao.ts` lingmiao 对象内加：

```typescript
  pluginRow: {
    display: "flex", alignItems: "center", gap: 10, padding: "8px 10px",
    background: "var(--bg-input)", border: "1px solid var(--border-dim)", borderRadius: 6,
  },
```

- [ ] **Step 4: 写组件测试**

Create: `src/test/marketplace-panel.test.tsx`

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { LingmiaoMarketplacePanel } from "../components/app-settings/LingmiaoMarketplacePanel";

describe("LingmiaoMarketplacePanel 状态", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [
            { name: "aib@lingmiaoai", installed: true, enabled: true, version: "2.4.16", lastUpdated: "", isDefault: true },
            { name: "codex@openai-codex", installed: false, enabled: false, version: "", lastUpdated: "", isDefault: true },
          ],
        });
      return Promise.resolve(null);
    });
  });

  it("已启用插件显示禁用按钮，未安装插件显示安装按钮", async () => {
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("aib@lingmiaoai")).toBeTruthy());
    expect(screen.getByText("已启用")).toBeTruthy();
    expect(screen.getByText("禁用")).toBeTruthy();
    expect(screen.getByText("安装")).toBeTruthy();
  });
});
```

- [ ] **Step 5: 运行测试**

Run: `pnpm test src/test/marketplace-panel.test.tsx`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/components/app-settings/LingmiaoMarketplacePanel.tsx src/components/app-settings/lingmiao-market/ src/styles/lingmiao.ts src/test/marketplace-panel.test.tsx
git commit -m "feat(ui): 插件市场状态管理（启用/禁用/安装/单市场更新）"
```

---

### Task 12: 全量验证与收尾

**Files:** 无新增；全项目校验。

- [ ] **Step 1: 后端全量测试**

Run: `cargo +stable test --manifest-path src-tauri/Cargo.toml`
Expected: 全绿。涵盖 git_token 往返、permissions 移除、detect 路径解析、plugin_status 合成、step_detail、市场名校验、token 注入/脱敏。

- [ ] **Step 2: 后端 clippy（可选但推荐）**

Run: `cargo +stable clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`
Expected: 无警告（如有既存告警不在本次改动范围则忽略）。

- [ ] **Step 3: 前端类型检查 + 打包**

Run: `pnpm build`
Expected: tsc 通过，Vite 打包成功。

- [ ] **Step 4: 前端 lint**

Run: `pnpm lint`
Expected: 无 error（warning 若属既存可忽略）。

- [ ] **Step 5: 前端全量测试**

Run: `pnpm test`
Expected: 全绿（含新增 skills-panel-detect、marketplace-panel）。

- [ ] **Step 6: 手动验证清单（tauri dev）**

Run: `pnpm tauri dev`
逐项确认：
- 「灵妙体系」分类含 4 项：灵妙设置 / 技能库 / 环境初始化 / 插件市场；「应用」分类不再有技能库与灵妙账号。
- 灵妙设置：保存 GIT-TOKEN 后 `~/.nezha/lingmiao.json` 出现 `git_token` 字段，且 api_key/serial 未被清空。
- 技能库：显示「检测到 aib 技能目录 vX.Y.Z」+ 路径，点「使用此目录」后锁定成功。
- 环境初始化：点任一步骤进详情页，看到子项清单与命令，返回正常；点执行有进度日志。
- 插件市场：插件列表显示版本与启用/禁用徽章，按钮按状态切换；点「禁用/启用」后状态刷新。
- （需 API Key 场景）应用灵妙配置后 `~/.claude/settings.json` 的 permissions 字段消失，hooks/其它字段保留。

- [ ] **Step 7: 更新 CHANGELOG**

在 `CHANGELOG.md` 顶部新增条目（若文件存在）：

```markdown
## [未发布]

### 灵妙体系
- 灵妙账号改名为「灵妙设置」并移入灵妙体系分类，新增插件市场 GIT-TOKEN（拉取 aib 私有市场用）
- 应用灵妙配置时自动移除 settings.json 的 permissions 字段
- 技能库支持智能定位当前 aib 插件缓存的 skills 目录
- 环境初始化改为详情页：执行前展示各步骤的子项与命令
- 插件市场展示安装/启用状态，支持单插件启用/禁用/安装与单市场更新
```

- [ ] **Step 8: 提交收尾**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): 灵妙体系功能调整"
```

---

## 自检结论（spec 覆盖核对）

| Spec 需求 | 对应任务 |
|-----------|---------|
| 1 灵妙设置改名+移入+GIT-TOKEN | Task 1（后端字段/命令）+ Task 8（前端面板/导航） |
| 2 去除 permissions | Task 2 |
| 3 技能库智能定位 | Task 3（后端 detect）+ Task 9（前端） |
| 4 环境初始化详情页 | Task 5（后端 step_detail）+ Task 10（前端 master-detail） |
| 5 插件市场状态管理 | Task 4（后端 status）+ Task 5（单市场更新）+ Task 6（token 注入）+ Task 11（前端） |
| 全量验证 | Task 12 |

类型一致性：`DetectedSkillsPath`/`PluginInfo`/`MarketplaceStatus`/`StepDetail`/`StepItem`/`LingmiaoCmdResult` 在 Task 7 统一定义，后续 Task 9/10/11 引用一致；后端 `serde(rename_all="camelCase")` 与前端 camelCase 字段对齐。命令参数名核对：`lingmiao_plugin_action` 传 `{ req: {...} }`、`save_lingmiao_git_token` 传 `{ gitToken }`、`set_skill_hub_path` 传 `{ path }`、`lingmiao_init_step_detail` 传 `{ step }`、`lingmiao_marketplace_update` 传 `{ name }`。
