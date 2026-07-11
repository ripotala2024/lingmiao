use std::path::Path;
use std::time::Duration;

const NAMING_PROMPT_TEMPLATE: &str = r#"You are a task title generator. Given the original task prompt below and (when available) the session execution summary, produce a single short title for this task.

Rules:
1. The output title MUST be written in Simplified Chinese, regardless of the input language. Always translate English or mixed-language task content into a natural Simplified Chinese title.
2. Strictly 120 characters or fewer.
3. Start with a verb. Describe the core work that was actually performed or is being performed (e.g. "修复登录页 token 过期", "重构 PTY 读取缓冲区").
4. If the session execution summary is present and diverges from the original prompt, follow what was actually done — not what was originally asked.
5. No surrounding quotes, no trailing punctuation, no emoji, no Markdown, no prefixes such as "Task:" or "Title:", no explanations.
6. CRITICAL: Output a single line wrapped exactly in <TITLE> and </TITLE> tags. Example: <TITLE>修复登录页 token 过期</TITLE>
   Output nothing outside these tags — no extra text, blank lines, code fences, or commentary.

──── Original Task Prompt ────
{prompt}

──── Session Execution Summary ────
{summary}
"#;

const NAMING_FALLBACK_SUMMARY: &str =
    "(No session summary available — generate the title based on the original prompt alone.)";

const NAMING_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_TITLE_CHARS: usize = 120;
const MAX_PROMPT_CHARS: usize = 4000;

const OPTIMIZE_INSTRUCTION: &str = "你是提示词优化助手。请把下面用户提供的任务草稿整理润色成一段清晰、结构化、可直接交给编码助手执行的中文任务提示词。要求：保留原意与全部关键信息，补全隐含上下文使其更明确，不要执行任务本身，不要添加解释或额外说明，只输出优化后的提示词正文。\n\n用户草稿：\n";
const OPTIMIZE_MAX_TOKENS: u32 = 1024;

fn build_naming_prompt(original_prompt: &str, summary: Option<&str>) -> String {
    let summary_text = summary.unwrap_or(NAMING_FALLBACK_SUMMARY);
    NAMING_PROMPT_TEMPLATE
        .replace("{prompt}", original_prompt)
        .replace("{summary}", summary_text)
}

/// 校验 project_path：必须 absolute、可 canonicalize、且确实是个目录。
/// 避免将任意目录作为 cwd 启动 agent 进程（M-3 修复）。
fn validate_project_path_for_naming(project_path: &str) -> Result<(), String> {
    let path = Path::new(project_path);
    if !path.is_absolute() {
        return Err("project_path must be absolute".into());
    }
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("Cannot resolve project_path: {}", e))?;
    if !canonical.is_dir() {
        return Err("project_path is not a directory".into());
    }
    Ok(())
}

/// 优先在 stdout 中提取被 `<TITLE>...</TITLE>` 包裹的标题。
/// 取最后一对 `<TITLE>...</TITLE>`，避免同一输出段内更早的示例或解释文本干扰。
fn extract_titled_answer(stdout: &str) -> Option<String> {
    const OPEN: &str = "<TITLE>";
    const CLOSE: &str = "</TITLE>";
    let close_pos = stdout.rfind(CLOSE)?;
    let prefix = &stdout[..close_pos];
    let open_start = prefix.rfind(OPEN)? + OPEN.len();
    let inner = stdout[open_start..close_pos].trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner.split_whitespace().collect::<Vec<_>>().join(" "))
    }
}

fn sanitize_title(raw: &str) -> String {
    let trimmed = raw.trim();
    let trimmed = trimmed
        .strip_prefix("<TITLE>")
        .and_then(|value| value.strip_suffix("</TITLE>"))
        .unwrap_or(trimmed)
        .trim();
    let stripped = trimmed.trim_matches(|c: char| {
        matches!(
            c,
            '"' | '\''
                | '`'
                | '\u{201C}'
                | '\u{201D}'
                | '\u{2018}'
                | '\u{2019}'
                | '《'
                | '》'
                | '【'
                | '】'
                | '「'
                | '」'
                | '『'
                | '』'
        )
    });
    let stripped = stripped
        .trim_end_matches(|c: char| matches!(c, '.' | '。' | '!' | '！' | '?' | '？'))
        .trim();
    stripped
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

fn truncate_prompt(prompt: String) -> String {
    if prompt.chars().count() <= MAX_PROMPT_CHARS {
        prompt
    } else {
        prompt.chars().take(MAX_PROMPT_CHARS).collect::<String>() + "…"
    }
}

/// 去除 LLM 输出中可能包裹的代码围栏（``` 或 ```text 等）及首尾空白。
fn clean_optimized(raw: &str) -> String {
    let t = raw.trim();
    let lines: Vec<&str> = t.lines().collect();
    if lines.len() >= 2
        && lines[0].trim_start().starts_with("```")
        && lines[lines.len() - 1].trim_end() == "```"
    {
        lines[1..lines.len() - 1].join("\n").trim().to_string()
    } else {
        t.to_string()
    }
}

/// 调用 haiku 优化用户草稿提示词。
/// 凭证缺失时直接返回 Err，不兜底 codex。
#[tauri::command]
pub async fn optimize_prompt(
    project_path: String,
    raw_prompt: String,
) -> Result<String, String> {
    // 校验项目路径
    let p = project_path.clone();
    tokio::task::spawn_blocking(move || validate_project_path_for_naming(&p))
        .await
        .map_err(|e| format!("project_path 校验线程错误: {}", e))??;

    let truncated = truncate_prompt(raw_prompt);
    if truncated.trim().is_empty() {
        return Err("提示词为空，无需优化".into());
    }

    let creds = crate::agent_assist_http::read_claude_credentials()
        .ok_or_else(|| "未找到 Claude API 凭证（ANTHROPIC_API_KEY 未设置）".to_string())?;

    let full_prompt = format!("{}{}", OPTIMIZE_INSTRUCTION, truncated);
    let raw = crate::agent_assist_http::call_haiku_messages(&creds, &full_prompt, OPTIMIZE_MAX_TOKENS, NAMING_TIMEOUT).await?;
    let result = clean_optimized(&raw);
    if result.is_empty() {
        return Err("haiku 返回空结果".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn generate_task_name(
    project_path: String,
    agent: String,
    session_path: Option<String>,
    original_prompt: String,
) -> Result<String, String> {
    if !matches!(agent.as_str(), "claude" | "codex" | "happy") {
        return Err(format!("Unsupported agent: {}", agent));
    }
    // happy 是 claude 包装，会话为 claude `.jsonl` 格式，故仅 codex 走 codex 会话校验。
    let is_codex = agent == "codex";

    // 1. 校验 project_path 合法（M-3）
    let project_for_validation = project_path.clone();
    tokio::task::spawn_blocking(move || validate_project_path_for_naming(&project_for_validation))
        .await
        .map_err(|e| format!("project_path 校验线程错误: {}", e))??;

    // 2. session 摘要提取在 spawn_blocking 中完成（避免阻塞 Tokio）
    let summary = if let Some(raw_path) = session_path {
        let project_for_summary = project_path.clone();
        tokio::task::spawn_blocking(move || {
            match crate::session::validate_session_path(&raw_path, &project_for_summary, is_codex) {
                Ok(canonical) => {
                    crate::session::extract_session_summary_text(&canonical.to_string_lossy(), 7000)
                }
                Err(e) => {
                    eprintln!("[generate_task_name] session_path 校验失败：{}", e);
                    None
                }
            }
        })
        .await
        .map_err(|e| format!("摘要线程错误: {}", e))?
    } else {
        None
    };

    // 3. 拼装命名 prompt
    let truncated_prompt = truncate_prompt(original_prompt);
    let full_prompt = build_naming_prompt(&truncated_prompt, summary.as_deref());

    // 4. 统一走 HTTP haiku 生成标题（不分 agent 类型）。
    //    需 ~/.claude/settings.json 配置 ANTHROPIC_API_KEY；缺失则直接报错，不再回落 CLI。
    let creds = crate::agent_assist_http::read_claude_credentials().ok_or_else(|| {
        "未找到 Claude API 凭证（ANTHROPIC_API_KEY 未设置）。请在 ~/.claude/settings.json 的 env 中配置后重试。"
            .to_string()
    })?;

    let raw =
        crate::agent_assist_http::call_haiku_messages(&creds, &full_prompt, 512, NAMING_TIMEOUT)
            .await?;
    let answer = extract_titled_answer(&raw).unwrap_or_else(|| raw.trim().to_string());
    let sanitized = sanitize_title(&answer);
    if sanitized.is_empty() {
        return Err("haiku 返回空标题。".to_string());
    }
    Ok(sanitized)
}

// ── suggest_scripts ──────────────────────────────────────────────────────────

const SUGGEST_SCRIPTS_TIMEOUT: Duration = Duration::from_secs(30);
const SUGGEST_SCRIPTS_MAX_TOKENS: u32 = 1024;

/// 扫描项目根目录的特征文件，提取关键字段，拼成 ≤800 token 的摘要。
/// 不传递密钥、密码等敏感信息。
fn scan_project_summary(project_path: &str) -> String {
    let root = Path::new(project_path);
    let mut parts: Vec<String> = Vec::new();

    // package.json → scripts + workspaces
    if let Ok(raw) = std::fs::read_to_string(root.join("package.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(scripts) = v.get("scripts").and_then(|s| s.as_object()) {
                // 连命令内容一起给出（截断超长命令），让模型基于真实脚本判断，而非猜测常见项目结构
                let lines: Vec<String> = scripts
                    .iter()
                    .take(30)
                    .map(|(k, val)| {
                        let cmd = val.as_str().unwrap_or("");
                        let cmd = if cmd.chars().count() > 100 {
                            let truncated: String = cmd.chars().take(100).collect();
                            format!("{truncated}…")
                        } else {
                            cmd.to_string()
                        };
                        format!("  {k}: {cmd}")
                    })
                    .collect();
                parts.push(format!("package.json scripts:\n{}", lines.join("\n")));
            }
            if let Some(name) = v.get("name").and_then(|n| n.as_str()) {
                parts.push(format!("package name: {name}"));
            }
            if let Some(ws) = v.get("workspaces") {
                parts.push(format!("workspaces: {ws}"));
            }
        }
    }

    // pnpm-workspace.yaml
    if let Ok(raw) = std::fs::read_to_string(root.join("pnpm-workspace.yaml")) {
        let trimmed = raw.lines().take(10).collect::<Vec<_>>().join("\n");
        parts.push(format!("pnpm-workspace.yaml:\n{trimmed}"));
    }

    // turbo.json
    if let Ok(raw) = std::fs::read_to_string(root.join("turbo.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            // tasks（新版）或 pipeline（旧版）
            let tasks = v.get("tasks").or_else(|| v.get("pipeline"));
            if let Some(obj) = tasks.and_then(|t| t.as_object()) {
                let keys: Vec<&str> = obj.keys().map(|k| k.as_str()).collect();
                parts.push(format!("turbo tasks: {}", keys.join(", ")));
            }
        }
    }

    // Makefile：提取 target 名（非 . 开头、非下划线开头）
    for fname in &["Makefile", "makefile", "GNUmakefile"] {
        if let Ok(raw) = std::fs::read_to_string(root.join(fname)) {
            let targets: Vec<&str> = raw
                .lines()
                .filter_map(|l| {
                    let t = l.split(':').next()?.trim();
                    if !t.is_empty()
                        && !t.starts_with('.')
                        && !t.starts_with('_')
                        && !t.starts_with('#')
                        && t.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
                    {
                        Some(t)
                    } else {
                        None
                    }
                })
                .take(20)
                .collect();
            if !targets.is_empty() {
                parts.push(format!("Makefile targets: {}", targets.join(", ")));
            }
            break;
        }
    }

    // docker-compose.yml
    for fname in &["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"] {
        if let Ok(raw) = std::fs::read_to_string(root.join(fname)) {
            // 简单提取 services 下的 key（不依赖 yaml 解析库）
            let services: Vec<&str> = raw
                .lines()
                .filter_map(|l| {
                    let trimmed = l.trim();
                    if l.starts_with("  ") && !l.starts_with("   ") && trimmed.ends_with(':') {
                        Some(trimmed.trim_end_matches(':'))
                    } else {
                        None
                    }
                })
                .take(10)
                .collect();
            if !services.is_empty() {
                parts.push(format!("docker-compose services: {}", services.join(", ")));
            }
            break;
        }
    }

    // Cargo.toml → [[bin]] names
    if let Ok(raw) = std::fs::read_to_string(root.join("Cargo.toml")) {
        let bins: Vec<&str> = raw
            .lines()
            .filter_map(|l| {
                let t = l.trim();
                if t.starts_with("name") && t.contains('=') {
                    let val = t.split('=').nth(1)?.trim().trim_matches('"');
                    Some(val)
                } else {
                    None
                }
            })
            .take(5)
            .collect();
        if !bins.is_empty() {
            parts.push(format!("Cargo bin names: {}", bins.join(", ")));
        }
    }

    // pyproject.toml → [project.scripts]
    if let Ok(raw) = std::fs::read_to_string(root.join("pyproject.toml")) {
        let in_scripts = raw.lines().skip_while(|l| *l != "[project.scripts]").skip(1);
        let script_keys: Vec<&str> = in_scripts
            .take_while(|l| !l.starts_with('['))
            .filter_map(|l| l.split('=').next().map(str::trim).filter(|s| !s.is_empty()))
            .take(10)
            .collect();
        if !script_keys.is_empty() {
            parts.push(format!("pyproject scripts: {}", script_keys.join(", ")));
        }
    }

    // .env.example → 端口类变量（不含值）
    for fname in &[".env.example", ".env"] {
        if let Ok(raw) = std::fs::read_to_string(root.join(fname)) {
            let ports: Vec<&str> = raw
                .lines()
                .filter_map(|l| {
                    let key = l.split('=').next()?.trim();
                    if key.to_ascii_uppercase().contains("PORT") {
                        Some(key)
                    } else {
                        None
                    }
                })
                .take(5)
                .collect();
            if !ports.is_empty() {
                parts.push(format!("port vars: {}", ports.join(", ")));
            }
            break; // 只读第一个存在的
        }
    }

    // 根目录顶层条目：帮模型判断项目形状（monorepo?、有无 src/apps/packages 等）。
    // 过滤噪音目录（node_modules、.git、target 等），目录名带 / 后缀以区分。
    if let Ok(entries) = std::fs::read_dir(root) {
        const IGNORE: &[&str] = &[
            "node_modules", ".git", "target", "dist", "build", ".next",
            ".turbo", ".cache", "coverage", ".DS_Store", ".idea", ".vscode",
        ];
        let mut names: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                if IGNORE.contains(&name.as_str()) {
                    return None;
                }
                let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                Some(if is_dir { format!("{name}/") } else { name })
            })
            .take(40)
            .collect();
        names.sort();
        if !names.is_empty() {
            parts.push(format!("root entries: {}", names.join(", ")));
        }
    }

    // README 开头：常包含"如何运行/开发"说明，是脚本推荐的高价值线索。
    for fname in &["README.md", "README", "readme.md", "README.txt"] {
        if let Ok(raw) = std::fs::read_to_string(root.join(fname)) {
            let excerpt: String = raw.chars().take(600).collect();
            let excerpt = excerpt.trim();
            if !excerpt.is_empty() {
                parts.push(format!("README excerpt:\n{excerpt}"));
            }
            break; // 只读第一个存在的
        }
    }

    if parts.is_empty() {
        return "(no recognizable project structure files found)".to_string();
    }

    // 总长兜底：防止极端大 README 或超多脚本撑爆输入 token。
    let joined = parts.join("\n");
    const MAX_SUMMARY_CHARS: usize = 4000;
    if joined.chars().count() > MAX_SUMMARY_CHARS {
        let truncated: String = joined.chars().take(MAX_SUMMARY_CHARS).collect();
        format!("{truncated}\n…(truncated)")
    } else {
        joined
    }
}

const SUGGEST_SCRIPTS_PROMPT: &str = r#"You are a project run-configuration assistant.
Based ONLY on the actual project structure below, suggest the few most useful run scripts a developer would run day-to-day.

Rules:
1. Suggest AT MOST 3-6 scripts. Fewer is better. Only include a script if there is concrete evidence for it in the summary — do NOT invent scripts for tools/services the project does not actually use.
2. Strongly prefer the project's OWN defined scripts/targets (e.g. an existing "dev" script → "pnpm dev"). Do not fabricate raw process commands when a project script already exists.
3. Focus on what's run most often: dev/start, build, test, lint. Skip niche or one-off commands.
4. For each: a short Chinese name (≤10 chars), a macOS/Linux shell command, a Windows cmd command. If a command is cross-platform, use it for both.
5. Do NOT force a "全栈启动"/all-in-one entry unless the project genuinely has a single command that starts everything.
6. Output ONLY a valid JSON array, no markdown fences, no explanation:
[{"name":"开发","mac_command":"pnpm dev","win_command":"pnpm dev"}]

Project structure summary:
{summary}
"#;

/// 智能侦测项目结构并通过 haiku 推荐运行脚本配置列表。
/// 返回 Vec<ScriptConfig>（JSON 序列化后传给前端）。
#[tauri::command]
pub async fn suggest_scripts(
    project_path: String,
) -> Result<Vec<crate::config::ScriptConfig>, String> {
    // 1. 校验路径
    let p = project_path.clone();
    tokio::task::spawn_blocking(move || validate_project_path_for_naming(&p))
        .await
        .map_err(|e| format!("project_path 校验线程错误: {e}"))??;

    // 2. 扫描项目结构（阻塞 I/O 在 spawn_blocking 中完成）
    let summary = {
        let p2 = project_path.clone();
        tokio::task::spawn_blocking(move || scan_project_summary(&p2))
            .await
            .map_err(|e| format!("扫描项目结构失败: {e}"))?
    };

    // 3. 获取凭证
    let creds = crate::agent_assist_http::read_claude_credentials()
        .ok_or_else(|| "未找到 Claude API 凭证（ANTHROPIC_API_KEY 未设置）".to_string())?;

    // 4. 调用 haiku
    let prompt = SUGGEST_SCRIPTS_PROMPT.replace("{summary}", &summary);
    let raw = crate::agent_assist_http::call_haiku_messages(
        &creds,
        &prompt,
        SUGGEST_SCRIPTS_MAX_TOKENS,
        SUGGEST_SCRIPTS_TIMEOUT,
    )
    .await?;

    // 5. 解析 JSON（去除可能的代码围栏）
    let cleaned = {
        let t = raw.trim();
        if t.starts_with("```") {
            t.lines()
                .skip(1)
                .take_while(|l| !l.trim_start().starts_with("```"))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            t.to_string()
        }
    };

    let scripts: Vec<crate::config::ScriptConfig> =
        serde_json::from_str(&cleaned).map_err(|e| format!("解析推荐脚本 JSON 失败: {e}\n原始: {cleaned}"))?;

    Ok(scripts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_titled_answer_from_wrapped_output() {
        let stdout = "OpenAI Codex v0.128\nuser\n...\ncodex\n<TITLE>修复登录页 token 过期</TITLE>\ntokens used\n12,345\n";
        assert_eq!(
            extract_titled_answer(stdout).as_deref(),
            Some("修复登录页 token 过期")
        );
    }

    #[test]
    fn extract_titled_takes_last_match_avoiding_prompt_echo() {
        // 模拟 stdout 中 prompt 被回显（含 prompt 内嵌示例标签），随后才是模型实际答复
        let stdout = "user\n...例如：<TITLE>修复登录页 token 过期</TITLE> 是示例\ncodex\n<TITLE>重构 PTY 缓冲区到 64KB</TITLE>\n";
        assert_eq!(
            extract_titled_answer(stdout).as_deref(),
            Some("重构 PTY 缓冲区到 64KB")
        );
    }

    #[test]
    fn extract_titled_answer_collapses_internal_whitespace() {
        let stdout = "<TITLE>  Fix\n  login\tbug  </TITLE>";
        assert_eq!(
            extract_titled_answer(stdout).as_deref(),
            Some("Fix login bug")
        );
    }

    #[test]
    fn extract_titled_answer_returns_none_when_tag_missing() {
        assert_eq!(extract_titled_answer("plain output without tags"), None);
        assert_eq!(extract_titled_answer("<TITLE></TITLE>"), None);
        assert_eq!(extract_titled_answer("<TITLE>  </TITLE>"), None);
    }

    #[test]
    fn sanitize_strips_quotes_and_trailing_punct() {
        assert_eq!(
            sanitize_title("\"Fix login token expiration!\""),
            "Fix login token expiration"
        );
        assert_eq!(
            sanitize_title("「修复登录 token 过期。」"),
            "修复登录 token 过期"
        );
    }

    #[test]
    fn sanitize_strips_wrapping_title_tags() {
        assert_eq!(
            sanitize_title("<TITLE>熟悉项目 README 和 AGENTS 规范</TITLE>"),
            "熟悉项目 README 和 AGENTS 规范"
        );
    }

    #[test]
    fn sanitize_truncates_to_120_chars() {
        let long = "a".repeat(200);
        assert_eq!(sanitize_title(&long).chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn build_naming_prompt_with_summary() {
        let p = build_naming_prompt("修一下登录 bug", Some("[用户] 登录失败 [AI] 看看 auth.ts"));
        assert!(p.contains("修一下登录 bug"));
        assert!(p.contains("[用户] 登录失败"));
    }

    #[test]
    fn build_naming_prompt_without_summary_uses_fallback() {
        let p = build_naming_prompt("写个 hello world", None);
        assert!(p.contains(NAMING_FALLBACK_SUMMARY));
    }

    #[test]
    fn naming_prompt_enforces_simplified_chinese_output() {
        let p = build_naming_prompt("fix the login bug", None);
        // 模板必须强制简体中文输出，且不再保留「输入什么语言输出什么语言」的旧约束
        assert!(p.contains("Simplified Chinese"));
        assert!(!p.contains("Chinese in -> Chinese out"));
    }

    #[test]
    fn clean_optimized_strips_code_fence() {
        assert_eq!(clean_optimized("```\n你好\n```"), "你好");
        assert_eq!(clean_optimized("  正文  "), "正文");
        assert_eq!(clean_optimized("```text\nA\nB\n```"), "A\nB");
    }
}
