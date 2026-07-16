use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

use crate::TaskManager;

#[derive(Clone)]
pub(crate) struct CodexSessionInfo {
    pub(crate) session_id: String,
    pub(crate) session_path: String,
}

#[derive(Clone)]
pub(crate) struct ClaudeSessionInfo {
    pub(crate) session_id: String,
    pub(crate) session_path: String,
    /// true 表示 lazy attach 预先注入的占位条目（jsonl 还未落盘），
    /// `is_task_active` 和 `finalize_task_exit::had_agent_session` 都应跳过它。
    pub(crate) is_placeholder: bool,
}

/// 从 happy 日志解析出的 SessionStart hook 信息（claude 侧）。
#[derive(Clone)]
pub(crate) struct HappyHook {
    /// claude 真实 session id（uuid），用于复用 claude 会话回放路径。
    pub(crate) session_id: String,
    pub(crate) transcript_path: String,
    /// hook 记录的工作目录（macOS 上为 realpath，比较前需归一化）。
    pub(crate) cwd: String,
}

/// 解析 happy 日志里的 `[hookServer] Received session hook: {...}` 行。
/// 非 hook 行 / 畸形 JSON 返回 None。
pub(crate) fn parse_happy_hook_line(line: &str) -> Option<HappyHook> {
    if !line.contains("Received session hook") {
        return None;
    }
    let start = line.find('{')?;
    let v: serde_json::Value = serde_json::from_str(&line[start..]).ok()?;
    Some(HappyHook {
        session_id: v.get("session_id")?.as_str()?.to_string(),
        transcript_path: v.get("transcript_path")?.as_str()?.to_string(),
        cwd: v.get("cwd")?.as_str()?.to_string(),
    })
}

/// 解析 happy 日志里的 `Session created: <cuid>` 行，提取 happy 自己的 session id
/// （cuid，形如 `cmqemzvbf08jrtp0uc92drcmf`）。用于 `happy resume <id>`。
/// 注意：这与 hook 行里的 claude `session_id`（uuid）不是同一个东西。
pub(crate) fn parse_happy_session_created(line: &str) -> Option<String> {
    let marker = "Session created: ";
    let idx = line.find(marker)?;
    let rest = &line[idx + marker.len()..];
    // cuid 是首个空白前的 token（后面可能跟 "(tag: ...)"）。
    let id = rest.split_whitespace().next()?;
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

/// 解析 happy 日志里的 `Claude session ID changed: <old> -> <new>` 行，返回新 id。
/// happy 启动早期可能先报一个临时 claude session（transcript 从不落盘），
/// 之后才切到真正落盘的 session。采信最新的 new id 才能拿到真实 transcript。
/// `<old>` 可能是 `null`（首次分配），此处只关心 `<new>`。
pub(crate) fn parse_happy_session_changed(line: &str) -> Option<String> {
    let marker = "Claude session ID changed: ";
    let idx = line.find(marker)?;
    let rest = &line[idx + marker.len()..];
    let new_id = rest.split("->").nth(1)?.split_whitespace().next()?;
    if new_id.is_empty() || new_id == "null" {
        None
    } else {
        Some(new_id.to_string())
    }
}

// ── 公共辅助函数 ──────────────────────────────────────────────────────────────

pub(crate) fn emit_task_status(app: &AppHandle, task_id: &str, status: &str) {
    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": status }),
    );
}

fn emit_active_task_status(app: &AppHandle, task_id: &str, status: &str) {
    if is_task_active(app, task_id) {
        emit_task_status(app, task_id, status);
    }
}

pub(crate) fn is_task_active(app: &AppHandle, task_id: &str) -> bool {
    let tm = app.state::<TaskManager>();
    if tm.child_handles.lock().contains_key(task_id) {
        return true;
    }

    let has_codex_session = tm
        .codex_sessions
        .lock()
        .get(task_id)
        .map(|info| !info.session_id.is_empty() && !info.session_path.is_empty())
        .unwrap_or(false);

    if has_codex_session {
        return true;
    }

    let has_claude_session = tm
        .claude_sessions
        .lock()
        .get(task_id)
        .map(|info| {
            !info.session_id.is_empty() && !info.session_path.is_empty() && !info.is_placeholder
        })
        .unwrap_or(false);

    has_claude_session
}

fn claim_session_path(app: &AppHandle, path: &str) -> bool {
    let tm = app.state::<TaskManager>();
    let mut claimed = tm.claimed_session_paths.lock();
    if claimed.contains(path) {
        return false;
    }
    claimed.insert(path.to_string());
    true
}

fn read_session_lines_since(
    session_path: &Path,
    offset: &mut u64,
    partial: &mut String,
) -> Result<Vec<String>, std::io::Error> {
    let mut file = File::open(session_path)?;
    file.seek(SeekFrom::Start(*offset))?;

    let mut chunk = String::new();
    file.read_to_string(&mut chunk)?;
    *offset += chunk.as_bytes().len() as u64;

    if chunk.is_empty() {
        return Ok(Vec::new());
    }

    partial.push_str(&chunk);
    let complete_len = if partial.ends_with('\n') {
        partial.len()
    } else {
        partial.rfind('\n').map(|idx| idx + 1).unwrap_or(0)
    };

    if complete_len == 0 {
        return Ok(Vec::new());
    }

    let completed = partial[..complete_len].to_string();
    let remaining = partial[complete_len..].to_string();
    *partial = remaining;

    Ok(completed.lines().map(|line| line.to_string()).collect())
}

fn session_modified_at(path: &Path) -> SystemTime {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

// ── Codex 会话监视器 ──────────────────────────────────────────────────────────

fn codex_sessions_roots(project_path: &str) -> Vec<PathBuf> {
    let mut roots = vec![PathBuf::from(project_path).join(".codex").join("sessions")];
    if let Some(home) = crate::platform::home_dir() {
        let home_root = home.join(".codex").join("sessions");
        if !roots.iter().any(|root| root == &home_root) {
            roots.push(home_root);
        }
    }
    roots
}

fn collect_session_files_from_roots(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for root in roots {
        collect_session_files(root, &mut files);
    }
    files
}

fn collect_session_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_session_files(&path, out);
            continue;
        }

        let is_rollout_jsonl = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.starts_with("rollout-") && name.ends_with(".jsonl"))
            .unwrap_or(false);

        if is_rollout_jsonl {
            out.push(path);
        }
    }
}

fn watch_codex_session(
    app: AppHandle,
    task_id: String,
    session_path: PathBuf,
    project_path: PathBuf,
) {
    use notify::{RecursiveMode, Watcher};

    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher_opt = notify::RecommendedWatcher::new(tx, notify::Config::default())
        .ok()
        .and_then(|mut w| {
            w.watch(&session_path, RecursiveMode::NonRecursive).ok()?;
            Some(w)
        });

    let mut offset = 0u64;
    let mut partial = String::new();
    let mut waiting_for_user = false;
    let mut pending_confirmation_calls = HashSet::new();
    let mut awaiting_user_reply = false;

    while is_task_active(&app, &task_id) {
        if let Ok(lines) = read_session_lines_since(&session_path, &mut offset, &mut partial) {
            for line in lines {
                process_codex_session_line(
                    &app,
                    &task_id,
                    &line,
                    &project_path,
                    &mut waiting_for_user,
                    &mut pending_confirmation_calls,
                    &mut awaiting_user_reply,
                );
            }
        }

        if watcher_opt.is_some() {
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(_) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => watcher_opt = None,
            }
        } else {
            thread::sleep(Duration::from_millis(400));
        }
    }
}

fn process_codex_session_line(
    app: &AppHandle,
    task_id: &str,
    line: &str,
    project_path: &Path,
    waiting_for_user: &mut bool,
    pending_confirmation_calls: &mut HashSet<String>,
    awaiting_user_reply: &mut bool,
) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };

    let event_type = value.get("type").and_then(serde_json::Value::as_str);
    let payload = value.get("payload");

    match event_type {
        Some("response_item") => {
            let payload_type = payload
                .and_then(|item| item.get("type"))
                .and_then(serde_json::Value::as_str);

            match payload_type {
                Some("function_call") => {
                    let name = payload
                        .and_then(|item| item.get("name"))
                        .and_then(serde_json::Value::as_str);
                    let call_id = payload
                        .and_then(|item| item.get("call_id"))
                        .and_then(serde_json::Value::as_str);
                    let arguments = payload
                        .and_then(|item| item.get("arguments"))
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");

                    if name == Some("request_user_input") {
                        *awaiting_user_reply = true;
                    } else if name
                        .map(|tool| tool_call_requires_confirmation(tool, arguments, project_path))
                        .unwrap_or(false)
                    {
                        if let Some(call_id) = call_id {
                            pending_confirmation_calls.insert(call_id.to_string());
                        } else {
                            *awaiting_user_reply = true;
                        }
                    }
                    sync_waiting_for_user(
                        app,
                        task_id,
                        waiting_for_user,
                        pending_confirmation_calls,
                        *awaiting_user_reply,
                    );
                }
                Some("function_call_output") => {
                    if let Some(call_id) = payload
                        .and_then(|item| item.get("call_id"))
                        .and_then(serde_json::Value::as_str)
                    {
                        pending_confirmation_calls.remove(call_id);
                    }

                    let output = payload
                        .and_then(|item| item.get("output"))
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if output.starts_with("aborted by user after") {
                        *awaiting_user_reply = true;
                    }
                    sync_waiting_for_user(
                        app,
                        task_id,
                        waiting_for_user,
                        pending_confirmation_calls,
                        *awaiting_user_reply,
                    );
                }
                Some("custom_tool_call") => {
                    let status = payload
                        .and_then(|item| item.get("status"))
                        .and_then(serde_json::Value::as_str);
                    let call_id = payload
                        .and_then(|item| item.get("call_id"))
                        .and_then(serde_json::Value::as_str);

                    if matches!(status, Some("completed") | Some("failed")) {
                        if let Some(call_id) = call_id {
                            pending_confirmation_calls.remove(call_id);
                        }
                        sync_waiting_for_user(
                            app,
                            task_id,
                            waiting_for_user,
                            pending_confirmation_calls,
                            *awaiting_user_reply,
                        );
                    }
                }
                Some("message") => {
                    let role = payload
                        .and_then(|item| item.get("role"))
                        .and_then(serde_json::Value::as_str);
                    if role == Some("user") {
                        *awaiting_user_reply = false;
                    } else if role == Some("assistant")
                        && assistant_message_requests_user_input(payload)
                    {
                        *awaiting_user_reply = true;
                    }
                    sync_waiting_for_user(
                        app,
                        task_id,
                        waiting_for_user,
                        pending_confirmation_calls,
                        *awaiting_user_reply,
                    );
                }
                _ => {}
            }
        }
        Some("event_msg") => {
            let payload_type = payload
                .and_then(|item| item.get("type"))
                .and_then(serde_json::Value::as_str);
            if payload_type == Some("user_message") {
                *awaiting_user_reply = false;
                sync_waiting_for_user(
                    app,
                    task_id,
                    waiting_for_user,
                    pending_confirmation_calls,
                    *awaiting_user_reply,
                );
            }
        }
        _ => {}
    }
}

fn sync_waiting_for_user(
    app: &AppHandle,
    task_id: &str,
    waiting_for_user: &mut bool,
    pending_confirmation_calls: &HashSet<String>,
    awaiting_user_reply: bool,
) {
    let next_waiting = awaiting_user_reply || !pending_confirmation_calls.is_empty();
    if *waiting_for_user == next_waiting {
        return;
    }

    *waiting_for_user = next_waiting;
    emit_active_task_status(
        app,
        task_id,
        if next_waiting {
            "input_required"
        } else {
            "running"
        },
    );
}

// ── 权限判断 ──────────────────────────────────────────────────────────────────

fn tool_call_requires_confirmation(name: &str, arguments: &str, project_path: &Path) -> bool {
    match name {
        "exec_command" => exec_command_requires_confirmation(arguments),
        "apply_patch" => apply_patch_requires_confirmation(arguments, project_path),
        _ => false,
    }
}

fn exec_command_requires_confirmation(arguments: &str) -> bool {
    let Ok(args) = serde_json::from_str::<serde_json::Value>(arguments) else {
        return false;
    };

    if args
        .get("sandbox_permissions")
        .and_then(serde_json::Value::as_str)
        == Some("require_escalated")
    {
        return true;
    }

    let Some(cmd) = args.get("cmd").and_then(serde_json::Value::as_str) else {
        return false;
    };

    !looks_like_read_only_command(cmd)
}

fn looks_like_read_only_command(cmd: &str) -> bool {
    let trimmed = cmd.trim();
    if trimmed.is_empty() || contains_shell_redirection(trimmed) {
        return false;
    }

    trimmed
        .split(|c| matches!(c, ';' | '|' | '&' | '\n'))
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .all(is_read_only_segment)
}

fn contains_shell_redirection(cmd: &str) -> bool {
    cmd.contains(" >")
        || cmd.contains(">>")
        || cmd.contains("<<")
        || cmd.contains(" 2>")
        || cmd.starts_with('>')
        || cmd.contains("| tee")
}

fn is_read_only_segment(segment: &str) -> bool {
    let tokens: Vec<&str> = segment.split_whitespace().collect();
    let Some(command) = tokens.first().copied() else {
        return true;
    };

    match command {
        "pwd" | "ls" | "rg" | "grep" | "cat" | "head" | "tail" | "wc" | "stat" | "which"
        | "type" | "uname" | "date" | "ps" | "env" | "printenv" | "echo" | "printf"
        | "Get-Location" | "Get-ChildItem" | "Get-Content" | "Select-String" | "Get-Process"
        | "Get-Date" | "Get-Command" | "Test-Path" | "Resolve-Path" | "Where-Object"
        | "Measure-Object" | "Sort-Object" | "Select-Object" => true,
        "sed" => {
            tokens.iter().any(|token| *token == "-n")
                && !tokens.iter().any(|token| token.starts_with("-i"))
        }
        "find" => !tokens
            .iter()
            .any(|token| matches!(*token, "-delete" | "-exec" | "-ok")),
        "git.exe" => matches!(
            tokens.get(1).copied(),
            Some("status")
                | Some("diff")
                | Some("show")
                | Some("log")
                | Some("branch")
                | Some("rev-parse")
                | Some("remote")
        ),
        "git" => matches!(
            tokens.get(1).copied(),
            Some("status")
                | Some("diff")
                | Some("show")
                | Some("log")
                | Some("branch")
                | Some("rev-parse")
                | Some("remote")
        ),
        _ => false,
    }
}

fn apply_patch_requires_confirmation(arguments: &str, project_path: &Path) -> bool {
    arguments.lines().any(|line| {
        extract_patch_path(line)
            .map(|path| patch_target_requires_confirmation(path, project_path))
            .unwrap_or(false)
    })
}

fn extract_patch_path(line: &str) -> Option<&str> {
    line.strip_prefix("*** Add File: ")
        .or_else(|| line.strip_prefix("*** Update File: "))
        .or_else(|| line.strip_prefix("*** Delete File: "))
        .or_else(|| line.strip_prefix("*** Move to: "))
        .map(str::trim)
}

fn patch_target_requires_confirmation(path: &str, project_path: &Path) -> bool {
    let target = Path::new(path);
    if !target.is_absolute() {
        return false;
    }

    let temp_dir = std::env::temp_dir();
    !target.starts_with(project_path) && !target.starts_with(&temp_dir)
}

fn assistant_message_requests_user_input(payload: Option<&serde_json::Value>) -> bool {
    let Some(payload) = payload else {
        return false;
    };

    let phase = payload.get("phase").and_then(serde_json::Value::as_str);
    if !matches!(phase, Some("final") | Some("final_answer")) {
        return false;
    }

    let Some(content) = payload.get("content").and_then(serde_json::Value::as_array) else {
        return false;
    };

    let text = content
        .iter()
        .filter_map(|item| item.get("text").and_then(serde_json::Value::as_str))
        .collect::<String>();
    let text = text.trim();

    text.ends_with('?') || text.ends_with('？')
}

// ── Claude Code 会话监视器 ────────────────────────────────────────────────────

fn claude_sessions_dir_for_project(project_path: &str) -> Option<PathBuf> {
    let home = crate::platform::home_dir()?;
    let encoded: String = project_path
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    Some(home.join(".claude").join("projects").join(encoded))
}

fn watch_claude_session(app: AppHandle, task_id: String, session_path: PathBuf) {
    use notify::{RecursiveMode, Watcher};

    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher_opt = notify::RecommendedWatcher::new(tx, notify::Config::default())
        .ok()
        .and_then(|mut w| {
            w.watch(&session_path, RecursiveMode::NonRecursive).ok()?;
            Some(w)
        });

    let mut offset = 0u64;
    let mut partial = String::new();
    let mut waiting_for_user = false;

    while is_task_active(&app, &task_id) {
        if let Ok(lines) = read_session_lines_since(&session_path, &mut offset, &mut partial) {
            for line in lines {
                process_claude_session_line(&app, &task_id, &line, &mut waiting_for_user);
            }
        }

        if watcher_opt.is_some() {
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(_) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => watcher_opt = None,
            }
        } else {
            thread::sleep(Duration::from_millis(400));
        }
    }
}

fn process_claude_session_line(
    app: &AppHandle,
    task_id: &str,
    line: &str,
    waiting_for_user: &mut bool,
) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };

    match value.get("type").and_then(serde_json::Value::as_str) {
        Some("assistant") => {
            // stop_reason == "tool_use" 是 Claude 暂停等待用户批准或拒绝工具调用的明确信号
            let stop_reason = value
                .get("message")
                .and_then(|m| m.get("stop_reason"))
                .and_then(serde_json::Value::as_str);

            if stop_reason == Some("tool_use") && !*waiting_for_user {
                *waiting_for_user = true;
                emit_active_task_status(app, task_id, "input_required");
            }
        }
        Some("user") => {
            // tool_result 条目表示用户已执行操作（批准或拒绝）
            let has_tool_result = value
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(serde_json::Value::as_array)
                .map(|content| {
                    content.iter().any(|item| {
                        item.get("type").and_then(serde_json::Value::as_str) == Some("tool_result")
                    })
                })
                .unwrap_or(false);

            if has_tool_result && *waiting_for_user {
                *waiting_for_user = false;
                emit_active_task_status(app, task_id, "running");
            }
        }
        _ => {}
    }
}

// ── Session messages (for conversation view) ──────────────────────────────────

#[derive(serde::Serialize, Clone, Debug)]
pub(crate) struct SessionMessage {
    role: String,
    content: Vec<SessionContent>,
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum SessionContent {
    Text {
        text: String,
    },
    ToolUse {
        id: String,
        name: String,
        input: String,
    },
    Thinking {
        thinking: String,
    },
}

#[derive(serde::Serialize, Debug)]
pub struct SessionPage {
    pub messages: Vec<SessionMessage>,
    pub total: usize,
    pub has_more: bool,
}

#[tauri::command]
pub async fn read_session_messages(
    session_path: String,
    offset: usize,
    limit: usize,
) -> Result<SessionPage, String> {
    // 会话文件可能已被外部 agent（如 Claude Code 默认 30 天）清理，
    // 此时返回哨兵串让前端展示友好提示，而非裸 `os error 2`。
    // 全部文件 I/O + parse 都在阻塞线程池执行，避免占用 tokio 异步 runtime。
    tokio::task::spawn_blocking(move || {
        // 存量 sessionPath 可能指向不存在的主仓编码目录，真实文件在 worktree 兄弟
        // 目录里。先解析真实落点；解析不到才当作已清理返回哨兵。
        let real_path = resolve_existing_session_path(&session_path)
            .ok_or_else(|| "SESSION_FILE_MISSING".to_string())?;
        let content = std::fs::read_to_string(&real_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "SESSION_FILE_MISSING".to_string()
            } else {
                e.to_string()
            }
        })?;
        let lines: Vec<&str> = content.lines().filter(|l| !l.trim().is_empty()).collect();
        let all = if is_codex_format(&lines) {
            parse_codex_session(&lines)
        } else {
            parse_claude_session(&lines)
        };
        // offset 从文件末尾往前计：offset=0 取最后一页。
        let total = all.len();
        let end = total.saturating_sub(offset);
        let start = end.saturating_sub(limit);
        let messages = all.get(start..end).unwrap_or(&[]).to_vec();
        let has_more = start > 0;
        Ok(SessionPage {
            messages,
            total,
            has_more,
        })
    })
    .await
    .map_err(|e| format!("read_session_messages join error: {}", e))?
}

/// 修复存量任务里指向不存在主仓目录的 `claudeSessionPath`：扫 worktree 兄弟目录
/// 找到真实 jsonl，返回其绝对路径供前端回填。找不到（真已清理）返回 None。
#[tauri::command]
pub async fn repair_session_path(session_path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        Ok(resolve_existing_session_path(&session_path)
            .map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("repair_session_path join error: {}", e))?
}

fn is_codex_format(lines: &[&str]) -> bool {
    for line in lines.iter().take(10) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
            match val.get("type").and_then(|v| v.as_str()) {
                Some("session_meta") | Some("event_msg") => return true,
                _ => {}
            }
        }
    }
    false
}

fn parse_claude_session(lines: &[&str]) -> Vec<SessionMessage> {
    let mut messages = Vec::new();

    for line in lines {
        let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let Some(message) = val.get("message") else {
            continue;
        };

        match msg_type {
            "user" => {
                let parts = claude_user_content(message.get("content"));
                if !parts.is_empty() {
                    messages.push(SessionMessage {
                        role: "user".to_string(),
                        content: parts,
                    });
                }
            }
            "assistant" => {
                let parts = message
                    .get("content")
                    .and_then(|c| c.as_array())
                    .map(|arr| claude_assistant_blocks(arr))
                    .unwrap_or_default();
                if !parts.is_empty() {
                    messages.push(SessionMessage {
                        role: "assistant".to_string(),
                        content: parts,
                    });
                }
            }
            _ => {}
        }
    }

    messages
}

fn claude_user_content(content: Option<&serde_json::Value>) -> Vec<SessionContent> {
    match content {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
            vec![SessionContent::Text { text: s.clone() }]
        }
        Some(serde_json::Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|b| {
                if b.get("type").and_then(|v| v.as_str()) == Some("text") {
                    let text = b.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    if !text.trim().is_empty() {
                        return Some(SessionContent::Text {
                            text: text.to_string(),
                        });
                    }
                }
                None
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn claude_assistant_blocks(blocks: &[serde_json::Value]) -> Vec<SessionContent> {
    let mut parts = Vec::new();
    for block in blocks {
        match block.get("type").and_then(|v| v.as_str()) {
            Some("text") => {
                if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                    if !text.trim().is_empty() {
                        parts.push(SessionContent::Text {
                            text: text.to_string(),
                        });
                    }
                }
            }
            Some("tool_use") => {
                let id = block
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let name = block
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let input = block
                    .get("input")
                    .and_then(|v| serde_json::to_string_pretty(v).ok())
                    .unwrap_or_default();
                parts.push(SessionContent::ToolUse { id, name, input });
            }
            Some("thinking") => {
                if let Some(thinking) = block.get("thinking").and_then(|v| v.as_str()) {
                    if !thinking.trim().is_empty() {
                        parts.push(SessionContent::Thinking {
                            thinking: thinking.to_string(),
                        });
                    }
                }
            }
            _ => {}
        }
    }
    parts
}

fn parse_codex_session(lines: &[&str]) -> Vec<SessionMessage> {
    let mut messages: Vec<SessionMessage> = Vec::new();

    for line in lines {
        let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let event_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let payload = val.get("payload");

        match event_type {
            "event_msg" => {
                let payload_type = payload
                    .and_then(|p| p.get("type"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if payload_type == "user_message" {
                    let text = payload
                        .and_then(|p| p.get("message"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if !text.trim().is_empty() {
                        messages.push(SessionMessage {
                            role: "user".to_string(),
                            content: vec![SessionContent::Text {
                                text: text.to_string(),
                            }],
                        });
                    }
                }
            }
            "response_item" => {
                let payload_type = payload
                    .and_then(|p| p.get("type"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");

                match payload_type {
                    "message" => {
                        let role = payload
                            .and_then(|p| p.get("role"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if role != "assistant" {
                            continue;
                        }
                        let parts: Vec<SessionContent> = payload
                            .and_then(|p| p.get("content"))
                            .and_then(|v| v.as_array())
                            .map(|blocks| {
                                blocks
                                    .iter()
                                    .filter_map(|b| {
                                        let t = b.get("type").and_then(|v| v.as_str())?;
                                        if matches!(t, "output_text" | "text") {
                                            let text = b.get("text").and_then(|v| v.as_str())?;
                                            if !text.trim().is_empty() {
                                                return Some(SessionContent::Text {
                                                    text: text.to_string(),
                                                });
                                            }
                                        }
                                        None
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        if !parts.is_empty() {
                            if messages.last().map(|m| m.role.as_str()) == Some("assistant") {
                                messages.last_mut().unwrap().content.extend(parts);
                            } else {
                                messages.push(SessionMessage {
                                    role: "assistant".to_string(),
                                    content: parts,
                                });
                            }
                        }
                    }
                    "function_call" => {
                        let call_id = payload
                            .and_then(|p| p.get("call_id"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let name = payload
                            .and_then(|p| p.get("name"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let raw = payload
                            .and_then(|p| p.get("arguments"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("{}");
                        let input = serde_json::from_str::<serde_json::Value>(raw)
                            .ok()
                            .and_then(|v| serde_json::to_string_pretty(&v).ok())
                            .unwrap_or_else(|| raw.to_string());
                        let part = SessionContent::ToolUse {
                            id: call_id,
                            name,
                            input,
                        };
                        if messages.last().map(|m| m.role.as_str()) == Some("assistant") {
                            messages.last_mut().unwrap().content.push(part);
                        } else {
                            messages.push(SessionMessage {
                                role: "assistant".to_string(),
                                content: vec![part],
                            });
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    messages
}

// ── 会话摘要提取（供任务命名等上下文感知功能复用） ─────────────────────────────

/// 摘要提取允许读取的最大会话文件尺寸。超过该值直接返回 None，
/// 防止 100MB+ 长会话把整文件载入内存。
const MAX_SESSION_BYTES_FOR_SUMMARY: u64 = 50 * 1024 * 1024;

/// 摘要提取允许处理的最大行数。超过后只取头/尾各 `MAX_SESSION_LINES_FOR_SUMMARY / 2` 行，
/// 中间整段丢弃，避免 50MB 文件×几 MB JSON 行导致解析阶段峰值内存爆炸。
const MAX_SESSION_LINES_FOR_SUMMARY: usize = 20_000;

/// 校验前端传入的 session_path 是否合法：
/// - 必须绝对路径且文件存在
/// - canonicalize 后必须位于该 agent 允许的 session 根目录之内
///   （Claude: `~/.claude/projects/<encoded-project>/`；
///    Codex: `<project_path>/.codex/sessions/` 或 `~/.codex/sessions/`）
///
/// 这一关把死路径遍历——任意 `*.jsonl` 文件都不能被读取。
pub(crate) fn validate_session_path(
    session_path: &str,
    project_path: &str,
    is_codex: bool,
) -> Result<PathBuf, String> {
    let path = Path::new(session_path);
    if !path.is_absolute() {
        return Err("Session path must be absolute".into());
    }
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("Cannot resolve session path: {}", e))?;
    if !canonical.is_file() {
        return Err("Session path is not a regular file".into());
    }

    let allowed_roots: Vec<PathBuf> = if is_codex {
        codex_sessions_roots(project_path)
            .into_iter()
            .filter_map(|p| p.canonicalize().ok())
            .collect()
    } else {
        claude_sessions_dir_for_project(project_path)
            .and_then(|p| p.canonicalize().ok())
            .into_iter()
            .collect()
    };

    if allowed_roots.is_empty() {
        return Err("No allowed session roots are available for this agent".into());
    }
    if allowed_roots
        .iter()
        .any(|root| canonical.starts_with(root))
    {
        Ok(canonical)
    } else {
        Err(format!(
            "Session path is outside allowed session roots: {}",
            canonical.display()
        ))
    }
}

/// 读取并解析会话 JSONL，输出一段紧凑的纯文本摘要供 LLM 二次处理。
/// 超出 `budget_bytes` 时按"头 + 中间省略 + 尾"裁剪。
/// 当文件超过 `MAX_SESSION_BYTES_FOR_SUMMARY` 时返回 `None`，由调用方回退到仅 prompt 模式。
pub(crate) fn extract_session_summary_text(
    session_path: &str,
    budget_bytes: usize,
) -> Option<String> {
    let metadata = std::fs::metadata(session_path).ok()?;
    if metadata.len() > MAX_SESSION_BYTES_FOR_SUMMARY {
        return None;
    }

    // 使用 BufReader 流式读取；hard cap 行数，超过则丢弃中间段（仅留首尾各一半）。
    use std::io::BufRead;
    let file = File::open(session_path).ok()?;
    let reader = BufReader::new(file);
    let mut head: Vec<String> = Vec::new();
    let mut tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    let half = MAX_SESSION_LINES_FOR_SUMMARY / 2;
    for line in reader
        .lines()
        .map_while(Result::ok)
        .filter(|l| !l.trim().is_empty())
    {
        if head.len() < half {
            head.push(line);
        } else {
            tail.push_back(line);
            if tail.len() > half {
                tail.pop_front();
            }
        }
    }
    head.extend(tail);
    let lines = head;
    let line_refs: Vec<&str> = lines.iter().map(String::as_str).collect();

    let messages = if is_codex_format(&line_refs) {
        parse_codex_session(&line_refs)
    } else {
        parse_claude_session(&line_refs)
    };

    let formatted: Vec<String> = messages
        .iter()
        .filter_map(format_message_for_summary)
        .collect();
    if formatted.is_empty() {
        return None;
    }

    let total: usize = formatted.iter().map(|s| s.len() + 1).sum();
    if total <= budget_bytes {
        return Some(formatted.join("\n"));
    }

    // 头 + 尾切片
    let half = budget_bytes / 2;
    let mut head_msgs: Vec<&str> = Vec::new();
    let mut head_size = 0usize;
    for msg in &formatted {
        if head_size + msg.len() + 1 > half {
            break;
        }
        head_size += msg.len() + 1;
        head_msgs.push(msg.as_str());
    }

    let mut tail_msgs: Vec<&str> = Vec::new();
    let mut tail_size = 0usize;
    let head_count = head_msgs.len();
    for msg in formatted.iter().rev() {
        if tail_msgs.len() + head_count >= formatted.len() {
            break;
        }
        if tail_size + msg.len() + 1 > half {
            break;
        }
        tail_size += msg.len() + 1;
        tail_msgs.push(msg.as_str());
    }
    tail_msgs.reverse();

    let omitted = formatted.len() - head_count - tail_msgs.len();
    let head_text = head_msgs.join("\n");
    let tail_text = tail_msgs.join("\n");
    if omitted == 0 {
        Some(format!("{}\n{}", head_text, tail_text))
    } else {
        Some(format!(
            "{}\n... [{} messages omitted] ...\n{}",
            head_text, omitted, tail_text
        ))
    }
}

/// 仅保留 user / assistant 的纯文本块。tool_use 和 thinking 都丢弃：
/// - tool_use：长任务里能凑出几十上百次 Read/Bash，很容易把预算挤爆，
///             把真正有信号的对话文本挤到尾部裁剪窗口外。
/// - thinking：不属于"实际成果"，模型自言自语对命名无价值。
/// - tool_result：上游 parse_codex_session / parse_claude_session 已不会输出。
fn format_message_for_summary(msg: &SessionMessage) -> Option<String> {
    let role = match msg.role.as_str() {
        "user" => "[user]",
        "assistant" => "[assistant]",
        _ => return None,
    };

    let mut parts: Vec<String> = Vec::new();
    for block in &msg.content {
        if let SessionContent::Text { text } = block {
            let cleaned = truncate_summary_chars(text, 400);
            if !cleaned.is_empty() {
                parts.push(cleaned);
            }
        }
    }

    if parts.is_empty() {
        return None;
    }
    Some(format!("{} {}", role, parts.join(" ")))
}

fn truncate_summary_chars(s: &str, max_chars: usize) -> String {
    let collapsed: String = s
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push('…');
    out
}

// ── 会话文件工具函数 ──────────────────────────────────────────────────────────

/// Strip ANSI escape sequences so we can do plain-text matching.
fn strip_ansi(s: &str) -> String {
    let mut result = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some(&'[') => {
                    chars.next(); // consume '['
                                  // consume until a byte that terminates a CSI sequence (ASCII letter)
                    while let Some(&c2) = chars.peek() {
                        chars.next();
                        if c2.is_ascii_alphabetic() {
                            break;
                        }
                    }
                }
                _ => {
                    chars.next(); // skip the char after bare ESC
                }
            }
        } else {
            result.push(c);
        }
    }
    result
}

fn is_uuid_like(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 5
        && parts[0].len() == 8
        && parts[1].len() == 4
        && parts[2].len() == 4
        && parts[3].len() == 4
        && parts[4].len() == 12
        && parts
            .iter()
            .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn find_claude_session_file(session_id: &str, project_path: &str) -> Option<PathBuf> {
    let sessions_dir = claude_sessions_dir_for_project(project_path)?;

    // Fast path: UUID session IDs map directly to filenames.
    if is_uuid_like(session_id) {
        let file = sessions_dir.join(format!("{}.jsonl", session_id));
        if file.exists() {
            return Some(file);
        }
        // 兜底:Claude Code 的 jsonl 跟随 agent cwd 编码目录。会话中途进入
        // .claude/worktrees/<name> 时整个文件被搬到
        // `<encoded-main>--claude-worktrees-<name>` 这样的兄弟目录,任务结束后
        // 停在那里。按主目录编码前缀扫描兄弟目录找同名 uuid。
        return find_claude_session_in_sibling_dirs(&sessions_dir, session_id);
    }

    // Slow path: human-readable slug — scan file contents for a matching
    // `custom-title` or `agent-name` record written by the model.
    let entries = std::fs::read_dir(&sessions_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        if slug_matches_session_file(&path, session_id) {
            return Some(path);
        }
    }
    None
}

/// 在 `~/.claude/projects/` 下按 `<encoded-main>-` 前缀扫描兄弟编码目录,
/// 查找同名 `<session_id>.jsonl`。覆盖 worktree(`--claude-worktrees-<name>`)
/// 及其他 cwd 子路径编码目录。命中多个时取最近修改的(同 uuid 理论上只有一份,
/// 防御历史残留)。
fn find_claude_session_in_sibling_dirs(main_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let projects_root = main_dir.parent()?;
    let main_name = main_dir.file_name()?.to_str()?;
    let prefix = format!("{}-", main_name);
    let file_name = format!("{}.jsonl", session_id);

    let mut best: Option<PathBuf> = None;
    for entry in std::fs::read_dir(projects_root).ok()?.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with(&prefix) {
            continue;
        }
        let candidate = dir.join(&file_name);
        if !candidate.is_file() {
            continue;
        }
        let newer = match &best {
            Some(cur) => session_modified_at(&candidate) > session_modified_at(cur),
            None => true,
        };
        if newer {
            best = Some(candidate);
        }
    }
    best
}

/// 解析存量 `claudeSessionPath` 的真实落点。历史上任务在 worktree 里跑时，Claude
/// 按进程 cwd 把 jsonl 写进 `<主仓编码>--claude-worktrees-<name>` 兄弟目录，但 nezha
/// 却把 sessionPath 记成主仓编码目录下的路径（从不存在）。原路径存在则直接返回；
/// 否则取文件名 uuid，按 sibling 目录扫描回退到真实文件。
///
/// 仅处理 Claude 路径（文件名为 uuid 且父目录在 `.claude/projects` 形态下）；Codex
/// 会话不落 worktree 兄弟目录，原路径缺失即视为已清理，返回 None。
pub(crate) fn resolve_existing_session_path(session_path: &str) -> Option<PathBuf> {
    let path = Path::new(session_path);
    if path.exists() {
        return Some(path.to_path_buf());
    }
    let session_id = path.file_stem().and_then(|s| s.to_str())?;
    if !is_uuid_like(session_id) {
        return None;
    }
    let main_dir = path.parent()?;
    find_claude_session_in_sibling_dirs(main_dir, session_id)
}

/// Returns true if `path` is a Claude session JSONL that contains a
/// `custom-title` or `agent-name` record matching `slug`.
fn slug_matches_session_file(path: &Path, slug: &str) -> bool {
    use std::io::BufRead;
    let file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let type_str = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        if matches!(type_str, "custom-title" | "agent-name") {
            let name = v
                .get("customTitle")
                .or_else(|| v.get("agentName"))
                .and_then(|n| n.as_str())
                .unwrap_or("");
            if name == slug {
                return true;
            }
        }
    }
    false
}

fn find_codex_session_file(session_id: &str, project_path: &str) -> Option<PathBuf> {
    let suffix = format!("-{}.jsonl", session_id);
    let files = collect_session_files_from_roots(&codex_sessions_roots(project_path));
    files
        .into_iter()
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.ends_with(&suffix))
                .unwrap_or(false)
        })
        .max_by_key(|p| session_modified_at(p))
}

// ── /status-based session discovery ──────────────────────────────────────────

/// 从 Claude Code 的 `/status` 输出中提取 Session ID。
/// 输出示例: "Session ID: 1aee0948-e0f2-4ad1-b710-ba236fab378a"
fn extract_claude_status_session_id(output: &str) -> Option<String> {
    let clean = strip_ansi(output);
    // Use find() instead of line-by-line matching because Claude Code renders /status
    // using cursor-positioning escape sequences, which collapse multiple lines into one
    // after ANSI stripping (no \r\n between positioned text fragments).
    let pos = clean.find("Session ID:")?;
    let after = clean[pos + "Session ID:".len()..].trim_start();
    let id: String = after
        .chars()
        .take_while(|c| c.is_ascii_hexdigit() || *c == '-')
        .collect();
    if is_uuid_like(&id) { Some(id) } else { None }
}

/// 从 Codex 的 `/status` 输出中提取 Session ID。
/// 输出示例: "│  Session:                     019d247a-2a83-76f3-b5c6-e4a59955af3f  │"
///
/// Codex renders /status using cursor-positioning escape sequences, which collapse
/// multiple lines into one after ANSI stripping (same issue as Claude Code).
/// Use find() instead of line-by-line matching to handle both cases.
fn extract_codex_status_session_id(output: &str) -> Option<String> {
    let clean = strip_ansi(output);
    // 先过滤掉盒状边框字符，再用 find() 搜索 "Session:" 关键词，
    // 避免光标定位序列导致多行塌缩成一行后 lines() 无法匹配的问题
    let stripped: String = clean
        .chars()
        .filter(|c| !matches!(*c, '│' | '╭' | '╰' | '─' | '╮' | '╯' | '├' | '┤'))
        .collect();
    let pos = stripped.find("Session:")?;
    let after = stripped[pos + "Session:".len()..].trim_start();
    let id: String = after
        .chars()
        .take_while(|c| c.is_ascii_hexdigit() || *c == '-')
        .collect();
    if is_uuid_like(&id) { Some(id) } else { None }
}

/// 轮询最多 5 秒，直到会话文件出现。
fn wait_for_session_file(session_id: &str, project_path: &str, is_codex: bool) -> Option<PathBuf> {
    for _ in 0..50 {
        let path = if is_codex {
            find_codex_session_file(session_id, project_path)
        } else {
            find_claude_session_file(session_id, project_path)
        };
        if path.is_some() {
            return path;
        }
        thread::sleep(Duration::from_millis(100));
    }
    None
}

/// 在 Session ID 确认后注册会话信息，并开始监视文件。
pub(crate) fn register_and_watch_session(
    app: &AppHandle,
    task_id: &str,
    session_id: &str,
    project_path: &str,
    is_codex: bool,
) {
    let path = match wait_for_session_file(session_id, project_path, is_codex) {
        Some(p) => p,
        None => return,
    };
    let path_string = path.to_string_lossy().into_owned();

    if !claim_session_path(app, &path_string) {
        return;
    }

    if is_codex {
        let tm = app.state::<TaskManager>();
        tm.codex_sessions.lock().insert(
            task_id.to_string(),
            CodexSessionInfo {
                session_id: session_id.to_string(),
                session_path: path_string.clone(),
            },
        );

        let _ = app.emit(
            "task-session",
            serde_json::json!({
                "task_id": task_id,
                "session_id": session_id,
                "session_path": path_string
            }),
        );

        let app_clone = app.clone();
        let tid = task_id.to_string();
        let pp = PathBuf::from(project_path);
        thread::spawn(move || watch_codex_session(app_clone, tid, path, pp));
    } else {
        register_claude_session_at_path(app, task_id, session_id, path);
    }
}

/// 已知 claude jsonl 路径时注册会话并开始监视（claude / happy 共用）。
/// happy 模式必须走这里：用 happy 日志给出的权威 transcript_path，绕开
/// `claude_sessions_dir_for_project` 的路径推导——happy 的 jsonl 目录基于
/// cwd 的 realpath 编码（macOS /tmp→/private/tmp），按 project_path 推导会找不到。
pub(crate) fn register_claude_session_at_path(
    app: &AppHandle,
    task_id: &str,
    session_id: &str,
    path: PathBuf,
) {
    let path_string = path.to_string_lossy().into_owned();
    if !claim_session_path(app, &path_string) {
        return;
    }
    {
        let tm = app.state::<TaskManager>();
        tm.claude_sessions.lock().insert(
            task_id.to_string(),
            ClaudeSessionInfo {
                session_id: session_id.to_string(),
                session_path: path_string.clone(),
                is_placeholder: false,
            },
        );
    }
    let _ = app.emit(
        "task-session",
        serde_json::json!({
            "task_id": task_id,
            "session_id": session_id,
            "session_path": path_string
        }),
    );
    let app_clone = app.clone();
    let tid = task_id.to_string();
    thread::spawn(move || watch_claude_session(app_clone, tid, path));
}

/// happy 模式专属会话发现：解析 `~/.happy/logs/*.log` 的 SessionStart hook 行。
/// happy 会拦截 `--settings`（hook 注入）与 `/status`，两条现成路径都失效，故只能解析日志。
///
/// 拿到后做两件事：
/// 1. claude `session_id`（uuid）+ transcript → 复用 `register_and_watch_session`
///    走标准 claude 回放路径（happy 跑的就是 claude jsonl）。
/// 2. happy 自己的 cuid（`Session created` 行）→ emit `task-happy-session`，
///    前端存为 `happySessionId` 供 `happy resume <id>` 使用。
pub(crate) fn spawn_happy_session_watcher(app: AppHandle, task_id: String, project_path: String) {
    thread::spawn(move || {
        let logs_dir = match crate::platform::home_dir() {
            Some(h) => h.join(".happy").join("logs"),
            None => return,
        };
        // macOS 下 hook 行的 cwd 是 realpath（/tmp → /private/tmp），两边都归一化再比较。
        let want_cwd = canonical_or_self(&project_path);
        let started = SystemTime::now();
        // happy 可能在启动后 1-2 分钟才把 claude session 从临时 id 切到落盘 id，
        // 故放宽到 120s（原 30s 等不到换 id 场景）。
        let deadline = Instant::now() + Duration::from_secs(120);
        let mut cuid_sent = false;
        loop {
            // happy resume 只需 cuid，与 claude transcript 落盘无关：一旦扫到就立即
            // emit（仅一次），不等 transcript 落盘。否则 transcript 迟迟不落盘时
            // happySessionId 永远为空，resume 按钮不显示。
            if !cuid_sent {
                if let Some(id) = scan_happy_cuid(&logs_dir, &want_cwd, started) {
                    let _ = app.emit(
                        "task-happy-session",
                        serde_json::json!({ "task_id": task_id, "happy_session_id": id }),
                    );
                    cuid_sent = true;
                }
            }
            if let Some((hook, _)) = scan_happy_logs(&logs_dir, &want_cwd, started) {
                // claude uuid + 权威 transcript_path 走标准回放注册（保持落盘门槛）。
                // 用 hook 的 transcript_path 而非路径推导——happy 的 jsonl 目录基于
                // cwd realpath 编码，按 project_path 推导会落到错误目录。
                register_claude_session_at_path(
                    &app,
                    &task_id,
                    &hook.session_id,
                    PathBuf::from(&hook.transcript_path),
                );
                return;
            }
            if Instant::now() > deadline {
                return; // 兜底：放弃发现，任务仍正常结束
            }
            thread::sleep(Duration::from_millis(500));
        }
    });
}

/// 单个日志文件的解析结果：匹配 cwd 的 hook 列表（按出现顺序）、
/// changed 链最新 new id、happy cuid。纯解析，不碰文件系统，便于单测。
pub(crate) struct HappyLogParse {
    pub(crate) hooks: Vec<HappyHook>,
    pub(crate) latest_changed_id: Option<String>,
    pub(crate) happy_id: Option<String>,
}

/// 纯解析单个 happy 日志内容：抽取所有匹配 `want_cwd` 的 hook、
/// 最新的 `Claude session ID changed` 目标 id、happy cuid。
pub(crate) fn parse_happy_log_content(content: &str, want_cwd: &str) -> HappyLogParse {
    let mut hooks = Vec::new();
    let mut latest_changed_id = None;
    let mut happy_id = None;
    for line in content.lines() {
        if happy_id.is_none() {
            if let Some(id) = parse_happy_session_created(line) {
                happy_id = Some(id);
            }
        }
        if let Some(id) = parse_happy_session_changed(line) {
            latest_changed_id = Some(id); // 始终采信最新一次切换
        }
        if let Some(hook) = parse_happy_hook_line(line) {
            if canonical_or_self(&hook.cwd) == want_cwd {
                hooks.push(hook);
            }
        }
    }
    HappyLogParse {
        hooks,
        latest_changed_id,
        happy_id,
    }
}

/// 从一组候选 hook 中选出权威 hook：transcript 必须已落盘（happy 早期会先报
/// 一个从不落盘的临时 session）。优先选 id == 最新 changed id 的；否则回退到
/// 最后一个 transcript 已落盘的 hook。全都未落盘 → None（调用方继续轮询）。
fn pick_landed_hook(parse: &HappyLogParse, exists: &dyn Fn(&str) -> bool) -> Option<HappyHook> {
    if let Some(target) = &parse.latest_changed_id {
        if let Some(hook) = parse
            .hooks
            .iter()
            .rev()
            .find(|h| &h.session_id == target && exists(&h.transcript_path))
        {
            return Some(hook.clone());
        }
    }
    parse
        .hooks
        .iter()
        .rev()
        .find(|h| exists(&h.transcript_path))
        .cloned()
}

/// 从解析结果中取 happy cuid，用于 `happy resume <cuid>`。
///
/// 与 `pick_landed_hook` 的落盘门槛解耦：happy resume 只依赖 cuid，
/// 跟 claude transcript 是否落盘无关。仅要求日志里存在 cwd 匹配的 hook
/// （证明该日志属于本任务），避免误认其它任务日志里的 cuid。
fn pick_happy_cuid(parse: &HappyLogParse) -> Option<String> {
    if parse.hooks.is_empty() {
        return None;
    }
    parse.happy_id.clone()
}

/// canonicalize 失败（路径暂不存在等）时回退原值，避免发现彻底失败。
fn canonical_or_self(path: &str) -> String {
    fs::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string())
}

/// transcript 文件已落盘判定：存在且非空。happy 早期临时 session 的 jsonl
/// 从不创建，凭此过滤掉废弃 id。
fn transcript_landed(path: &str) -> bool {
    fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false)
}

/// 扫描 logs 目录：返回 (权威 hook, 同文件内的 happy cuid)。
/// 只认 transcript 已落盘的最新 hook；跨文件取 mtime 最新者。
fn scan_happy_logs(
    logs_dir: &Path,
    want_cwd: &str,
    started: SystemTime,
) -> Option<(HappyHook, Option<String>)> {
    let entries = fs::read_dir(logs_dir).ok()?;
    let mut newest: Option<(SystemTime, HappyHook, Option<String>)> = None;
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let Ok(mtime) = meta.modified() else { continue };
        if mtime < started {
            continue;
        }
        let Ok(content) = fs::read_to_string(e.path()) else {
            continue;
        };
        let parse = parse_happy_log_content(&content, want_cwd);
        if let Some(hook) = pick_landed_hook(&parse, &|p| transcript_landed(p)) {
            let take = match &newest {
                Some((t, _, _)) => mtime > *t,
                None => true,
            };
            if take {
                newest = Some((mtime, hook, parse.happy_id));
            }
        }
    }
    newest.map(|(_, hook, id)| (hook, id))
}

/// 扫描 logs 目录只为取 happy cuid（不要求 transcript 落盘）。
/// 跨文件取 mtime 最新、且含 cwd 匹配 hook 的文件的 cuid。
fn scan_happy_cuid(logs_dir: &Path, want_cwd: &str, started: SystemTime) -> Option<String> {
    let entries = fs::read_dir(logs_dir).ok()?;
    let mut newest: Option<(SystemTime, String)> = None;
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let Ok(mtime) = meta.modified() else { continue };
        if mtime < started {
            continue;
        }
        let Ok(content) = fs::read_to_string(e.path()) else {
            continue;
        };
        let parse = parse_happy_log_content(&content, want_cwd);
        if let Some(cuid) = pick_happy_cuid(&parse) {
            let take = match &newest {
                Some((t, _)) => mtime > *t,
                None => true,
            };
            if take {
                newest = Some((mtime, cuid));
            }
        }
    }
    newest.map(|(_, cuid)| cuid)
}

/// 监听 PTY 输出流，通过 `/status` 响应获取 Session ID。
/// Claude 启动后 1.5 秒发送 `/status`；Codex 则在收到首个输出后再等待 1 秒，
/// 避免 session 尚未创建时过早查询。
fn should_send_status_command(
    status_sent: bool,
    is_codex: bool,
    start_elapsed: Duration,
    first_output_elapsed: Option<Duration>,
) -> bool {
    if status_sent {
        return false;
    }

    if is_codex {
        first_output_elapsed
            .map(|elapsed| elapsed >= Duration::from_secs(1))
            .unwrap_or(false)
            // 兜底：若 Codex 长时间无输出，也不要无限等待
            || start_elapsed >= Duration::from_secs(8)
    } else {
        start_elapsed >= Duration::from_millis(1500)
    }
}

fn send_status_command(app: &AppHandle, task_id: &str, is_codex: bool) {
    if is_codex {
        // Codex 有自动补全菜单，需先输入 /status 触发菜单，
        // 再延迟发送 \r 选中执行；两次写入之间释放锁，避免长时间持锁
        {
            let tm = app.state::<TaskManager>();
            let mut writers = tm.pty_writers.lock();
            if let Some(writer) = writers.get_mut(task_id) {
                let _ = writer.write_all(b"/status");
                let _ = writer.flush();
            }
        }
        thread::sleep(Duration::from_millis(100));
        {
            let tm = app.state::<TaskManager>();
            let mut writers = tm.pty_writers.lock();
            if let Some(writer) = writers.get_mut(task_id) {
                let _ = writer.write_all(b"\r");
                let _ = writer.flush();
            }
        }
    } else {
        let tm = app.state::<TaskManager>();
        let mut writers = tm.pty_writers.lock();
        if let Some(writer) = writers.get_mut(task_id) {
            let _ = writer.write_all(b"/status\r");
            let _ = writer.flush();
        }
    }
}

/// 空 prompt Claude 启动专用：立刻按预置 UUID 注册并广播 session id，
/// 后台等真实 jsonl 文件出现后再 attach 监听。
/// 最长 2 分钟或任务结束，避免线程长期挂着。
///
/// 注入的 `claude_sessions` 条目以 `is_placeholder: true` 标记，`is_task_active`
/// 和 `finalize_task_exit::had_agent_session` 都会跳过；文件出现后升级为真，
/// 任何退出路径都会清理占位条目和 claimed 路径。
fn spawn_claude_lazy_session_attach(
    app: AppHandle,
    task_id: String,
    session_id: String,
    project_path: String,
) {
    thread::spawn(move || {
        let Some(sessions_dir) = claude_sessions_dir_for_project(&project_path) else {
            return;
        };
        let expected = sessions_dir.join(format!("{}.jsonl", session_id));
        let path_string = expected.to_string_lossy().into_owned();

        if !claim_session_path(&app, &path_string) {
            return;
        }

        {
            let tm = app.state::<TaskManager>();
            tm.claude_sessions.lock().insert(
                task_id.clone(),
                ClaudeSessionInfo {
                    session_id: session_id.clone(),
                    session_path: path_string.clone(),
                    is_placeholder: true,
                },
            );
        }

        let _ = app.emit(
            "task-session",
            serde_json::json!({
                "task_id": task_id,
                "session_id": session_id,
                "session_path": path_string,
            }),
        );

        // 后台等文件真正出现（500ms × 240 = 2 分钟，或任务结束）。
        let mut attached = false;
        for _ in 0..240 {
            // child_handles 是判断进程存活的唯一可靠信号；这里不能用 is_task_active，
            // 因为我们刚注入的占位条目会被它跳过（设计如此），改成直接看进程在不在更准确。
            let alive = {
                let tm = app.state::<TaskManager>();
                let handles = tm.child_handles.lock();
                handles.contains_key(&task_id)
            };
            if !alive {
                break;
            }
            if expected.exists() {
                // 升级为真：placeholder 翻成 false，让 is_task_active / had_agent_session
                // 重新识别为有效会话。
                {
                    let tm = app.state::<TaskManager>();
                    let mut sessions = tm.claude_sessions.lock();
                    if let Some(info) = sessions.get_mut(&task_id) {
                        info.is_placeholder = false;
                    }
                }
                attached = true;
                watch_claude_session(app.clone(), task_id.clone(), expected.clone());
                break;
            }
            thread::sleep(Duration::from_millis(500));
        }

        // 文件出现 → watch_claude_session 已接管，claude_sessions 条目交给
        // finalize_task_exit 在任务退出时清理。
        if attached {
            return;
        }

        // 否则（超时 / 任务退出）：清理占位条目和 claimed 路径，避免泄漏。
        let tm = app.state::<TaskManager>();
        let removed = tm.claude_sessions.lock().remove(&task_id);
        if let Some(info) = removed {
            if info.is_placeholder {
                tm.claimed_session_paths.lock().remove(&info.session_path);
            } else {
                // 极少数情况：placeholder 已被外部翻成 false 但 attached 仍为 false
                // （例如 watch 启动失败）。把它还原回 sessions，避免吞掉真实条目。
                tm.claude_sessions.lock().insert(task_id.clone(), info);
            }
        }
    });
}

/// 监听 PTY 输出流，通过 `/status` 响应获取 Session ID。
/// Claude 启动后 1.5 秒发送 `/status`；Codex 则在收到首个输出后再等待 1 秒，
/// 避免 session 尚未创建时过早查询。
///
/// 当 `pre_session_id` 为 `Some` 时（Claude >= 2.1.87），跳过 `/status` 发现，
/// 直接使用预置 session id 注册会话文件。若文件在超时内未出现，自动回退到 `/status` 流程。
pub(crate) fn spawn_status_session_watcher(
    app: AppHandle,
    task_id: String,
    project_path: String,
    is_codex: bool,
    rx: mpsc::Receiver<String>,
    pre_session_id: Option<String>,
    prompt_empty: bool,
) {
    // ── Claude 空 prompt 快速路径：session id 已知，文件 lazy 等 ──
    // 空 prompt 启动时 Claude 进入 REPL，要等用户实际发出首条消息才落盘 session 文件，
    // 走标准路径 wait_for_session_file 必然超时；这里直接用预生成 UUID 立刻广播，
    // 后台再无限等文件出现后 attach 监听。
    if let Some(ref sid) = pre_session_id {
        if !is_codex && prompt_empty {
            spawn_claude_lazy_session_attach(app, task_id, sid.clone(), project_path);
            return;
        }
    }

    // ── Claude >= 2.1.87 快速路径：预置 session id，不发 /status ──
    if let Some(ref sid) = pre_session_id {
        if !is_codex {
            let app2 = app.clone();
            let tid2 = task_id.clone();
            let pp2 = project_path.clone();
            let sid2 = sid.clone();
            thread::spawn(move || {
                // 等待 Claude 创建 session 文件，最长 10 秒
                register_and_watch_session(&app2, &tid2, &sid2, &pp2, false);

                // 如果 register_and_watch_session 无法找到文件（内部 wait_for_session_file 超时），
                // 检查是否已经成功注册；若未注册则回退到旧的 /status 流程。
                let registered = {
                    let tm = app2.state::<TaskManager>();
                    let sessions = tm.claude_sessions.lock();
                    sessions
                        .get(&tid2)
                        .map(|info| !info.session_path.is_empty())
                        .unwrap_or(false)
                };
                if registered {
                    return; // 成功，rx 仍会被 drop 但不影响 pty_reader
                }

                // 回退：启动旧的 /status 流程
                run_status_session_watcher(app2, tid2, pp2, false, rx);
            });
            return;
        }
    }

    // ── 原始路径：Codex 或 Claude < 2.1.87 ──
    thread::spawn(move || {
        run_status_session_watcher(app, task_id, project_path, is_codex, rx);
    });
}

/// 旧的 /status 轮询流程：Codex 始终走此路径，Claude < 2.1.87 也走此路径。
fn run_status_session_watcher(
    app: AppHandle,
    task_id: String,
    project_path: String,
    is_codex: bool,
    rx: mpsc::Receiver<String>,
) {
        let start_time = Instant::now();
        let mut status_sent = false;
        let mut status_sent_at: Option<Instant> = None;
        let mut status_send_count: u32 = 0;
        let mut first_output_at = None;
        let mut accumulated = String::new();
        // 发送 /status 后的独立缓冲，避免大量输出将 /status 响应挤出裁剪窗口
        let mut status_response_buf = String::new();
        let mut collecting_response = false;

        loop {
            if !is_task_active(&app, &task_id) {
                break;
            }

            let should_send_status = should_send_status_command(
                status_sent,
                is_codex,
                start_time.elapsed(),
                first_output_at.map(|instant: Instant| instant.elapsed()),
            );

            // 首次发送或重试：若已发送但 3 秒内未提取到 Session ID，则再发一次。
            // Codex 在 session 创建前 /status 不含 Session 字段，需要在任务真正开始后重试。
            // 最多重试 5 次（含首次发送），避免对长时间无法解析的任务持续干扰 PTY 输入流。
            let should_retry = status_sent
                && status_send_count < 5
                && status_sent_at
                    .map(|t| t.elapsed() >= Duration::from_secs(3))
                    .unwrap_or(false);

            if should_send_status || should_retry {
                status_sent = true;
                status_send_count += 1;
                status_sent_at = Some(Instant::now());
                collecting_response = true;
                status_response_buf.clear();
                send_status_command(&app, &task_id, is_codex);
            }

            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(chunk) => {
                    if is_codex && first_output_at.is_none() {
                        first_output_at = Some(Instant::now());
                    }
                    accumulated.push_str(&chunk);
                    // 限制缓冲区大小，防止内存占用过大
                    if accumulated.len() > 65536 {
                        let trim = accumulated.len() - 32768;
                        accumulated.drain(..trim);
                    }

                    // /status 发送后，额外收集响应到独立缓冲（最多 8KB），
                    // 避免主缓冲裁剪把 Session ID 丢掉
                    if collecting_response {
                        status_response_buf.push_str(&chunk);
                        if status_response_buf.len() > 8192 {
                            collecting_response = false;
                        }
                    }

                    let session_id = if is_codex {
                        extract_codex_status_session_id(&status_response_buf)
                            .or_else(|| extract_codex_status_session_id(&accumulated))
                    } else {
                        extract_claude_status_session_id(&status_response_buf)
                            .or_else(|| extract_claude_status_session_id(&accumulated))
                    };

                    if let Some(sid) = session_id {
                        register_and_watch_session(&app, &task_id, &sid, &project_path, is_codex);
                        // Claude Code 的 /status 以全屏面板形式展示，需发送 ESC 关闭；
                        // Codex 无此面板，无需处理
                        if !is_codex {
                            let tm = app.state::<TaskManager>();
                            let mut writers = tm.pty_writers.lock();
                            if let Some(writer) = writers.get_mut(&task_id) {
                                let _ = writer.write_all(b"\x1b");
                                let _ = writer.flush();
                            }
                        }
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
}

/// 供 `resume_task` 使用:根据已知的 session_id 查找会话文件并开始监视。
pub(crate) fn spawn_resume_session_watcher(
    app: AppHandle,
    task_id: String,
    project_path: String,
    session_id: String,
    is_codex: bool,
) {
    thread::spawn(move || {
        register_and_watch_session(&app, &task_id, &session_id, &project_path, is_codex);
    });
}

/// resume 前解析真实工作目录:Claude Code 的 `--resume <uuid>` 只在
/// 「当前 cwd 对应的编码目录」里找会话。若会话中途进入 worktree,jsonl 已被
/// 搬到 worktree 编码目录,必须用会话内最后一条记录的 cwd 作为 resume 的
/// 工作目录才能找到会话。文件仍在主目录编码路径时返回 None(按 project_path 恢复)。
pub(crate) fn resolve_claude_resume_cwd(session_id: &str, project_path: &str) -> Option<String> {
    let main_dir = claude_sessions_dir_for_project(project_path)?;
    if !is_uuid_like(session_id) {
        return None;
    }
    // 主目录已有该会话:无需改 cwd。
    if main_dir.join(format!("{}.jsonl", session_id)).exists() {
        return None;
    }
    let path = find_claude_session_in_sibling_dirs(&main_dir, session_id)?;
    let cwd = last_cwd_in_session_file(&path)?;
    // worktree 仍在:用会话真实 cwd(worktree 子目录)启动,claude 在该编码目录能找到。
    if cwd != project_path
        && Path::new(&cwd).is_dir()
        && Path::new(&cwd).starts_with(project_path)
    {
        return Some(cwd);
    }
    // worktree 已删(或会话末尾 cwd 已切回主仓):jsonl 滞留在 worktree 编码目录,
    // claude `--resume` 在主仓编码目录查不到 → "No conversation found"。把文件归位
    // 到主仓编码目录,用 project_path 启动即可命中。归位失败则回退原逻辑。
    let dest = main_dir.join(format!("{}.jsonl", session_id));
    if let Err(e) = relocate_session_into_main_dir(&path, &dest) {
        eprintln!("[resume] relocate session {} into main dir failed: {}", session_id, e);
    }
    None
}

/// 把滞留在 worktree 编码目录的会话 jsonl 归位到主仓编码目录,让 claude `--resume`
/// 在 project_path cwd 下能原生找到。优先 rename(同盘原子),跨盘失败回退 copy。
/// 目标已存在则视为已归位,直接成功。
fn relocate_session_into_main_dir(src: &Path, dest: &Path) -> std::io::Result<()> {
    if dest.exists() {
        return Ok(());
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(src, dest) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dest)?;
            Ok(())
        }
    }
}

/// 读取会话 jsonl 中最后一条带 `cwd` 字段的记录。文件按 64KB 尾部窗口读取,
/// 避免大会话全量载入。
fn last_cwd_in_session_file(path: &Path) -> Option<String> {
    const TAIL_WINDOW: u64 = 64 * 1024;
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_WINDOW);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = String::new();
    file.read_to_string(&mut buf).ok()?;
    for line in buf.lines().rev() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(cwd) = v.get("cwd").and_then(serde_json::Value::as_str) {
            if !cwd.is_empty() {
                return Some(cwd.to_string());
            }
        }
    }
    None
}

// ── Markdown export ──────────────────────────────────────────────────────────
/// 导出允许处理的会话文件最大尺寸（200MB）。超过则拒绝，避免一次性 read_to_string
/// 把进程拉爆。此限制比 summary 的 50MB 更宽松，因为导出是用户主动触发、单次操作。
const MAX_SESSION_BYTES_FOR_EXPORT: u64 = 200 * 1024 * 1024;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTaskMeta {
    pub name: Option<String>,
    pub prompt: String,
    pub agent: String,
    pub created_at: i64,
    pub session_id: Option<String>,
    pub worktree_branch: Option<String>,
    pub base_branch: Option<String>,
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub failure_reason: Option<String>,
}

#[tauri::command]
pub async fn export_session_markdown(
    session_path: String,
    project_path: String,
    is_codex: bool,
    output_path: String,
    task_meta: ExportTaskMeta,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        export_session_markdown_inner(
            &session_path,
            &project_path,
            is_codex,
            &output_path,
            &task_meta,
        )
    })
    .await
    .map_err(|e| format!("Join error: {}", e))?
}

fn export_session_markdown_inner(
    session_path: &str,
    project_path: &str,
    is_codex: bool,
    output_path: &str,
    meta: &ExportTaskMeta,
) -> Result<(), String> {
    let canonical = validate_session_path(session_path, project_path, is_codex)?;
    let canonical_out = validate_export_output_path(output_path)?;

    let metadata = fs::metadata(&canonical)
        .map_err(|e| format!("Cannot read session metadata: {}", e))?;
    if metadata.len() > MAX_SESSION_BYTES_FOR_EXPORT {
        return Err(format!(
            "Session file is too large to export ({} MB > {} MB limit)",
            metadata.len() / 1024 / 1024,
            MAX_SESSION_BYTES_FOR_EXPORT / 1024 / 1024
        ));
    }

    // 按行读取 JSONL：避免 `read_to_string` + `lines().collect()` 的临时双份持有
    // （整段 String + 切片 Vec<&str>）。真正的流式解析需要重写 parse_*_session
    // （它们消费 &[&str]），收益不抵复杂度。
    let session_file = File::open(&canonical)
        .map_err(|e| format!("Cannot open session file: {}", e))?;
    let mut lines: Vec<String> = Vec::new();
    for line in BufReader::new(session_file).lines() {
        let line = line.map_err(|e| format!("Cannot read session file: {}", e))?;
        if !line.trim().is_empty() {
            lines.push(line);
        }
    }
    let line_refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let messages = if is_codex_format(&line_refs) {
        parse_codex_session(&line_refs)
    } else {
        parse_claude_session(&line_refs)
    };

    // 直接写到 BufWriter，避免先构建一整段 Markdown String 再 write。
    let out_file = File::create(&canonical_out)
        .map_err(|e| format!("Cannot create markdown file: {}", e))?;
    let mut writer = BufWriter::new(out_file);
    write_export_markdown(&mut writer, meta, &messages)
        .map_err(|e| format!("Cannot write markdown file: {}", e))?;
    writer
        .flush()
        .map_err(|e| format!("Cannot flush markdown file: {}", e))?;
    Ok(())
}

/// 校验前端通过 IPC 传入的导出目标路径。
///
/// 即便 UI 走的是 Tauri save dialog，恶意前端也可以绕过 dialog 直接 invoke 该命令，
/// 因此必须在后端做防御性校验（参考 AGENTS.md「接受路径参数的 Tauri 命令必须验证
/// 路径合法性」）。规则：
/// - 必须为绝对路径
/// - 必须以 `.md` 结尾（与 save dialog 的 filter 对齐）
/// - 父目录必须存在并可 canonicalize（防止 symlink 链路绕过）
fn validate_export_output_path(output_path: &str) -> Result<PathBuf, String> {
    let path = Path::new(output_path);
    if !path.is_absolute() {
        return Err("Output path must be absolute".into());
    }
    let has_md_ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !has_md_ext {
        return Err("Output path must end with .md".into());
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Output path has no parent directory".to_string())?;
    let canonical_parent = parent
        .canonicalize()
        .map_err(|e| format!("Cannot resolve output directory: {}", e))?;
    if !canonical_parent.is_dir() {
        return Err("Output directory does not exist".into());
    }
    let file_name = path
        .file_name()
        .ok_or_else(|| "Output path has no file name".to_string())?;
    Ok(canonical_parent.join(file_name))
}

fn write_export_markdown<W: Write>(
    out: &mut W,
    meta: &ExportTaskMeta,
    messages: &[SessionMessage],
) -> std::io::Result<()> {
    // Title — name 或 prompt 可能含换行/制表符，需先 sanitize 压成单行，避免把后续结构撑歪。
    let title_raw = meta
        .name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or(&meta.prompt);
    writeln!(out, "# {}\n", sanitize_md_inline(title_raw))?;

    // Metadata
    writeln!(out, "## Metadata\n")?;
    writeln!(out, "- **Agent**: {}", sanitize_md_inline(&meta.agent))?;
    writeln!(out, "- **Created**: {}", format_timestamp_ms(meta.created_at))?;
    if let Some(sid) = &meta.session_id {
        if !sid.is_empty() {
            writeln!(out, "- **Session ID**: `{}`", sanitize_md_code_span(sid))?;
        }
    }
    if let (Some(branch), Some(base)) = (&meta.worktree_branch, &meta.base_branch) {
        writeln!(
            out,
            "- **Branch**: `{}` → `{}`",
            sanitize_md_code_span(branch),
            sanitize_md_code_span(base)
        )?;
    }
    if let (Some(add), Some(del)) = (meta.additions, meta.deletions) {
        writeln!(out, "- **Diff**: +{} / −{}", add, del)?;
    }
    if let Some(reason) = &meta.failure_reason {
        if !reason.is_empty() {
            writeln!(
                out,
                "- **Failure reason**: {}",
                sanitize_md_inline(reason)
            )?;
        }
    }
    writeln!(out)?;

    // Prompt
    writeln!(out, "## Prompt\n")?;
    if meta.prompt.trim().is_empty() {
        writeln!(out, "> _(empty)_")?;
    } else {
        for line in meta.prompt.lines() {
            writeln!(out, "> {}", line)?;
        }
    }
    writeln!(out)?;

    // Conversation — 仅导出 user / assistant 的纯文本，丢弃 tool_use 与 thinking。
    // 若一条消息过滤后没有文本块，则连同其 role 标题一起跳过，避免出现空小节。
    writeln!(out, "## Conversation\n")?;
    let mut current_role: Option<&str> = None;
    for msg in messages {
        let texts: Vec<&str> = msg
            .content
            .iter()
            .filter_map(|c| match c {
                SessionContent::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        if texts.is_empty() {
            continue;
        }
        if current_role != Some(msg.role.as_str()) {
            current_role = Some(msg.role.as_str());
            match msg.role.as_str() {
                "user" => writeln!(out, "### User\n")?,
                "assistant" => writeln!(out, "### Assistant\n")?,
                other => {
                    // 未来若 parser 扩展了新角色，按字面量输出而非 panic。
                    writeln!(out, "### {}\n", sanitize_md_inline(other))?;
                    continue;
                }
            }
        }
        for text in texts {
            out.write_all(text.as_bytes())?;
            if !text.ends_with('\n') {
                out.write_all(b"\n")?;
            }
            out.write_all(b"\n")?;
        }
    }
    Ok(())
}

/// 把多行/含控制字符的元数据值压成单行：所有空白和控制字符折叠成一个空格、首尾裁剪。
/// 用于 Markdown 标题、列表项等「必须单行」的位置。
fn sanitize_md_inline(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = false;
    for c in s.trim().chars() {
        if c.is_whitespace() || c.is_control() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(c);
            prev_space = false;
        }
    }
    out
}

/// 行内代码 span `…` 的转义：先压成单行（code span 不允许换行），再把反引号替换成单引号，
/// 否则 `…` 内部的反引号会提前关闭 span，把后续 Markdown 撕碎。
fn sanitize_md_code_span(s: &str) -> String {
    sanitize_md_inline(s).replace('`', "'")
}

fn format_timestamp_ms(ms: i64) -> String {
    use chrono::{TimeZone, Utc};
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| ms.to_string())
}

// ── 测试 ──────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_claude_status_session_id_from_status_output() {
        // Simple \r\n separated output
        let output = "\x1b[0m\r\n  Version: 2.1.81\r\n  Session ID: 1aee0948-e0f2-4ad1-b710-ba236fab378a\r\n  cwd: /workspace\r\n\x1b[0m";
        assert_eq!(
            extract_claude_status_session_id(output),
            Some("1aee0948-e0f2-4ad1-b710-ba236fab378a".to_string())
        );
    }

    #[test]
    fn extract_claude_status_session_id_cursor_positioned() {
        // Claude Code renders /status using cursor-positioning sequences; after ANSI
        // stripping the text collapses onto one line with no \r\n separators.
        let output = "\x1b[1;1H  Version: 2.1.83\x1b[2;1H  Session ID: 9d5533cd-af1e-48d5-99d3-a9e61b2a5250\x1b[3;1H  cwd: /workspace";
        assert_eq!(
            extract_claude_status_session_id(output),
            Some("9d5533cd-af1e-48d5-99d3-a9e61b2a5250".to_string())
        );
    }

    #[test]
    fn extract_claude_status_session_id_returns_none_when_absent() {
        assert_eq!(extract_claude_status_session_id("no session info here"), None);
    }

    #[test]
    fn extract_codex_status_session_id_from_status_output() {
        let output = "\r\n│  Session:                     019d247a-2a83-76f3-b5c6-e4a59955af3f                                │\r\n";
        assert_eq!(
            extract_codex_status_session_id(output),
            Some("019d247a-2a83-76f3-b5c6-e4a59955af3f".to_string())
        );
    }

    #[test]
    fn extract_codex_status_session_id_with_ansi() {
        let output = "\x1b[0m\r\n\u{2502}  Session:                     019d0a3e-3cf7-7513-b7de-e3e9bc6c7f4d  \u{2502}\r\n\x1b[0m";
        assert_eq!(
            extract_codex_status_session_id(output),
            Some("019d0a3e-3cf7-7513-b7de-e3e9bc6c7f4d".to_string())
        );
    }

    #[test]
    fn extract_codex_status_session_id_cursor_positioned() {
        // Codex renders /status using cursor-positioning sequences; after ANSI stripping
        // all content collapses onto one line with no \r\n separators — same as Claude Code.
        let output = "\x1b[1;1H  OpenAI Codex (v0.116.0)\x1b[3;1H  Session:                     019d28df-14c0-7d03-8209-07dd4ae22cd1\x1b[4;1H  Context window:  100% left";
        assert_eq!(
            extract_codex_status_session_id(output),
            Some("019d28df-14c0-7d03-8209-07dd4ae22cd1".to_string())
        );
    }

    #[test]
    fn extract_codex_status_session_id_returns_none_when_absent() {
        assert_eq!(extract_codex_status_session_id("no session info here"), None);
    }

    #[test]
    fn codex_status_waits_for_first_output_then_one_second() {
        assert!(!should_send_status_command(
            false,
            true,
            Duration::from_secs(2),
            None,
        ));
        assert!(!should_send_status_command(
            false,
            true,
            Duration::from_millis(2200),
            Some(Duration::from_millis(900)),
        ));
        assert!(should_send_status_command(
            false,
            true,
            Duration::from_millis(2200),
            Some(Duration::from_secs(1)),
        ));
    }

    #[test]
    fn codex_status_has_global_timeout_fallback() {
        assert!(should_send_status_command(
            false,
            true,
            Duration::from_secs(8),
            None,
        ));
    }

    #[test]
    fn claude_status_keeps_original_delay() {
        assert!(!should_send_status_command(
            false,
            false,
            Duration::from_millis(1499),
            None,
        ));
        assert!(should_send_status_command(
            false,
            false,
            Duration::from_millis(1500),
            None,
        ));
    }

    #[test]
    fn read_only_command_detection_is_conservative() {
        assert!(looks_like_read_only_command("pwd && rg -n session src"));
        assert!(looks_like_read_only_command(
            "sed -n '1,120p' src-tauri/src/lib.rs"
        ));
        assert!(!looks_like_read_only_command(
            "cargo test --manifest-path src-tauri/Cargo.toml"
        ));
        assert!(!looks_like_read_only_command("echo hello > out.txt"));
    }

    #[test]
    fn powershell_read_only_commands_are_treated_as_safe() {
        assert!(looks_like_read_only_command(
            "Get-ChildItem -Force | Select-String -Pattern session"
        ));
        assert!(looks_like_read_only_command(
            "Get-Content README.md | Select-Object -First 20"
        ));
        assert!(looks_like_read_only_command("git.exe status --short"));
    }

    #[test]
    fn exec_command_confirmation_detection_matches_escalation_and_write_commands() {
        assert!(exec_command_requires_confirmation(
            r#"{"cmd":"rg -n session src","sandbox_permissions":"require_escalated"}"#
        ));
        assert!(exec_command_requires_confirmation(
            r#"{"cmd":"cargo test --manifest-path src-tauri/Cargo.toml --lib"}"#
        ));
        assert!(!exec_command_requires_confirmation(
            r#"{"cmd":"git status --short"}"#
        ));
    }

    #[test]
    fn apply_patch_confirmation_detection_only_flags_external_absolute_paths() {
        let project_root = Path::new("/repo");

        assert!(!apply_patch_requires_confirmation(
            "*** Begin Patch\n*** Update File: src/main.rs\n*** End Patch",
            project_root,
        ));
        assert!(!apply_patch_requires_confirmation(
            "*** Begin Patch\n*** Update File: /repo/src/main.rs\n*** End Patch",
            project_root,
        ));
        assert!(apply_patch_requires_confirmation(
            "*** Begin Patch\n*** Update File: /tmp/outside.rs\n*** End Patch",
            project_root,
        ));
    }

    #[test]
    fn final_assistant_question_is_treated_as_input_required() {
        let payload = serde_json::json!({
            "role": "assistant",
            "phase": "final_answer",
            "content": [
                { "type": "output_text", "text": "继续按这个方案改吗？" }
            ]
        });

        assert!(assistant_message_requests_user_input(Some(&payload)));
    }

    fn sample_meta() -> ExportTaskMeta {
        ExportTaskMeta {
            name: Some("Demo task".into()),
            prompt: "do the thing".into(),
            agent: "claude".into(),
            created_at: 1_715_990_400_000, // 2024-05-18T00:00:00Z
            session_id: Some("abc-123".into()),
            worktree_branch: None,
            base_branch: None,
            additions: None,
            deletions: None,
            failure_reason: None,
        }
    }

    /// 测试 helper：把 streaming 输出收到 Vec<u8> 再转 String，方便对内容做断言。
    fn render_to_string(meta: &ExportTaskMeta, msgs: &[SessionMessage]) -> String {
        let mut buf: Vec<u8> = Vec::new();
        write_export_markdown(&mut buf, meta, msgs).unwrap();
        String::from_utf8(buf).unwrap()
    }

    #[test]
    fn export_markdown_includes_metadata_and_prompt() {
        let md = render_to_string(&sample_meta(), &[]);
        assert!(md.starts_with("# Demo task\n\n"), "title missing: {}", md);
        assert!(md.contains("- **Agent**: claude"));
        assert!(md.contains("- **Session ID**: `abc-123`"));
        assert!(md.contains("> do the thing"));
    }

    #[test]
    fn export_markdown_drops_tool_use_and_thinking_blocks() {
        let messages = vec![
            SessionMessage {
                role: "assistant".into(),
                content: vec![
                    SessionContent::Thinking {
                        thinking: "let me reason".into(),
                    },
                    SessionContent::Text {
                        text: "first turn".into(),
                    },
                ],
            },
            SessionMessage {
                role: "assistant".into(),
                content: vec![SessionContent::ToolUse {
                    id: "t1".into(),
                    name: "Bash".into(),
                    input: "{\"cmd\":\"ls\"}".into(),
                }],
            },
            SessionMessage {
                role: "assistant".into(),
                content: vec![SessionContent::Text {
                    text: "second turn".into(),
                }],
            },
        ];
        let md = render_to_string(&sample_meta(), &messages);
        // 连续 assistant 文本应合并到同一个标题下；tool-only 消息被整体丢弃
        assert_eq!(md.matches("### Assistant").count(), 1, "{}", md);
        assert!(!md.contains("👤"));
        assert!(!md.contains("🤖"));
        assert!(md.contains("first turn"));
        assert!(md.contains("second turn"));
        assert!(!md.contains("🔧"));
        assert!(!md.contains("Bash"));
        assert!(!md.contains("Thinking"));
        assert!(!md.contains("let me reason"));
    }

    #[test]
    fn export_markdown_falls_back_to_prompt_when_name_missing() {
        let mut meta = sample_meta();
        meta.name = None;
        meta.prompt = "fix the login bug".into();
        let md = render_to_string(&meta, &[]);
        assert!(
            md.starts_with("# fix the login bug\n\n"),
            "title fallback wrong: {}",
            md
        );
    }

    #[test]
    fn export_markdown_sanitizes_metadata_with_newlines_and_backticks() {
        let mut meta = sample_meta();
        meta.name = Some("multi\nline\ttitle".into());
        meta.session_id = Some("abc`evil`123".into());
        meta.worktree_branch = Some("feat/`branch".into());
        meta.base_branch = Some("main".into());
        meta.failure_reason = Some("first line\nsecond line".into());
        let md = render_to_string(&meta, &[]);

        // 标题压缩为单行，不能让换行/Tab 把 # 标题之外的结构撑歪
        assert!(
            md.starts_with("# multi line title\n\n"),
            "title not collapsed: {}",
            md
        );
        // session_id / branch 在行内代码 span 里，反引号必须被替换掉
        assert!(md.contains("- **Session ID**: `abc'evil'123`"), "{}", md);
        assert!(md.contains("- **Branch**: `feat/'branch` → `main`"), "{}", md);
        // failure reason 的换行被折叠成单空格，不破坏列表项
        assert!(md.contains("- **Failure reason**: first line second line"), "{}", md);
    }

    #[test]
    fn validate_export_output_path_rejects_relative_and_non_md() {
        assert!(validate_export_output_path("relative/path.md").is_err());
        assert!(validate_export_output_path("/tmp/notamd.txt").is_err());
    }

    #[test]
    fn validate_export_output_path_rejects_missing_parent() {
        // 极不可能存在的父目录
        assert!(validate_export_output_path(
            "/nonexistent-9c3a/__lingmiao_export_test__/out.md"
        )
        .is_err());
    }

    #[test]
    fn validate_export_output_path_accepts_md_under_existing_dir() {
        let dir = std::env::temp_dir();
        let candidate = dir.join("lingmiao-validate-output.md");
        // 文件本身不必存在；只要父目录存在即可。
        let canonical = validate_export_output_path(candidate.to_str().unwrap())
            .expect("temp dir export path should validate");
        assert!(canonical.is_absolute());
        assert_eq!(canonical.extension().and_then(|e| e.to_str()), Some("md"));
    }
}

#[cfg(test)]
mod happy_log_tests {
    use super::*;

    // Task 0 spike 抄回的真实 hook 行（cwd 是 realpath /private/tmp/...）。
    const SAMPLE: &str = r#"[11:11:43.103] [hookServer] Received session hook: {"session_id":"fe2de3bd-b40d-4905-9d1d-6e17c64455be","transcript_path":"/Users/sirius/.claude/projects/-private-tmp-happy-spike/fe2de3bd-b40d-4905-9d1d-6e17c64455be.jsonl","cwd":"/private/tmp/happy-spike","hook_event_name":"SessionStart","source":"startup"}"#;

    #[test]
    fn parses_session_id_and_paths() {
        let got = parse_happy_hook_line(SAMPLE).expect("应解析出 hook");
        assert_eq!(got.session_id, "fe2de3bd-b40d-4905-9d1d-6e17c64455be");
        assert_eq!(got.cwd, "/private/tmp/happy-spike");
        assert_eq!(
            got.transcript_path,
            "/Users/sirius/.claude/projects/-private-tmp-happy-spike/fe2de3bd-b40d-4905-9d1d-6e17c64455be.jsonl"
        );
    }

    #[test]
    fn ignores_non_hook_line() {
        assert!(parse_happy_hook_line("[11:11:41] [daemon] heartbeat ok").is_none());
    }

    #[test]
    fn ignores_malformed_json() {
        assert!(parse_happy_hook_line("Received session hook: {not json}").is_none());
    }

    #[test]
    fn parses_happy_cuid_with_tag() {
        // 真实行：`Session created/loaded: <cuid> (tag: <uuid>)`
        let line = "[11:11:41.986] Session created: cmqemzvbf08jrtp0uc92drcmf (tag: 77abce7f-c9d6-42c5-a146-1a4484d1d040)";
        assert_eq!(
            parse_happy_session_created(line).as_deref(),
            Some("cmqemzvbf08jrtp0uc92drcmf")
        );
    }

    #[test]
    fn ignores_line_without_session_created() {
        assert!(parse_happy_session_created("[START] Reporting to daemon").is_none());
    }

    #[test]
    fn parses_session_changed_new_id() {
        let line = "[23:03:53.479] [START] Claude session ID changed: ccb28faf-e4f3-40b9-8f3b-f4beaef1113a -> 7a4ce63d-f957-4cdf-9122-ad34f0dc3892";
        assert_eq!(
            parse_happy_session_changed(line).as_deref(),
            Some("7a4ce63d-f957-4cdf-9122-ad34f0dc3892")
        );
    }

    #[test]
    fn session_changed_from_null_takes_new() {
        let line = "[23:02:01.859] [START] Claude session ID changed: null -> ccb28faf-e4f3-40b9-8f3b-f4beaef1113a";
        assert_eq!(
            parse_happy_session_changed(line).as_deref(),
            Some("ccb28faf-e4f3-40b9-8f3b-f4beaef1113a")
        );
    }

    #[test]
    fn ignores_non_changed_line() {
        assert!(parse_happy_session_changed("[START] Reporting to daemon").is_none());
    }

    fn hook(id: &str, cwd: &str) -> HappyHook {
        HappyHook {
            session_id: id.to_string(),
            transcript_path: format!("/p/{id}.jsonl"),
            cwd: cwd.to_string(),
        }
    }

    #[test]
    fn pick_prefers_latest_changed_id_when_landed() {
        // 早期临时 id ccb 未落盘，真 id 7a4 落盘 + 是最新 changed 目标。
        let parse = HappyLogParse {
            hooks: vec![hook("ccb", "/cwd"), hook("7a4", "/cwd")],
            latest_changed_id: Some("7a4".to_string()),
            happy_id: None,
        };
        let landed = |p: &str| p == "/p/7a4.jsonl";
        let got = pick_landed_hook(&parse, &landed).expect("应选中落盘的真 id");
        assert_eq!(got.session_id, "7a4");
    }

    #[test]
    fn pick_skips_unlanded_temp_session() {
        // 只有临时 id 的 hook，且其 transcript 从不落盘 → None（继续轮询）。
        let parse = HappyLogParse {
            hooks: vec![hook("ccb", "/cwd")],
            latest_changed_id: Some("ccb".to_string()),
            happy_id: None,
        };
        let landed = |_: &str| false;
        assert!(pick_landed_hook(&parse, &landed).is_none());
    }

    #[test]
    fn pick_falls_back_to_last_landed_when_no_changed() {
        // 无 changed 行（id 全程未变），回退到最后一个落盘 hook。
        let parse = HappyLogParse {
            hooks: vec![hook("a", "/cwd"), hook("b", "/cwd")],
            latest_changed_id: None,
            happy_id: None,
        };
        let landed = |_: &str| true;
        let got = pick_landed_hook(&parse, &landed).expect("应回退到最后一个落盘 hook");
        assert_eq!(got.session_id, "b");
    }

    #[test]
    fn pick_changed_target_unlanded_falls_back_to_landed_hook() {
        // 最新 changed 目标 c 未落盘，但更早的 b 已落盘 → 回退到 b。
        let parse = HappyLogParse {
            hooks: vec![hook("a", "/cwd"), hook("b", "/cwd")],
            latest_changed_id: Some("c".to_string()),
            happy_id: None,
        };
        let landed = |p: &str| p == "/p/b.jsonl";
        let got = pick_landed_hook(&parse, &landed).expect("changed 目标未落盘应回退");
        assert_eq!(got.session_id, "b");
    }

    #[test]
    fn parse_content_extracts_hooks_changed_and_cuid() {
        let content = r#"[23:01:55.445] Session created: cmqvshfac0littp0uw2zqhycz (tag: x)
[23:02:01.858] [hookServer] Received session hook: {"session_id":"ccb28faf","transcript_path":"/p/ccb28faf.jsonl","cwd":"/cwd","hook_event_name":"SessionStart","source":"startup"}
[23:02:01.859] [START] Claude session ID changed: null -> ccb28faf
[23:03:53.478] [hookServer] Received session hook: {"session_id":"7a4ce63d","transcript_path":"/p/7a4ce63d.jsonl","cwd":"/cwd","hook_event_name":"SessionStart","source":"startup"}
[23:03:53.479] [START] Claude session ID changed: ccb28faf -> 7a4ce63d"#;
        let parse = parse_happy_log_content(content, "/cwd");
        assert_eq!(parse.hooks.len(), 2);
        assert_eq!(parse.latest_changed_id.as_deref(), Some("7a4ce63d"));
        assert_eq!(parse.happy_id.as_deref(), Some("cmqvshfac0littp0uw2zqhycz"));
    }

    #[test]
    fn parse_content_filters_by_cwd() {
        let content = r#"[1] [hookServer] Received session hook: {"session_id":"x","transcript_path":"/p/x.jsonl","cwd":"/other","hook_event_name":"SessionStart","source":"startup"}"#;
        let parse = parse_happy_log_content(content, "/cwd");
        assert!(parse.hooks.is_empty());
    }

    #[test]
    fn cuid_returned_even_when_transcript_unlanded() {
        // 核心回归：cwd 匹配的 hook 存在、cuid 已解析，但 transcript 从不落盘。
        // happy resume 只需 cuid，不应被 transcript 落盘门槛卡住。
        let parse = HappyLogParse {
            hooks: vec![hook("ccb", "/cwd")],
            latest_changed_id: Some("ccb".to_string()),
            happy_id: Some("cmqvshfac0littp0uw2zqhycz".to_string()),
        };
        assert_eq!(
            pick_happy_cuid(&parse).as_deref(),
            Some("cmqvshfac0littp0uw2zqhycz")
        );
    }

    #[test]
    fn cuid_none_when_no_matching_hook() {
        // 无 cwd 匹配 hook（日志不属于本任务）→ 不认领其 cuid。
        let parse = HappyLogParse {
            hooks: vec![],
            latest_changed_id: None,
            happy_id: Some("cmqvshfac0littp0uw2zqhycz".to_string()),
        };
        assert!(pick_happy_cuid(&parse).is_none());
    }

    #[test]
    fn cuid_none_when_no_cuid_parsed() {
        // 有匹配 hook 但日志尚未出现 Session created 行 → 无 cuid 可发。
        let parse = HappyLogParse {
            hooks: vec![hook("ccb", "/cwd")],
            latest_changed_id: None,
            happy_id: None,
        };
        assert!(pick_happy_cuid(&parse).is_none());
    }
}

#[cfg(test)]
mod pagination_tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn write_claude_msgs(n: usize) -> NamedTempFile {
        let mut f = NamedTempFile::new().unwrap();
        for i in 0..n {
            writeln!(f, r#"{{"type":"user","message":{{"content":"m{i}"}}}}"#).unwrap();
        }
        f
    }

    /// 取消息里的第一段 Text 内容，用于断言分页方向。
    fn first_text(msg: &SessionMessage) -> &str {
        match msg.content.first() {
            Some(SessionContent::Text { text }) => text.as_str(),
            _ => panic!("expected Text content, got: {:?}", msg.content.first()),
        }
    }

    #[tokio::test]
    async fn last_page_returns_tail() {
        let f = write_claude_msgs(120);
        let page = read_session_messages(f.path().to_string_lossy().into(), 0, 50)
            .await
            .unwrap();
        assert_eq!(page.total, 120);
        assert_eq!(page.messages.len(), 50);
        assert!(page.has_more, "还有 70 条更早的，应 has_more");
        // 区间应为 [70, 120)：首条 m70，末条 m119，防止 offset 方向写反。
        assert_eq!(first_text(page.messages.first().unwrap()), "m70");
        assert_eq!(first_text(page.messages.last().unwrap()), "m119");
    }

    #[tokio::test]
    async fn earliest_page_no_more() {
        let f = write_claude_msgs(30);
        let page = read_session_messages(f.path().to_string_lossy().into(), 0, 50)
            .await
            .unwrap();
        assert_eq!(page.total, 30);
        assert_eq!(page.messages.len(), 30);
        assert!(!page.has_more);
        assert_eq!(first_text(page.messages.first().unwrap()), "m0");
        assert_eq!(first_text(page.messages.last().unwrap()), "m29");
    }

    #[tokio::test]
    async fn missing_file_returns_sentinel() {
        let result = read_session_messages("/nonexistent/path/session.jsonl".to_string(), 0, 50)
            .await;
        assert_eq!(result.unwrap_err(), "SESSION_FILE_MISSING");
    }

    #[tokio::test]
    async fn empty_session_has_zero_total() {
        let f = NamedTempFile::new().unwrap();
        let page = read_session_messages(f.path().to_string_lossy().into(), 0, 50)
            .await
            .unwrap();
        assert_eq!(page.total, 0);
        assert!(page.messages.is_empty());
        assert!(!page.has_more);
    }
}

#[cfg(test)]
mod worktree_drift_tests {
    use super::*;
    use std::io::Write;

    /// 模拟 ~/.claude/projects/ 布局:主编码目录 + worktree 兄弟编码目录。
    fn setup_projects() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let main_dir = root.path().join("-Volumes-code-proj");
        let wt_dir = root
            .path()
            .join("-Volumes-code-proj--claude-worktrees-feat-x");
        fs::create_dir_all(&main_dir).unwrap();
        fs::create_dir_all(&wt_dir).unwrap();
        (root, main_dir, wt_dir)
    }

    const SID: &str = "fccd60a7-e47b-4094-938e-991ff332fc65";

    #[test]
    fn sibling_dir_lookup_finds_relocated_session() {
        let (_root, main_dir, wt_dir) = setup_projects();
        let target = wt_dir.join(format!("{SID}.jsonl"));
        fs::write(&target, "{}\n").unwrap();

        let found = find_claude_session_in_sibling_dirs(&main_dir, SID);
        assert_eq!(found, Some(target));
    }

    #[test]
    fn sibling_dir_lookup_misses_unrelated_prefix_and_absent_file() {
        let (_root, main_dir, _wt) = setup_projects();
        // 前缀不匹配的目录不应命中
        let other = main_dir.parent().unwrap().join("-Volumes-code-other");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join(format!("{SID}.jsonl")), "{}\n").unwrap();

        assert_eq!(find_claude_session_in_sibling_dirs(&main_dir, SID), None);
    }

    #[test]
    fn relocate_moves_session_from_sibling_to_main_dir() {
        let (_root, main_dir, wt_dir) = setup_projects();
        let src = wt_dir.join(format!("{SID}.jsonl"));
        fs::write(&src, "{\"cwd\":\"/x\"}\n").unwrap();
        let dest = main_dir.join(format!("{SID}.jsonl"));

        relocate_session_into_main_dir(&src, &dest).unwrap();
        assert!(dest.is_file(), "文件应归位到主仓编码目录");
        assert!(!src.exists(), "同盘 rename 后源文件应消失");
        assert_eq!(fs::read_to_string(&dest).unwrap(), "{\"cwd\":\"/x\"}\n");
    }

    #[test]
    fn relocate_is_idempotent_when_dest_exists() {
        let (_root, main_dir, wt_dir) = setup_projects();
        let src = wt_dir.join(format!("{SID}.jsonl"));
        fs::write(&src, "new\n").unwrap();
        let dest = main_dir.join(format!("{SID}.jsonl"));
        fs::write(&dest, "existing\n").unwrap();

        // 目标已存在:视为已归位,不覆盖、不报错,源文件保留。
        relocate_session_into_main_dir(&src, &dest).unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "existing\n");
        assert!(src.exists());
    }

    #[test]
    fn relocate_creates_missing_main_dir() {
        let (root, _main_dir, wt_dir) = setup_projects();
        let src = wt_dir.join(format!("{SID}.jsonl"));
        fs::write(&src, "{}\n").unwrap();
        // 主仓编码目录尚不存在(全新项目从未在主仓跑过 claude)。
        let dest = root
            .path()
            .join("-Volumes-code-fresh")
            .join(format!("{SID}.jsonl"));

        relocate_session_into_main_dir(&src, &dest).unwrap();
        assert!(dest.is_file());
    }

    #[test]
    fn last_cwd_reads_final_cwd_record() {
        let mut f = tempfile::NamedTempFile::new().unwrap();
        writeln!(f, r#"{{"type":"user","cwd":"/proj"}}"#).unwrap();
        writeln!(f, r#"{{"type":"assistant"}}"#).unwrap();
        writeln!(f, r#"{{"type":"user","cwd":"/proj/.claude/worktrees/feat-x"}}"#).unwrap();
        writeln!(f, r#"not-json"#).unwrap();

        assert_eq!(
            last_cwd_in_session_file(f.path()),
            Some("/proj/.claude/worktrees/feat-x".to_string())
        );
    }

    #[test]
    fn resolve_existing_session_path_returns_self_when_exists() {
        let (_root, main_dir, _wt) = setup_projects();
        let target = main_dir.join(format!("{SID}.jsonl"));
        fs::write(&target, "{}\n").unwrap();

        let got = resolve_existing_session_path(target.to_str().unwrap());
        assert_eq!(got, Some(target));
    }

    #[test]
    fn resolve_existing_session_path_falls_back_to_sibling() {
        let (_root, main_dir, wt_dir) = setup_projects();
        // 存储路径指向主仓目录（不存在），真实文件在 worktree 兄弟目录。
        let stored = main_dir.join(format!("{SID}.jsonl"));
        let real = wt_dir.join(format!("{SID}.jsonl"));
        fs::write(&real, "{}\n").unwrap();

        let got = resolve_existing_session_path(stored.to_str().unwrap());
        assert_eq!(got, Some(real));
    }

    #[test]
    fn resolve_existing_session_path_none_when_absent_everywhere() {
        let (_root, main_dir, _wt) = setup_projects();
        let stored = main_dir.join(format!("{SID}.jsonl"));

        assert_eq!(resolve_existing_session_path(stored.to_str().unwrap()), None);
    }

    #[test]
    fn resolve_existing_session_path_ignores_non_uuid_stem() {
        let (_root, main_dir, wt_dir) = setup_projects();
        // 文件名非 uuid：即便兄弟目录有同名文件也不应扫描回退。
        let stored = main_dir.join("not-a-uuid.jsonl");
        fs::write(wt_dir.join("not-a-uuid.jsonl"), "{}\n").unwrap();

        assert_eq!(resolve_existing_session_path(stored.to_str().unwrap()), None);
    }
}
