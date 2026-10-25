use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::session::{spawn_resume_session_watcher, spawn_status_session_watcher};
use crate::TaskManager;

const SESSION_WAIT_POLL: Duration = Duration::from_millis(50);
const SESSION_WAIT_MAX: Duration = Duration::from_millis(500);
const PTY_READ_BUFFER_SIZE: usize = 32 * 1024;
const PTY_EMIT_FLUSH_INTERVAL: Duration = Duration::from_millis(16);
const PTY_EMIT_MAX_BATCH_BYTES: usize = 64 * 1024;
const MAX_MODEL_ID_BYTES: usize = 1024;
const MAX_REASONING_EFFORT_BYTES: usize = 128;
/// 有界 channel 容量：满时 reader 线程阻塞，反压传播至 OS 内核 PTY 缓冲区，
/// 最终使写入进程（Claude/Codex）的 write() 系统调用阻塞，从源头限流。
const PTY_EMIT_CHANNEL_CAPACITY: usize = 32;

/// 统一的 PTY system 入口:Windows 上先等待侧载 ConPTY 预加载完成再创建
/// (portable-pty 的 CONPTY 是 lazy_static,首次 openpty 前必须完成预加载,
/// 见 platform/windows.rs;其余平台该屏障为 no-op)。openpty 一律经此获取,
/// 不要直接调 native_pty_system()。
fn pty_system() -> Box<dyn portable_pty::PtySystem + Send> {
    crate::platform::wait_conpty_preload();
    native_pty_system()
}

fn task_attachments_dir(project_path: &str, task_id: &str) -> std::path::PathBuf {
    Path::new(project_path)
        .join(".lingmiao")
        .join("attachments")
        .join(task_id)
}

fn validate_task_project_path(project_path: &str) -> Result<(), String> {
    let path = Path::new(project_path);
    if !path.is_absolute() {
        return Err("Project path must be absolute".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("Cannot resolve project path: {}", e))?;
    if !canonical.is_dir() {
        return Err("Project path is not a directory".to_string());
    }
    Ok(())
}

fn has_task_session(app: &AppHandle, task_id: &str, is_codex: bool) -> bool {
    let tm = app.state::<TaskManager>();
    if is_codex {
        tm.codex_sessions.lock().contains_key(task_id)
    } else {
        tm.claude_sessions.lock().contains_key(task_id)
    }
}

/// 任务结束后，等待会话注册完成，最长等待 500ms。
fn wait_for_session(app: &AppHandle, task_id: &str, is_codex: bool) {
    let deadline = Instant::now() + SESSION_WAIT_MAX;
    while Instant::now() < deadline {
        if has_task_session(app, task_id, is_codex) {
            return;
        }
        std::thread::sleep(SESSION_WAIT_POLL);
    }
}

fn finalize_task_exit(
    app: &AppHandle,
    task_id: &str,
    project_path: &str,
    is_codex: bool,
    exit_ok: bool,
    exit_code: Option<u32>,
) {
    let (release_kind, is_manually_completed) = {
        let tm = app.state::<TaskManager>();
        let mut cancelled = tm.cancelled_tasks.lock();
        let mut manually_completed = tm.manually_completed_tasks.lock();
        (cancelled.remove(task_id), manually_completed.remove(task_id))
    };
    let is_released = release_kind.is_some();

    let had_agent_session;
    {
        let tm = app.state::<TaskManager>();
        tm.remove_pty_handles(task_id);
        let codex_info = tm.codex_sessions.lock().remove(task_id);
        let codex_path = codex_info.map(|info| info.session_path);
        let claude_info = tm.claude_sessions.lock().remove(task_id);
        let claude_path = claude_info.as_ref().map(|info| info.session_path.clone());
        had_agent_session = if is_codex {
            codex_path.is_some()
        } else {
            // lazy attach 注入的占位条目不算"曾真正建立过会话"，
            // 否则 Claude 异常退出会被误标为 done。
            claude_info
                .as_ref()
                .map(|info| !info.is_placeholder)
                .unwrap_or(false)
        };
        let mut claimed = tm.claimed_session_paths.lock();
        if let Some(path) = codex_path {
            claimed.remove(&path);
        }
        if let Some(path) = claude_path {
            claimed.remove(&path);
        }
    }

    if is_released || is_manually_completed {
        // 转交 CloudCLI 时**不**删附件：路径已写进提示词，对方 agent 还要按那些路径读图。
        if should_cleanup_attachments_on_exit(release_kind, is_manually_completed) {
            let _ = fs::remove_dir_all(task_attachments_dir(project_path, task_id));
        }
        return;
    }

    let status = if exit_ok || had_agent_session { "done" } else { "failed" };
    let payload = if status == "failed" {
        let reason = match exit_code {
            Some(code) => format!("Process exited with code {}", code),
            None => "Process exited with non-zero status".to_string(),
        };
        serde_json::json!({ "task_id": task_id, "status": status, "failure_reason": reason })
    } else {
        serde_json::json!({ "task_id": task_id, "status": status })
    };
    let _ = app.emit("task-status", payload);

    let _ = fs::remove_dir_all(task_attachments_dir(project_path, task_id));
    crate::event_watcher::cleanup_task_events(task_id);
}

fn save_task_images(
    project_path: &str,
    task_id: &str,
    images: &[String],
) -> Result<Vec<String>, String> {
    if images.is_empty() {
        return Ok(vec![]);
    }
    let attachments_dir = task_attachments_dir(project_path, task_id);
    fs::create_dir_all(&attachments_dir).map_err(|e| e.to_string())?;
    let mut paths = Vec::new();
    for (_i, data_url) in images.iter().enumerate() {
        // 解析 "data:image/png;base64,<data>" 格式
        let comma = data_url.find(',').ok_or("invalid image data URL")?;
        let header = &data_url[..comma];
        let b64 = &data_url[comma + 1..];
        let ext = if header.contains("jpeg") || header.contains("jpg") {
            "jpg"
        } else if header.contains("gif") {
            "gif"
        } else if header.contains("webp") {
            "webp"
        } else {
            "png"
        };
        use base64::Engine;
        let data = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| e.to_string())?;
        let filename = format!("{}.{}", uuid::Uuid::new_v4(), ext);
        let file_path = attachments_dir.join(&filename);
        fs::write(&file_path, &data).map_err(|e| e.to_string())?;
        paths.push(file_path.to_string_lossy().into_owned());
    }
    Ok(paths)
}

fn save_task_texts(
    project_path: &str,
    task_id: &str,
    texts: &[String],
) -> Result<Vec<String>, String> {
    if texts.is_empty() {
        return Ok(vec![]);
    }
    let attachments_dir = task_attachments_dir(project_path, task_id);
    fs::create_dir_all(&attachments_dir).map_err(|e| e.to_string())?;
    let mut paths = Vec::new();
    for (i, text) in texts.iter().enumerate() {
        let filename = format!("paste_{}.txt", i);
        let file_path = attachments_dir.join(&filename);
        fs::write(&file_path, text.as_bytes()).map_err(|e| e.to_string())?;
        paths.push(file_path.to_string_lossy().into_owned());
    }
    Ok(paths)
}

fn release_claimed_session_paths(task_manager: &TaskManager, task_id: &str) {
    let codex_path = task_manager
        .codex_sessions
        .lock()
        .get(task_id)
        .map(|info| info.session_path.clone());
    let claude_path = task_manager
        .claude_sessions
        .lock()
        .get(task_id)
        .map(|info| info.session_path.clone());
    let mut claimed = task_manager.claimed_session_paths.lock();
    if let Some(path) = codex_path {
        claimed.remove(&path);
    }
    if let Some(path) = claude_path {
        claimed.remove(&path);
    }
}

// ── 共享 PTY 辅助函数 ────────────────────────────────────────────────────────

/// 设置 CommandBuilder 的标准环境变量。
fn setup_env(cmd: &mut CommandBuilder) {
    let login_env = crate::app_settings::get_login_shell_env();
    for (key, value) in login_env {
        cmd.env(key, value);
    }

    // 确保 locale 为 UTF-8。
    // macOS 的 Terminal.app / iTerm2 会自动注入 LANG，但从 Dock 启动的 Tauri 应用
    // 进程环境中没有 locale 变量，导致 PTY 子进程无法正确处理中文等多字节输入。
    let has = |name: &str| login_env.iter().any(|(k, _)| k == name);
    if !has("LANG") {
        cmd.env("LANG", "en_US.UTF-8");
    }
    if !has("LC_CTYPE") {
        cmd.env("LC_CTYPE", "en_US.UTF-8");
    }

    // 设置终端类型，使 Claude Code / Codex 输出正确的转义序列
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
}

/// 注入 灵妙 hook 守卫所需的环境变量。
/// hook 脚本依靠 NEZHA_TASK_ID + NEZHA_EVENT_DIR 同时存在才工作,
/// 用户在 灵妙 之外手动跑 agent 时这些变量缺失,脚本立即 exit 0。
fn setup_hook_env(cmd: &mut CommandBuilder, task_id: &str, agent: &str) {
    if let Ok(dir) = crate::hooks::events_dir_for(task_id) {
        cmd.env("NEZHA_TASK_ID", task_id);
        cmd.env("NEZHA_EVENT_DIR", dir.to_string_lossy().as_ref());
        cmd.env("NEZHA_AGENT", agent);
    }
}

/// 将 PTY master/writer/child 注册到 TaskManager 的三个 HashMap 中。
fn register_pty_handles(
    task_manager: &TaskManager,
    id: &str,
    master: Box<dyn portable_pty::MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
) -> Result<(), String> {
    task_manager
        .pty_masters
        .lock()
        .insert(id.to_string(), master);
    task_manager
        .pty_writers
        .lock()
        .insert(id.to_string(), writer);
    task_manager
        .child_handles
        .lock()
        .insert(id.to_string(), Arc::new(std::sync::Mutex::new(child)));
    Ok(())
}

// bracketed paste 起止序列。终端据此把中间内容当作“粘贴”而非逐字键入,
// Claude Code 仅在图片路径以此方式送入时才转成 inline [Image] 附件(走视觉通道)。
const BRACKETED_PASTE_START: &str = "\x1b[200~";
const BRACKETED_PASTE_END: &str = "\x1b[201~";
// Claude Code TUI 的软换行(插入换行但不提交),与前端 TERMINAL_NEWLINE_SEQUENCE 一致。
const TERMINAL_SOFT_NEWLINE: &str = "\x1b\r";
// 就绪检测轮询间隔与最长等待。检测不到 ❯(极端情况)时到点兜底注入,不致永久卡住。
const INJECT_READY_POLL: Duration = Duration::from_millis(50);
const INJECT_READY_MAX_WAIT: Duration = Duration::from_secs(30);
// 见到 ❯ 后还需等输出静默这么久才注入。SessionStart hook(如 claude-mem)会在提示符
// 出现后继续刷屏,过早注入的文字会被重绘吃掉(实测真实环境文字丢失即因此)。静默期
// 到达即认为 TUI 稳定。若一直不静默,由 INJECT_READY_MAX_WAIT 兜底。
const INJECT_QUIET_PERIOD: Duration = Duration::from_millis(700);
// 文字与图片分两段写,中间留间隔让 TUI 处理完前一段粘贴,避免粘连丢失。
const INJECT_SEGMENT_GAP: Duration = Duration::from_millis(600);
// 最后一段写完到回车提交的间隔,确保图片附件已被 TUI 收录。
const INJECT_SUBMIT_DELAY: Duration = Duration::from_millis(800);

// 首次注入的就绪状态。由 pty reader 更新,注入线程读取:
// - seen_prompt: 是否已出现 REPL 输入框提示符(❯)
// - last_output_ms: 最后一次收到 pty 输出距 base 的毫秒数(用于静默检测)
pub(crate) struct InjectReadyState {
    base: Instant,
    seen_prompt: std::sync::atomic::AtomicBool,
    last_output_ms: std::sync::atomic::AtomicU64,
}

impl InjectReadyState {
    fn new() -> Self {
        Self {
            base: Instant::now(),
            seen_prompt: std::sync::atomic::AtomicBool::new(false),
            last_output_ms: std::sync::atomic::AtomicU64::new(0),
        }
    }
    fn note_output(&self, data: &str) {
        use std::sync::atomic::Ordering;
        self.last_output_ms
            .store(self.base.elapsed().as_millis() as u64, Ordering::Release);
        if data.contains('❯') {
            self.seen_prompt.store(true, Ordering::Release);
        }
    }
    fn seen(&self) -> bool {
        self.seen_prompt.load(std::sync::atomic::Ordering::Acquire)
    }
    /// 距最后一次输出的时长
    fn quiet_for(&self) -> Duration {
        let last = self
            .last_output_ms
            .load(std::sync::atomic::Ordering::Acquire);
        self.base.elapsed().saturating_sub(Duration::from_millis(last))
    }
}

// 首次带图任务:命令行未带 prompt,Claude 进入 REPL。等 TUI 就绪后往 pty 注入首条
// 消息,复刻会话中"用户键入文字 + 粘贴图片"的行为:文字明文逐字写入,图片路径用
// bracketed paste 包裹(Claude 据此识别为 inline 附件走视觉通道,绕过 Read 工具对
// 自定义端点丢图的问题),最后回车提交。ready_signal 由 reader 更新以判断 TUI 就绪。
fn spawn_first_message_injection(
    app: AppHandle,
    task_id: String,
    prompt: String,
    image_paths: Vec<String>,
    ready_signal: Arc<InjectReadyState>,
) {
    tokio::task::spawn_blocking(move || {
        // 等待 TUI 就绪:既要见过 ❯,又要 pty 输出静默 INJECT_QUIET_PERIOD——后者确保
        // SessionStart hook(claude-mem 等)的刷屏已结束,否则注入的文字会被重绘吃掉。
        // 一直不满足则由 INJECT_READY_MAX_WAIT 兜底,不致永久卡住。
        let start = Instant::now();
        loop {
            if start.elapsed() >= INJECT_READY_MAX_WAIT {
                break;
            }
            if ready_signal.seen() && ready_signal.quiet_for() >= INJECT_QUIET_PERIOD {
                break;
            }
            std::thread::sleep(INJECT_READY_POLL);
        }

        let write_seg = |payload: &str| -> bool {
            let task_manager = app.state::<TaskManager>();
            let mut writers = task_manager.pty_writers.lock();
            match writers.get_mut(&task_id) {
                Some(writer) => match writer
                    .write_all(payload.as_bytes())
                    .and_then(|_| writer.flush())
                {
                    Ok(()) => true,
                    Err(e) => {
                        eprintln!("[first-message-inject] task {task_id} 写入失败: {e}");
                        false
                    }
                },
                None => false,
            }
        };

        // 第一段:文字——明文写入,复刻会话中用户逐字键入的行为。不能用 bracketed
        // paste 包裹:实测 Claude Code 对纯文字的 bracketed paste 会静默处理、不入
        // 输入框,导致文字丢失(这正是先前带图任务只有图、没文字的根因)。多行 prompt
        // 的内部换行转成 TUI 软换行 ESC+CR(不提交),避免被当作 Enter 提前提交。
        if !prompt.is_empty() {
            let seg = format!("{} ", prompt.replace('\n', TERMINAL_SOFT_NEWLINE));
            if !write_seg(&seg) {
                return;
            }
            std::thread::sleep(INJECT_SEGMENT_GAP);
        }

        // 第二段:逐个图片路径(各自 bracketed paste)。Claude Code 仅在图片路径以
        // bracketed paste 送入时才转成 inline 附件走视觉通道,这与会话中粘贴图片一致。
        for (i, path) in image_paths.iter().enumerate() {
            let seg = format!("{BRACKETED_PASTE_START}{path}{BRACKETED_PASTE_END} ");
            if !write_seg(&seg) {
                return;
            }
            if i + 1 < image_paths.len() {
                std::thread::sleep(INJECT_SEGMENT_GAP);
            }
        }

        // 提交首条消息
        std::thread::sleep(INJECT_SUBMIT_DELAY);
        write_seg("\r");
    });
}

#[derive(Clone, Copy)]
enum PtyEmitMode {
    Immediate,
    Batched {
        flush_interval: Duration,
        max_batch_bytes: usize,
    },
}

/// 输出归宿：agent 任务用 Channel 直投单一前端订阅者，跳过事件总线的全局广播 + JSON
/// 事件 payload；shell 终端仍走 emit 事件，多面板挂载时由前端按 shell_id 筛选。
#[derive(Clone)]
enum OutputSink {
    Event {
        event_name: &'static str,
        id_key: &'static str,
    },
    Channel(Channel<String>),
}

fn send_pty_chunk(app: &AppHandle, id: &str, sink: &OutputSink, data: String) {
    match sink {
        OutputSink::Event { event_name, id_key } => {
            let mut payload = serde_json::Map::new();
            payload.insert((*id_key).to_string(), serde_json::Value::String(id.to_string()));
            payload.insert("data".to_string(), serde_json::Value::String(data));
            let _ = app.emit(event_name, serde_json::Value::Object(payload));
        }
        OutputSink::Channel(channel) => {
            let _ = channel.send(data);
        }
    }
}

fn flush_pty_batch(app: &AppHandle, id: &str, sink: &OutputSink, batch: &mut String) {
    if batch.is_empty() {
        return;
    }
    send_pty_chunk(app, id, sink, std::mem::take(batch));
}

/// 在后台线程中读取 PTY 输出，按 sink 把数据投递给前端。
///
/// - `sink`：agent 任务传 `OutputSink::Channel`（直投单订阅者），shell 传 `OutputSink::Event`
/// - `session_tx`：可选 channel，用于将原始文本转发给 session watcher
/// - `on_finish`：PTY 关闭后执行的可选清理回调
fn spawn_pty_reader(
    app: AppHandle,
    id: String,
    sink: OutputSink,
    emit_mode: PtyEmitMode,
    reader: Box<dyn Read + Send>,
    session_tx: Option<std::sync::mpsc::Sender<String>>,
    on_finish: Option<Box<dyn FnOnce() + Send>>,
    // 首次带图任务:reader 把每段输出喂给它,用于检测 ❯ 与输出静默,通知注入线程就绪。
    ready_signal: Option<Arc<InjectReadyState>>,
) {
    tokio::task::spawn_blocking(move || {
        let mut reader = reader;
        let mut buf = [0u8; PTY_READ_BUFFER_SIZE];
        // 保存上次读取中不完整的 UTF-8 字节序列
        let mut leftover: Vec<u8> = Vec::new();
        let (emit_tx, emit_worker) = match emit_mode {
            PtyEmitMode::Immediate => (None, None),
            PtyEmitMode::Batched {
                flush_interval,
                max_batch_bytes,
            } => {
                let (tx, rx) = std::sync::mpsc::sync_channel::<String>(PTY_EMIT_CHANNEL_CAPACITY);
                let emit_app = app.clone();
                let emit_id = id.clone();
                let worker_sink = sink.clone();
                let worker = std::thread::spawn(move || {
                    let mut batch = String::new();
                    loop {
                        match rx.recv_timeout(flush_interval) {
                            Ok(chunk) => {
                                batch.push_str(&chunk);
                                if batch.len() >= max_batch_bytes {
                                    flush_pty_batch(
                                        &emit_app,
                                        &emit_id,
                                        &worker_sink,
                                        &mut batch,
                                    );
                                }
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                flush_pty_batch(
                                    &emit_app,
                                    &emit_id,
                                    &worker_sink,
                                    &mut batch,
                                );
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                                flush_pty_batch(
                                    &emit_app,
                                    &emit_id,
                                    &worker_sink,
                                    &mut batch,
                                );
                                break;
                            }
                        }
                    }
                });
                (Some(tx), Some(worker))
            }
        };
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut combined = std::mem::take(&mut leftover);
                    combined.extend_from_slice(&buf[..n]);

                    let valid_len = match std::str::from_utf8(&combined) {
                        Ok(_) => combined.len(),
                        Err(e) => e.valid_up_to(),
                    };

                    if valid_len > 0 {
                        // SAFETY：已确认 valid_len 之前的字节为有效 UTF-8
                        let data = unsafe {
                            std::str::from_utf8_unchecked(&combined[..valid_len]).to_owned()
                        };
                        // 把输出喂给就绪检测:记录最后输出时间(静默检测)并识别 ❯。
                        if let Some(ref rs) = ready_signal {
                            rs.note_output(&data);
                        }
                        // session_tx 需要独立副本；data 本身留给 emit 路径 move，避免多余堆分配
                        if let Some(ref tx) = session_tx {
                            let _ = tx.send(data.clone());
                        }
                        if let Some(ref tx) = emit_tx {
                            match tx.send(data) {
                                Ok(()) => {}
                                Err(err) => send_pty_chunk(&app, &id, &sink, err.0),
                            }
                        } else {
                            send_pty_chunk(&app, &id, &sink, data);
                        }
                    }

                    if valid_len < combined.len() {
                        leftover = combined[valid_len..].to_vec();
                    }
                }
            }
        }
        drop(emit_tx);
        if let Some(worker) = emit_worker {
            let _ = worker.join();
        }
        // session_tx 在此处被 drop，watcher 端的 Receiver 将收到 Disconnected 信号
        if let Some(f) = on_finish {
            f();
        }
    });
}

/// 在后台线程中轮询子进程退出状态，退出后调用 finalize_task_exit。
fn spawn_exit_monitor(app: AppHandle, task_id: String, project_path: String, is_codex: bool) {
    tokio::task::spawn_blocking(move || loop {
        let exit_status = {
            let tm = app.state::<TaskManager>();
            let child_arc = tm.child_handles.lock().get(&task_id).cloned();
            if let Some(arc) = child_arc {
                arc.lock().unwrap().try_wait().ok().flatten()
            } else {
                return;
            }
        };

        if let Some(status) = exit_status {
            let exit_ok = status.success();
            let exit_code = if exit_ok { None } else { Some(status.exit_code()) };
            // 等待会话注册完成
            wait_for_session(&app, &task_id, is_codex);
            finalize_task_exit(&app, &task_id, &project_path, is_codex, exit_ok, exit_code);
            return;
        }

        std::thread::sleep(Duration::from_millis(100));
    });
}

fn normalize_agent_cli_option(
    value: Option<String>,
    field: &str,
    max_bytes: usize,
) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > max_bytes {
        return Err(format!("{field} is too long (maximum {max_bytes} bytes)."));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(format!("{field} cannot contain control characters."));
    }
    Ok(Some(trimmed.to_string()))
}

/// 为 Claude 命令构建 CommandBuilder，并添加权限、模型与思考深度标志。
fn build_claude_cmd(
    agent_bin: &str,
    permission_mode: &str,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    // 仅 macOS 注入：Claude Code v2.1.150+ 默认开 xterm 鼠标上报（mode 1002），
    // 会吞掉 macOS 端 xterm.js 的原生拖动框选；关掉后滚轮回退到 xterm scrollback。
    // Windows 上 xterm.js + Claude 默认就能框选+滚轮（v0.4.0 已验证），加这个反而
    // 让滚轮失效（见 anthropics/claude-code#51393），所以只对 macOS 启用。
    #[cfg(target_os = "macos")]
    c.env("CLAUDE_CODE_DISABLE_MOUSE", "1");
    match permission_mode {
        "ask" => {
            c.arg("--permission-mode");
            c.arg("default");
        }
        "auto_edit" => {
            c.arg("--permission-mode");
            c.arg("acceptEdits");
        }
        "full_access" => {
            c.arg("--dangerously-skip-permissions");
        }
        _ => {}
    }
    if let Some(model) = model {
        c.arg("--model");
        c.arg(model);
    }
    if let Some(reasoning_effort) = reasoning_effort {
        c.arg("--effort");
        c.arg(reasoning_effort);
    }
    c
}

/// Fable5 功能已下线。设为 false 时无论用户设置如何都不注入。
/// 开关 UI 已从 AgentConfigPanel 隐藏（见该文件的 `FABLE5_UI_ENABLED`），
/// 这里必须跟着短路：否则历史上开过开关的用户再也无法关闭注入。
const FABLE5_ENABLED: bool = false;

/// 若全局开关开启，向 Claude 命令追加 Fable5 系统提示词标志。
/// 失败（释放文件出错）时记 warn 并跳过，不阻断任务启动。
fn apply_fable5(c: &mut CommandBuilder, settings: &crate::app_settings::AppSettings) {
    if !FABLE5_ENABLED || !settings.claude_fable5_enabled {
        return;
    }
    match crate::lingmiao::ensure_fable5_prompt() {
        Ok(path) => {
            let flag = if settings.claude_fable5_mode == "replace" {
                "--system-prompt-file"
            } else {
                "--append-system-prompt-file"
            };
            c.arg(flag);
            c.arg(path.to_string_lossy().as_ref());
        }
        Err(e) => {
            eprintln!("[fable5] 释放提示词失败，跳过注入: {e}");
        }
    }
}

/// 为 Codex 命令构建 CommandBuilder，并添加权限、模型与思考深度全局标志。
fn build_codex_cmd(
    agent_bin: &str,
    permission_mode: &str,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    match permission_mode {
        "auto_edit" => {
            // 等价于已弃用的 --full-auto（codex >= 0.128 已移除该别名）：
            // 工作区内自动写、越界命令才升级审批。
            c.arg("--sandbox");
            c.arg("workspace-write");
            c.arg("-a");
            c.arg("on-request");
        }
        "full_access" => {
            c.arg("--dangerously-bypass-approvals-and-sandbox");
        }
        _ => {}
    }
    if let Some(model) = model {
        c.arg("--model");
        c.arg(model);
    }
    if let Some(reasoning_effort) = reasoning_effort {
        c.arg("-c");
        c.arg(format!(
            "model_reasoning_effort={}",
            toml::Value::String(reasoning_effort.to_string())
        ));
    }
    c
}

/// 为 happy 命令构建 CommandBuilder。happy 不加子命令即包装 claude，透传所有
/// claude flag；权限映射复用 claude 三态，但 full_access 用 happy 专属的 --yolo
/// （= claude 的 --dangerously-skip-permissions）。
fn build_happy_cmd(agent_bin: &str, permission_mode: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    // 同 build_claude_cmd：happy 包装 claude，macOS 下同样需要关闭鼠标上报。
    #[cfg(target_os = "macos")]
    c.env("CLAUDE_CODE_DISABLE_MOUSE", "1");
    match permission_mode {
        "ask" => {
            c.arg("--permission-mode");
            c.arg("default");
        }
        "auto_edit" => {
            c.arg("--permission-mode");
            c.arg("acceptEdits");
        }
        "full_access" => {
            c.arg("--yolo");
        }
        _ => {}
    }
    c
}

/// 为 happy resume 构建 CommandBuilder：必须是纯粹的 `happy resume <cuid>`。
///
/// 根因教训：happy 主入口按 `args[0]` 精确匹配 subcommand（`resume`/`auth`/…）。
/// 若像 run 那样先塞包装 flag（`--yolo` / `--permission-mode`），`args[0]` 就变成
/// 该 flag，匹配不上任何 subcommand，happy 遂落入默认「包装 claude」模式起一个全新
/// 会话——cuid 被丢弃，导致 resume 与原会话「完全脱节」。故 resume 前不得有任何 flag。
/// 权限模式对 resume 无意义：重连的是既有会话，权限沿用原会话的 metadata。
fn build_happy_resume_cmd(agent_bin: &str, session_id: &str) -> CommandBuilder {
    let mut c = CommandBuilder::new(agent_bin);
    // happy 包装 claude，macOS 下同样需要关闭鼠标上报（与 build_happy_cmd 一致）。
    #[cfg(target_os = "macos")]
    c.env("CLAUDE_CODE_DISABLE_MOUSE", "1");
    c.arg("resume");
    c.arg(session_id);
    c
}

fn append_fork_session_args(command: &mut CommandBuilder, is_codex: bool, source_session_id: &str) {
    if is_codex {
        command.arg("fork");
        command.arg(source_session_id);
    } else {
        command.arg("--resume");
        command.arg(source_session_id);
        command.arg("--fork-session");
    }
}

struct SpawnedForkTask {
    master: Box<dyn portable_pty::MasterPty + Send>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    is_codex: bool,
    use_hooks: bool,
}

/// Fork 启动涉及路径解析、设置读取、版本探测、PTY 创建与子进程启动，
/// 必须整体运行在 blocking 线程，避免占用 Tauri 的 Tokio worker。
fn spawn_fork_task_process(
    project_path: &str,
    task_id: &str,
    agent: &str,
    source_session_id: &str,
    permission_mode: &str,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
    cols: u16,
    rows: u16,
) -> Result<SpawnedForkTask, String> {
    validate_task_project_path(project_path)?;

    let launch = crate::app_settings::get_agent_launch_spec(agent);
    let agent_bin = launch.program.clone();
    let is_codex = agent == "codex";
    let use_hooks = crate::hooks::usable_for(agent);
    let claude_pass_settings = !is_codex
        && (use_hooks || {
            let settings = crate::app_settings::load_settings_internal();
            settings.claude_force_default_tui
                && crate::app_settings::claude_version_gte(crate::hooks::CLAUDE_TUI_MIN_VERSION)
        });

    let mut command = if is_codex {
        let mut command =
            build_codex_cmd(&agent_bin, permission_mode, model, reasoning_effort);
        if use_hooks {
            command.arg("--dangerously-bypass-hook-trust");
        }
        append_fork_session_args(&mut command, true, source_session_id);
        command
    } else {
        let mut command =
            build_claude_cmd(&agent_bin, permission_mode, model, reasoning_effort);
        append_fork_session_args(&mut command, false, source_session_id);
        if claude_pass_settings {
            if let Ok(path) = crate::hooks::lingmiao_claude_settings_path() {
                if path.exists() {
                    command.arg("--settings");
                    command.arg(path.to_string_lossy().as_ref());
                }
            }
        }
        command
    };
    command.cwd(project_path);
    setup_env(&mut command);
    if use_hooks {
        setup_hook_env(&mut command, task_id, agent);
    }
    for (key, value) in &launch.extra_env {
        command.env(key, value);
    }

    let pair = pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| e.to_string())?;
    drop(pair.slave);

    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(error) => {
            let _ = child.kill();
            return Err(error.to_string());
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(error) => {
            let _ = child.kill();
            return Err(error.to_string());
        }
    };

    Ok(SpawnedForkTask {
        master: pair.master,
        reader,
        writer,
        child,
        is_codex,
        use_hooks,
    })
}

#[cfg(test)]
mod fork_command_tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn builds_codex_fork_arguments() {
        let mut command = CommandBuilder::new("codex");
        append_fork_session_args(&mut command, true, "session-id");

        assert_eq!(
            command.get_argv(),
            &vec![
                OsStr::new("codex").to_owned(),
                OsStr::new("fork").to_owned(),
                OsStr::new("session-id").to_owned(),
            ]
        );
    }

    #[test]
    fn builds_claude_fork_arguments() {
        let mut command = CommandBuilder::new("claude");
        append_fork_session_args(&mut command, false, "session-id");

        assert_eq!(
            command.get_argv(),
            &vec![
                OsStr::new("claude").to_owned(),
                OsStr::new("--resume").to_owned(),
                OsStr::new("session-id").to_owned(),
                OsStr::new("--fork-session").to_owned(),
            ]
        );
    }

    #[test]
    fn builds_codex_model_and_reasoning_arguments_without_shell_parsing() {
        let command = build_codex_cmd(
            "codex",
            "ask",
            Some("provider/model:deployment"),
            Some("high"),
        );

        assert_eq!(
            command.get_argv(),
            &vec![
                OsStr::new("codex").to_owned(),
                OsStr::new("--model").to_owned(),
                OsStr::new("provider/model:deployment").to_owned(),
                OsStr::new("-c").to_owned(),
                OsStr::new("model_reasoning_effort=\"high\"").to_owned(),
            ]
        );
    }

    #[test]
    fn builds_claude_model_and_effort_arguments() {
        let command = build_claude_cmd(
            "claude",
            "ask",
            Some("custom-provider-model"),
            Some("max"),
        );

        assert_eq!(
            command.get_argv(),
            &vec![
                OsStr::new("claude").to_owned(),
                OsStr::new("--permission-mode").to_owned(),
                OsStr::new("default").to_owned(),
                OsStr::new("--model").to_owned(),
                OsStr::new("custom-provider-model").to_owned(),
                OsStr::new("--effort").to_owned(),
                OsStr::new("max").to_owned(),
            ]
        );
    }

    #[test]
    fn rejects_control_characters_in_agent_options() {
        assert!(normalize_agent_cli_option(
            Some("model\n--dangerous".to_string()),
            "Model identifier",
            MAX_MODEL_ID_BYTES,
        )
        .is_err());
    }
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn save_task_image_attachments(
    project_path: String,
    task_id: String,
    images: Vec<String>,
) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || save_task_images(&project_path, &task_id, &images))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn run_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
    prompt: String,
    agent: String,
    permission_mode: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    images: Option<Vec<String>>,
    texts: Option<Vec<String>>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_output: Channel<String>,
) -> Result<(), String> {
    let model = normalize_agent_cli_option(model, "Model identifier", MAX_MODEL_ID_BYTES)?;
    let reasoning_effort = normalize_agent_cli_option(
        reasoning_effort,
        "Reasoning effort",
        MAX_REASONING_EFFORT_BYTES,
    )?;
    task_manager.cancelled_tasks.lock().remove(&task_id);
    task_manager
        .manually_completed_tasks
        .lock()
        .remove(&task_id);

    let pair = pty_system()
        .openpty(PtySize {
            rows: rows.unwrap_or(50),
            cols: cols.unwrap_or(220),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    // 将图片保存至 .lingmiao/attachments/ 并获取文件路径
    let image_paths = save_task_images(&project_path, &task_id, &images.unwrap_or_default())?;

    // 将文本附件保存至 .lingmiao/attachments/ 并获取文件路径
    // 用 spawn_blocking 把同步文件 I/O 移出 Tokio runtime（AGENTS.md 要求）
    let text_paths = {
        let project_path = project_path.clone();
        let task_id = task_id.clone();
        let texts = texts.unwrap_or_default();
        tokio::task::spawn_blocking(move || save_task_texts(&project_path, &task_id, &texts))
            .await
            .map_err(|e| e.to_string())??
    };

    // 若配置了项目级 prompt_prefix，则拼接到提示词前。
    // 配置解析失败时宁可拒绝启动：吞掉错误会让 prompt_prefix 无声失效，
    // 任务照常跑但少了用户要求的前缀，比直接报错更难发现。
    let config = crate::config::read_project_config(project_path.clone())?;
    let base_prompt = if config.agent.prompt_prefix.is_empty() {
        prompt.clone()
    } else {
        format!("{}\n{}", config.agent.prompt_prefix, prompt)
    };

    // 图片不再拼进命令行 prompt。命令行 positional prompt 会触发 Claude 用 Read
    // 工具读图,而 Read 读图对自定义 ANTHROPIC_BASE_URL 端点只发文件名、不发图片
    // 数据,模型看到空白。改为启动后经 pty 用 bracketed paste 注入图片路径(见下方
    // inject_first_message_images),Claude 据此识别为 inline [Image] 附件走视觉通道。
    // 文本附件仍走命令行(纯文本 Read 不受该问题影响)。
    let final_prompt = if text_paths.is_empty() {
        base_prompt.clone()
    } else {
        format!("{}\n\n[Attached text files — read these for full context]\n{}", base_prompt, text_paths.join("\n"))
    };

    // 有图片时:命令行不带 prompt(让 Claude 进 REPL),首条消息(文字+图片)全部启动
    // 后经 pty 注入,保证文字与图片在同一条消息、且图片走 bracketed paste 附件通道。
    // 无图片时:保持原样(命令行 positional prompt),不改动会话发现时序。
    let inject_first_message = !image_paths.is_empty();
    let cmdline_prompt = if inject_first_message {
        String::new()
    } else {
        final_prompt.clone()
    };

    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let is_happy = agent == "happy";
    // happy 用 happy 二进制（get_agent_launch_spec 对未知 agent 回退 claude path，故单独探测）。
    let agent_bin = if is_happy {
        crate::platform::detect_path("happy")
    } else {
        launch.program.clone()
    };

    // 版本统一走全局探测（带缓存），判断是否支持 --session-id。
    // 缓存未命中时 *_version_gte 会启子进程探测，故放进 spawn_blocking 避免阻塞 async runtime。
    // happy 不预生成 session id（happy 自分配 cuid，--session-id 会被忽略）。
    let use_explicit_session = !is_codex
        && !is_happy
        && tokio::task::spawn_blocking(|| crate::app_settings::claude_version_gte("2.1.87"))
            .await
            .unwrap_or(false);

    // 预生成 session id（仅 Claude >= 2.1.87 使用）
    let pre_session_id = if use_explicit_session {
        Some(uuid::Uuid::new_v4().to_string())
    } else {
        None
    };

    // hook 链路是否可信:可信则注入 NEZHA_* 守卫变量让 hook 脚本上报事件,会话发现
    // 与状态全部由 event_watcher 驱动、跳过 /status 轮询 watcher;不可信(无 node /
    // 未安装 / 版本过低)则不注入 env、并回退轮询路径——否则旧版但仍支持 hook 的 agent
    // 会同时触发已安装 hook 与轮询 watcher,导致 session 注册/状态重复上报。
    // 先于 cmd 构建计算,因为 Codex 的 --dangerously-bypass-hook-trust 必须加在
    // `--`/positional prompt 之前。
    let use_hooks = if is_happy {
        // happy 吞掉 nezha 注入的 --settings（用于自己的 session tracking），hook 链路失效。
        false
    } else {
        let agent = agent.clone();
        tokio::task::spawn_blocking(move || crate::hooks::usable_for(&agent))
            .await
            .unwrap_or(false)
    };
    // Claude 是否要传 --settings:hook 可信 或 (force_default_tui 开启且 Claude
    // 版本支持 tui 字段) 任一为真即需要。判断逻辑与 hooks::lingmiao_claude_settings_needed
    // 保持一致,使文件状态与命令行参数同步。
    let claude_pass_settings = !is_codex
        && (use_hooks
            || tokio::task::spawn_blocking(|| {
                let s = crate::app_settings::load_settings_internal();
                s.claude_force_default_tui
                    && crate::app_settings::claude_version_gte(crate::hooks::CLAUDE_TUI_MIN_VERSION)
            })
            .await
            .unwrap_or(false));

    let app_settings = tokio::task::spawn_blocking(crate::app_settings::load_settings_internal)
        .await
        .unwrap_or_default();

    let mut cmd = if is_happy {
        // happy 不加子命令即包装 claude。不注入 --session-id（happy 自分配 cuid）、
        // 不注入 --settings（happy 会吞掉），会话发现走专属日志 watcher。
        let mut c = build_happy_cmd(&agent_bin, &permission_mode);
        if !cmdline_prompt.is_empty() {
            c.arg(&cmdline_prompt);
        }
        c
    } else if is_codex {
        let mut c = build_codex_cmd(
            &agent_bin,
            &permission_mode,
            model.as_deref(),
            reasoning_effort.as_deref(),
        );
        // Codex 对非 managed 的 command hook 默认要求 trust,灵妙 注入的是新 hash 会被
        // skip;由 灵妙 注入、来源可信,这里免 trust 直接运行。必须在 `--`/prompt 之前。
        if use_hooks {
            c.arg("--dangerously-bypass-hook-trust");
        }
        // 空 prompt 时不传 positional arg，让 CLI 进入交互式 REPL
        if !cmdline_prompt.is_empty() {
            c.arg("--");
            c.arg(&cmdline_prompt);
        }
        c
    } else {
        let mut c = build_claude_cmd(
            &agent_bin,
            &permission_mode,
            model.as_deref(),
            reasoning_effort.as_deref(),
        );
        apply_fable5(&mut c, &app_settings);
        // Claude >= 2.1.87：通过 --session-id 指定会话，跳过 /status 发现
        if let Some(ref sid) = pre_session_id {
            c.arg("--session-id");
            c.arg(sid);
        }
        // Claude:通过 `--settings <灵妙 自有文件>` 一并注入 hooks(可信时)与
        // tui:"default"(force_default_tui 开启时)。用户 ~/.claude/settings.json 中
        // 未提及的 key 保留;`tui` 是有意覆盖,见 build_claude_settings_value 注释。
        // 守卫文件存在性:防御上游 save_* 漏调 regenerate 导致路径过时的边角场景。
        if claude_pass_settings {
            if let Ok(p) = crate::hooks::lingmiao_claude_settings_path() {
                if p.exists() {
                    c.arg("--settings");
                    c.arg(p.to_string_lossy().as_ref());
                }
            }
        }
        // 空 prompt 时不传 positional arg，让 Claude 进入交互式 REPL
        if !cmdline_prompt.is_empty() {
            c.arg(&cmdline_prompt);
        }
        c
    };
    cmd.cwd(&project_path);
    setup_env(&mut cmd);
    if use_hooks {
        setup_hook_env(&mut cmd, &task_id, &agent);
    }
    for (key, value) in &launch.extra_env {
        cmd.env(key, value);
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    register_pty_handles(&task_manager, &task_id, pair.master, writer, child)?;

    // 有图片时:命令行未带 prompt,Claude 进入 REPL。等 TUI 就绪(reader 检测到 ❯
    // 时置位 ready_signal)后经 pty 注入首条消息(文字 + bracketed paste 图片 + 提交),
    // 让图片走 inline 附件视觉通道。ready_signal 同时传给下方 spawn_pty_reader。
    let inject_ready_signal = if inject_first_message {
        let flag = Arc::new(InjectReadyState::new());
        spawn_first_message_injection(
            app.clone(),
            task_id.clone(),
            final_prompt.clone(),
            image_paths.clone(),
            flag.clone(),
        );
        Some(flag)
    } else {
        None
    };

    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": "running" }),
    );

    // hook 可信时不创建 session 转发通道,也不拉起轮询 watcher。
    let session_tx = if is_happy {
        // happy 走专属日志 watcher（解析 ~/.happy/logs），不走 /status 轮询通道。
        crate::session::spawn_happy_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
        );
        None
    } else if use_hooks {
        None
    } else {
        let (session_tx, session_rx) = std::sync::mpsc::channel::<String>();
        spawn_status_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
            is_codex,
            session_rx,
            pre_session_id,
            cmdline_prompt.is_empty(),
        );
        Some(session_tx)
    };
    spawn_pty_reader(
        app.clone(),
        task_id.clone(),
        OutputSink::Channel(on_output),
        PtyEmitMode::Batched {
            flush_interval: PTY_EMIT_FLUSH_INTERVAL,
            max_batch_bytes: PTY_EMIT_MAX_BATCH_BYTES,
        },
        reader,
        session_tx,
        None,
        inject_ready_signal,
    );
    spawn_exit_monitor(app, task_id, project_path, is_codex);

    Ok(())
}

/// 优雅终止子进程（SIGTERM）。
///
/// 为什么不用 `child.kill()`(SIGKILL)：happy 会话进程在收到 SIGTERM/SIGINT 时会跑
/// `cleanup({archive:false})`——调 `deactivateSession` 清掉服务端 running 僵尸态，但
/// **不**把 `lifecycleState` 置为 `archived`，从而保留会话，之后 `happy resume <cuid>`
/// 仍能恢复原对话。SIGKILL 则进程直接死、跑不到 cleanup，服务端残留 running 僵尸；
/// 而服务端 archive 端点会置 `archived` → happy 拒绝 resume（详见根因调查）。
/// 拿不到 pid 或非 Unix 平台时回退 SIGKILL。
fn terminate_child_graceful(child: &mut (dyn portable_pty::Child + Send + Sync)) {
    #[cfg(unix)]
    {
        if let Some(pid) = child.process_id() {
            // SAFETY: 仅向已知子进程 pid 发标准终止信号，无内存操作。
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGTERM);
            }
            return;
        }
    }
    let _ = child.kill();
}

/// 为什么要放开本地进程。两种原因走同一条终止路径，差异只在 `release_plan` 那张表里。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum ReleaseKind {
    /// 用户取消任务：工作不要了。
    Cancel,
    /// 驱动权转交 CloudCLI：工作还在继续，只是换了地方。
    HandOff,
}

/// 一次放手该怎么收场。两个字段都是用户可见行为，别靠记忆维护——有测试锁着。
struct ReleasePlan {
    /// emit 给前端的 task-status。转走置 `handed_off`：显示成「已取消」是错的。
    emit_status: &'static str,
    /// 是否清掉 `.lingmiao/attachments/<taskId>/`。转走**不清**：附件路径已写进
    /// 提示词，CloudCLI 侧的 agent 还要按那些路径读图。
    cleanup_attachments: bool,
    /// 发信号前是否先摘掉 pty reader / master。**两种情况都必须是 false。**
    ///
    /// 2026-10-25 A/B 实测：CLI 的 cleanup 阶段仍要往 pty 写（删 registry 就在
    /// cleanup 里）。读端不消费 → buffer 满 → write 阻塞 → cleanup 跑不完 →
    /// `~/.claude/sessions/<pid>.json` 残留 → CloudCLI 的 `isTakeoverSafe` 因
    /// status 不在白名单而拒绝接管，会话困到 60 分钟信任窗口过期。
    /// 所以只发信号，由 exit monitor 善后，绝不照 `reset_task_process` 的顺序来。
    detach_pty_before_signal: bool,
}

/// 子进程退出后，`finalize_task_exit` 该不该删这个任务的附件目录。
///
/// 与 `ReleasePlan::cleanup_attachments` 是同一个意图的两处执行点：放手时走那条，
/// 进程真正退出后走这条。两处必须一致——早先只有前者，后者无条件删，于是
/// 「转走保留附件」只实现了一半。
fn should_cleanup_attachments_on_exit(
    release_kind: Option<ReleaseKind>,
    is_manually_completed: bool,
) -> bool {
    match release_kind {
        Some(kind) => release_plan(kind).cleanup_attachments,
        // 没有放手标记却走到这里 = 手动标记完成。任务结束，附件无用。
        None => is_manually_completed,
    }
}

fn release_plan(kind: ReleaseKind) -> ReleasePlan {
    match kind {
        ReleaseKind::Cancel => ReleasePlan {
            emit_status: "cancelled",
            cleanup_attachments: true,
            detach_pty_before_signal: false,
        },
        ReleaseKind::HandOff => ReleasePlan {
            emit_status: "handed_off",
            cleanup_attachments: false,
            detach_pty_before_signal: false,
        },
    }
}

/// 有子进程就优雅终止它，返回「是否真的杀到了东西」。
///
/// 返回值是给 UI 用的事实：对账可能对一个早已没有进程的任务走放手路径，
/// 那时提示「本地进程已停止」就是假话。
fn terminate_if_present(child: Option<&mut (dyn portable_pty::Child + Send + Sync)>) -> bool {
    match child {
        Some(c) => {
            terminate_child_graceful(c);
            true
        }
        None => false,
    }
}

/// 放开一个任务持有的本地进程。`cancel_task` 与 `hand_off_task` 的公共实现。
///
/// 返回「是否真的终止了一个活子进程」。
fn release_task_process(
    app: &AppHandle,
    task_manager: &TaskManager,
    task_id: &str,
    project_path: &str,
    kind: ReleaseKind,
) -> bool {
    let plan = release_plan(kind);

    task_manager
        .cancelled_tasks
        .lock()
        .insert(task_id.to_string(), kind);
    task_manager.manually_completed_tasks.lock().remove(task_id);

    let child_arc = task_manager.child_handles.lock().get(task_id).cloned();
    let terminated = if let Some(arc) = child_arc {
        if let Ok(mut child) = arc.lock() {
            // 优雅终止：claude 借此跑 cleanup 删掉 registry（转走的前提），
            // happy 借此跑 cleanup(archive:false) 清僵尸态并保留会话可 resume。
            // 注意不在此处摘 pty——见 ReleasePlan::detach_pty_before_signal。
            debug_assert!(!plan.detach_pty_before_signal);
            terminate_if_present(Some(child.as_mut()))
        } else {
            false
        }
    } else {
        // Orphaned/interrupted tasks have no live child in this app process.
        // Avoid leaving a stale cancellation marker that would affect a later manual resume.
        task_manager.cancelled_tasks.lock().remove(task_id);
        terminate_if_present(None)
    };

    // 释放已声明的会话路径，确保相同提示词的任务可以重新运行
    release_claimed_session_paths(task_manager, task_id);

    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": plan.emit_status }),
    );

    if plan.cleanup_attachments {
        let _ = fs::remove_dir_all(task_attachments_dir(project_path, task_id));
    }
    crate::event_watcher::cleanup_task_events(task_id);
    terminated
}

#[tauri::command]
pub async fn cancel_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
) -> Result<(), String> {
    release_task_process(
        &app,
        &task_manager,
        &task_id,
        &project_path,
        ReleaseKind::Cancel,
    );
    Ok(())
}

/// 把驱动权交给 CloudCLI：终止本地进程但保留任务与附件。
///
/// 与 `cancel_task` 的唯一区别见 `release_plan`。调用方（前端）在本命令返回后
/// 才去 `POST /handoff` 标记归属——顺序反了会开双写窗口。
///
/// 返回「是否真的终止了一个活子进程」：对账可能对一个早已没有进程的任务走这条路，
/// 那时 UI 不该说「本地进程已停止」。
#[tauri::command]
pub async fn hand_off_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
) -> Result<bool, String> {
    Ok(release_task_process(
        &app,
        &task_manager,
        &task_id,
        &project_path,
        ReleaseKind::HandOff,
    ))
}

#[tauri::command]
pub async fn complete_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
) -> Result<(), String> {
    task_manager
        .manually_completed_tasks
        .lock()
        .insert(task_id.clone());
    task_manager.cancelled_tasks.lock().remove(&task_id);

    let child_arc = task_manager.child_handles.lock().get(&task_id).cloned();
    if let Some(arc) = child_arc {
        if let Ok(mut child) = arc.lock() {
            // 优雅终止：happy 借此跑 cleanup(archive:false) 清僵尸态并保留会话可 resume。
            terminate_child_graceful(child.as_mut());
        }
    } else {
        // No live child means no exit monitor will consume this marker.
        task_manager
            .manually_completed_tasks
            .lock()
            .remove(&task_id);
    }

    // 释放已声明的会话路径，确保相同提示词的任务可以重新运行
    release_claimed_session_paths(&task_manager, &task_id);

    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": "done" }),
    );

    // 清理任务附件
    let _ = fs::remove_dir_all(task_attachments_dir(&project_path, &task_id));
    crate::event_watcher::cleanup_task_events(&task_id);

    Ok(())
}

#[tauri::command]
pub async fn get_active_task_ids(
    task_manager: State<'_, TaskManager>,
) -> Result<Vec<String>, String> {
    Ok(task_manager
        .child_handles
        .lock()
        .keys()
        .cloned()
        .collect())
}

#[tauri::command]
pub async fn reset_task_process(
    task_manager: State<'_, TaskManager>,
    task_id: String,
) -> Result<(), String> {
    task_manager.cancelled_tasks.lock().remove(&task_id);
    task_manager
        .manually_completed_tasks
        .lock()
        .remove(&task_id);
    let child_arc = {
        let mut masters = task_manager.pty_masters.lock();
        let mut writers = task_manager.pty_writers.lock();
        let mut children = task_manager.child_handles.lock();
        masters.remove(&task_id);
        writers.remove(&task_id);
        children.remove(&task_id)
    };

    if let Some(arc) = child_arc {
        let _ = arc.lock().unwrap().kill();
    }

    Ok(())
}

#[tauri::command]
pub async fn resume_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
    agent: String,
    session_id: String,
    _prompt: String,
    permission_mode: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_output: Channel<String>,
) -> Result<(), String> {
    let model = normalize_agent_cli_option(model, "Model identifier", MAX_MODEL_ID_BYTES)?;
    let reasoning_effort = normalize_agent_cli_option(
        reasoning_effort,
        "Reasoning effort",
        MAX_REASONING_EFFORT_BYTES,
    )?;
    task_manager.cancelled_tasks.lock().remove(&task_id);
    task_manager
        .manually_completed_tasks
        .lock()
        .remove(&task_id);

    let pair = pty_system()
        .openpty(PtySize {
            rows: rows.unwrap_or(50),
            cols: cols.unwrap_or(220),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let launch = crate::app_settings::get_agent_launch_spec(&agent);
    let is_codex = agent == "codex";
    let is_happy = agent == "happy";
    let agent_bin = if is_happy {
        crate::platform::detect_path("happy")
    } else {
        launch.program.clone()
    };
    // hook 可信时会话发现/状态由 event_watcher 驱动,跳过轮询 watcher;否则回退,
    // 且不注入 NEZHA_* 守卫变量,避免旧版但已安装 hook 的 agent 与轮询路径并行重复
    // 上报。版本统一走全局带缓存的探测。
    // 先于 cmd 构建计算,因 Codex 的 bypass flag 需加在 `resume` 子命令之前。
    let use_hooks = if is_happy {
        false
    } else {
        let agent = agent.clone();
        tokio::task::spawn_blocking(move || crate::hooks::usable_for(&agent))
            .await
            .unwrap_or(false)
    };
    let claude_pass_settings = agent != "codex"
        && (use_hooks
            || tokio::task::spawn_blocking(|| {
                let s = crate::app_settings::load_settings_internal();
                s.claude_force_default_tui
                    && crate::app_settings::claude_version_gte(crate::hooks::CLAUDE_TUI_MIN_VERSION)
            })
            .await
            .unwrap_or(false));

    let app_settings = tokio::task::spawn_blocking(crate::app_settings::load_settings_internal)
        .await
        .unwrap_or_default();

    let mut cmd = if is_happy {
        // happy resume <happySessionId>（happy 自己的 cuid，非 claude uuid）。
        // 必须是纯 `happy resume <cuid>`：任何前置 flag 都会顶掉 args[0] 的 subcommand
        // 位，令 happy 落入包装 claude 模式起新会话。故此处不复用 build_happy_cmd。
        build_happy_resume_cmd(&agent_bin, &session_id)
    } else if agent == "codex" {
        let mut c = build_codex_cmd(
            &agent_bin,
            &permission_mode,
            model.as_deref(),
            reasoning_effort.as_deref(),
        );
        // 灵妙 注入的 hook 默认未信任会被 Codex skip;来源可信,免 trust 直接运行。
        if use_hooks {
            c.arg("--dangerously-bypass-hook-trust");
        }
        c.arg("resume");
        c.arg(&session_id);
        c
    } else {
        // resume 时 session_id 已知，使用 --resume 标志
        let mut c = build_claude_cmd(
            &agent_bin,
            &permission_mode,
            model.as_deref(),
            reasoning_effort.as_deref(),
        );
        apply_fable5(&mut c, &app_settings);
        c.arg("--resume");
        c.arg(&session_id);
        // 同 run_task:hooks + force_default_tui 共用 --settings 通道。
        if claude_pass_settings {
            if let Ok(p) = crate::hooks::lingmiao_claude_settings_path() {
                if p.exists() {
                    c.arg("--settings");
                    c.arg(p.to_string_lossy().as_ref());
                }
            }
        }
        c
    };
    // Claude 会话若中途进入 worktree,jsonl 已随 cwd 搬到 worktree 编码目录;
    // `--resume` 只查「当前 cwd 对应的编码目录」,必须用会话真实 cwd 启动才能找到。
    let resume_cwd = if !is_codex && !is_happy {
        let sid = session_id.clone();
        let pp = project_path.clone();
        tokio::task::spawn_blocking(move || crate::session::resolve_claude_resume_cwd(&sid, &pp))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    cmd.cwd(resume_cwd.as_deref().unwrap_or(&project_path));
    setup_env(&mut cmd);
    if use_hooks {
        setup_hook_env(&mut cmd, &task_id, &agent);
    }
    for (key, value) in &launch.extra_env {
        cmd.env(key, value);
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    register_pty_handles(&task_manager, &task_id, pair.master, writer, child)?;

    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": "running" }),
    );

    // resume 时 session_id 已知，直接查找文件并开始监视(hook 可信时跳过)
    if is_happy {
        // happy resume：session_id 是 happy cuid，无法直接定位 claude jsonl，
        // 仍走日志 watcher 重新发现 claude 会话以支持回放。
        crate::session::spawn_happy_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
        );
    } else if !use_hooks {
        spawn_resume_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
            session_id,
            is_codex,
        );
    }
    spawn_pty_reader(
        app.clone(),
        task_id.clone(),
        OutputSink::Channel(on_output),
        PtyEmitMode::Batched {
            flush_interval: PTY_EMIT_FLUSH_INTERVAL,
            max_batch_bytes: PTY_EMIT_MAX_BATCH_BYTES,
        },
        reader,
        None,
        None,
        None,
    );
    spawn_exit_monitor(app, task_id, project_path, is_codex);

    Ok(())
}

#[tauri::command]
pub async fn fork_task(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    task_id: String,
    project_path: String,
    agent: String,
    source_session_id: String,
    permission_mode: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_output: Channel<String>,
) -> Result<(), String> {
    let model = normalize_agent_cli_option(model, "Model identifier", MAX_MODEL_ID_BYTES)?;
    let reasoning_effort = normalize_agent_cli_option(
        reasoning_effort,
        "Reasoning effort",
        MAX_REASONING_EFFORT_BYTES,
    )?;
    let launch_project_path = project_path.clone();
    let launch_task_id = task_id.clone();
    let launch_agent = agent.clone();
    let spawned = tokio::task::spawn_blocking(move || {
        spawn_fork_task_process(
            &launch_project_path,
            &launch_task_id,
            &launch_agent,
            &source_session_id,
            &permission_mode,
            model.as_deref(),
            reasoning_effort.as_deref(),
            cols.unwrap_or(220),
            rows.unwrap_or(50),
        )
    })
    .await
    .map_err(|e| format!("Fork task launch failed: {}", e))??;

    task_manager.cancelled_tasks.lock().remove(&task_id);
    task_manager
        .manually_completed_tasks
        .lock()
        .remove(&task_id);

    let SpawnedForkTask {
        master,
        reader,
        writer,
        child,
        is_codex,
        use_hooks,
    } = spawned;
    register_pty_handles(&task_manager, &task_id, master, writer, child)?;

    let _ = app.emit(
        "task-status",
        serde_json::json!({ "task_id": task_id, "status": "running" }),
    );

    // Fork 会生成全新的 session id，不能复用 resume watcher 去绑定父会话。
    // hook 不可用时把 PTY 输出转发给 /status watcher，由它发现并注册新 id。
    let session_tx = if use_hooks {
        None
    } else {
        let (session_tx, session_rx) = std::sync::mpsc::channel::<String>();
        spawn_status_session_watcher(
            app.clone(),
            task_id.clone(),
            project_path.clone(),
            is_codex,
            session_rx,
            None,
            false,
        );
        Some(session_tx)
    };
    spawn_pty_reader(
        app.clone(),
        task_id.clone(),
        OutputSink::Channel(on_output),
        PtyEmitMode::Batched {
            flush_interval: PTY_EMIT_FLUSH_INTERVAL,
            max_batch_bytes: PTY_EMIT_MAX_BATCH_BYTES,
        },
        reader,
        session_tx,
        None,
        None,
    );
    spawn_exit_monitor(app, task_id, project_path, is_codex);

    Ok(())
}

#[tauri::command]
pub async fn send_input(
    task_manager: State<'_, TaskManager>,
    task_id: String,
    data: String,
) -> Result<(), String> {
    let mut writers = task_manager.pty_writers.lock();
    if let Some(writer) = writers.get_mut(&task_id) {
        writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn resize_pty(
    task_manager: State<'_, TaskManager>,
    task_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    // 兜底：拒绝畸形尺寸。FitAddon 在容器 display:none 时可能算出 cols=2，前端
    // 三层防御漏掉的话，会把 Claude Code / Codex 这类全屏 TUI 通过 SIGWINCH
    // 排版打散到一字一行且不可恢复。前端任何路径有 bug，这里也得挡住。
    if cols < 2 || rows < 2 || cols > 10_000 || rows > 10_000 {
        return Ok(());
    }
    let masters = task_manager.pty_masters.lock();
    if let Some(master) = masters.get(&task_id) {
        master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_shell(
    app: AppHandle,
    task_manager: State<'_, TaskManager>,
    shell_id: String,
    project_path: String,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<(), String> {
    // 先终止已存在的同 ID Shell
    {
        let child_arc = task_manager
            .child_handles
            .lock()
            .get(&shell_id)
            .cloned();
        if let Some(arc) = child_arc {
            let _ = arc.lock().unwrap().kill();
        }
        task_manager.remove_pty_handles(&shell_id);
    }

    let pair = pty_system()
        .openpty(PtySize {
            rows: rows.unwrap_or(24),
            cols: cols.unwrap_or(120),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let shell = crate::platform::default_shell_command();
    let mut cmd = CommandBuilder::new(&shell.program);
    for arg in &shell.args {
        cmd.arg(arg);
    }
    cmd.cwd(&project_path);
    setup_env(&mut cmd);

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    register_pty_handles(&task_manager, &shell_id, pair.master, writer, child)?;

    // Shell 退出后清理 TaskManager 中的残留句柄
    let app_cleanup = app.clone();
    let sid_cleanup = shell_id.clone();
    let on_finish = Box::new(move || {
        let tm = app_cleanup.state::<TaskManager>();
        tm.remove_pty_handles(&sid_cleanup);
    });

    spawn_pty_reader(
        app,
        shell_id,
        OutputSink::Event {
            event_name: "shell-output",
            id_key: "shell_id",
        },
        PtyEmitMode::Immediate,
        reader,
        None,
        Some(on_finish),
        None,
    );

    Ok(())
}

#[tauri::command]
pub async fn kill_shell(
    task_manager: State<'_, TaskManager>,
    shell_id: String,
) -> Result<(), String> {
    let child_arc = task_manager
        .child_handles
        .lock()
        .get(&shell_id)
        .cloned();
    if let Some(arc) = child_arc {
        let _ = arc.lock().unwrap().kill();
    }
    task_manager.remove_pty_handles(&shell_id);
    Ok(())
}

#[cfg(test)]
mod happy_cmd_tests {
    use super::*;

    // CommandBuilder::get_argv() 返回含 program 在 [0] 的全部 argv。
    fn argv_of(c: &CommandBuilder) -> Vec<String> {
        c.get_argv()
            .iter()
            .map(|s| s.to_string_lossy().to_string())
            .collect()
    }

    #[test]
    fn happy_ask_uses_permission_default() {
        let c = build_happy_cmd("happy", "ask");
        let argv = argv_of(&c);
        assert!(
            argv.windows(2)
                .any(|w| w[0] == "--permission-mode" && w[1] == "default"),
            "ask 应映射 --permission-mode default, got {:?}",
            argv
        );
    }

    #[test]
    fn happy_auto_edit_uses_accept_edits() {
        let c = build_happy_cmd("happy", "auto_edit");
        let argv = argv_of(&c);
        assert!(
            argv.windows(2)
                .any(|w| w[0] == "--permission-mode" && w[1] == "acceptEdits"),
            "auto_edit 应映射 acceptEdits, got {:?}",
            argv
        );
    }

    #[test]
    fn happy_full_access_uses_yolo() {
        let c = build_happy_cmd("happy", "full_access");
        let argv = argv_of(&c);
        assert!(
            argv.iter().any(|a| a == "--yolo"),
            "full_access 应映射 --yolo, got {:?}",
            argv
        );
    }

    // 回归测试（根因）：happy 按 args[0] 精确匹配 subcommand。resume 命令的 `resume`
    // 必须紧跟在 program 之后（argv[1]），前面不能有 --yolo / --permission-mode 等包装
    // flag，否则 args[0] 变成 flag、匹配不上 subcommand，happy 起全新会话导致脱节。
    #[test]
    fn happy_resume_is_bare_subcommand_no_wrapper_flags() {
        let cuid = "cmrolxph00bnhmt0u3fniq471";
        let c = build_happy_resume_cmd("happy", cuid);
        let argv = argv_of(&c);
        // argv[0]=program(happy), argv[1] 必须是 resume，argv[2] 必须是 cuid。
        assert_eq!(
            argv.get(1).map(String::as_str),
            Some("resume"),
            "resume 必须紧跟 program（argv[1]），got {:?}",
            argv
        );
        assert_eq!(
            argv.get(2).map(String::as_str),
            Some(cuid),
            "cuid 必须紧跟 resume（argv[2]），got {:?}",
            argv
        );
        // 绝不能出现任何包装 flag：它们会顶掉 subcommand 位。
        assert!(
            !argv.iter().any(|a| a == "--yolo"
                || a == "--permission-mode"
                || a == "--dangerously-skip-permissions"),
            "resume 命令不得含包装 flag，got {:?}",
            argv
        );
    }
}

#[cfg(all(test, unix))]
mod terminate_tests {
    use super::*;
    use std::io::Read;
    use std::thread;
    use std::time::Duration;

    // 回归测试：happy 会话进程收到 SIGTERM 时会跑 cleanup(archive:false) 保留会话，
    // 收到 SIGKILL 则直接死、留下服务端 running 僵尸且无法优雅退出。complete_task/
    // cancel_task 必须发 SIGTERM，不能是 SIGKILL。用一个装了 TERM trap 的真实子进程
    // 区分二者：收到 SIGTERM 且 trap 生效 → 以 code 42 退出；SIGKILL 不可能得到 42。
    #[test]
    fn graceful_terminate_sends_sigterm_not_sigkill() {
        let pair = pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");

        // 后台 sleep + wait：SIGTERM 到达时 shell 能立即中断 wait 跑 trap，
        // 不必等前台 sleep 自然结束（某些 sh 对前台内建 sleep 会拖到结束才跑 handler）。
        let mut cmd = CommandBuilder::new("sh");
        cmd.args(["-c", "trap 'exit 42' TERM; sleep 10 & wait"]);
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);

        // 等 trap 装好再发信号，避免 shell 尚未注册 handler。
        thread::sleep(Duration::from_millis(300));
        terminate_child_graceful(child.as_mut());

        let status = child.wait().expect("wait");
        // trap 捕获 SIGTERM 后 `exit 42`；若发的是 SIGKILL 则进程被信号杀死，exit code 非 42。
        assert_eq!(
            status.exit_code(),
            42,
            "应发 SIGTERM 让进程跑 TERM trap 优雅退出（exit 42），实际 exit_code={}",
            status.exit_code()
        );
    }

    // 终审 Issue 5：对账可能对一个早已没有进程的 interrupted 任务走放手路径，
    // 此时 toast 说「本地进程已停止」是假话。命令要如实回报有没有真杀到东西。
    #[test]
    fn release_reports_whether_a_live_child_was_terminated() {
        let pair = pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .expect("openpty");
        let mut cmd = CommandBuilder::new("sh");
        cmd.args(["-c", "sleep 10 & wait"]);
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        thread::sleep(Duration::from_millis(200));

        assert!(
            terminate_if_present(Some(child.as_mut())),
            "有活子进程时应报告已终止"
        );
        assert!(
            !terminate_if_present(None),
            "无活子进程时应报告没杀到东西（别让 UI 说谎）"
        );
        let _ = child.wait();
    }

    // 回归（终审 Issue 1）：`release_plan` 那张表说转走不删附件，但真正执行删除的是
    // `finalize_task_exit`——它只看 cancelled 标记，于是表被绕过、附件照样删。
    // 这里测的是**消费表的那一侧**：给定「这次放手是转走」，删附件的闸门必须关。
    #[test]
    fn exit_cleanup_keeps_attachments_after_hand_off() {
        assert!(
            !should_cleanup_attachments_on_exit(Some(ReleaseKind::HandOff), false),
            "转走后 finalize_task_exit 不能删附件——路径已写进提示词，CloudCLI 侧 agent 还要读"
        );
        assert!(
            should_cleanup_attachments_on_exit(Some(ReleaseKind::Cancel), false),
            "取消要删附件（既有行为）"
        );
        assert!(
            should_cleanup_attachments_on_exit(None, true),
            "手动标记完成要删附件（既有行为）"
        );
    }

    // 转走与取消共用一条终止路径，差异全在这张表里。表错了的后果都是用户可见的：
    // status 错 → 任务显示成「已取消」（转走不是取消，工作还在继续）；
    // 清附件错 → CloudCLI 侧 agent 按提示词里的路径读图读不到。
    #[test]
    fn hand_off_release_plan_differs_from_cancel_in_two_places() {
        let cancel = release_plan(ReleaseKind::Cancel);
        let hand_off = release_plan(ReleaseKind::HandOff);

        assert_eq!(cancel.emit_status, "cancelled");
        assert_eq!(hand_off.emit_status, "handed_off");

        assert!(cancel.cleanup_attachments, "取消要清附件");
        assert!(
            !hand_off.cleanup_attachments,
            "转走**不能**清附件——路径已写进提示词，CloudCLI 侧 agent 还要读"
        );
    }

    // 2026-10-25 实测（A/B 两组）：busy 态 SIGTERM 后 registry 能否被 CLI 自己删掉，
    // 取决于**信号发出后是否继续消费 PTY 输出**。cleanup 阶段 CLI 仍要往 pty 写，
    // 读端不消费 → buffer 满 → write 阻塞 → cleanup 跑不完 → registry 残留 →
    // CloudCLI 的 isTakeoverSafe 因 status 不在白名单而拒绝接管，会话困到 60 分钟
    // 信任窗口过期。所以终止路径**不得**先摘掉 pty reader/master 再发信号。
    #[test]
    fn hand_off_release_plan_keeps_pty_attached_for_cleanup_drain() {
        assert!(
            !release_plan(ReleaseKind::HandOff).detach_pty_before_signal,
            "转走必须保持 pty reader 存活，否则 CLI 的 cleanup 写 pty 时阻塞、删不掉 registry"
        );
        assert!(
            !release_plan(ReleaseKind::Cancel).detach_pty_before_signal,
            "取消同理（既有行为，防回退）"
        );
    }

    // 上一条测的是「计划里不摘 pty」，这条测真因本身：同一个在 TERM trap 里写大量
    // 输出的进程，读端持续消费时能跑完 trap，读端不消费时卡死。守住的是「为什么
    // 不能摘 pty」这个事实不被后人当成多余的谨慎删掉。
    #[test]
    fn draining_pty_lets_term_trap_finish_writing() {
        fn run(drain: bool) -> Option<u32> {
            let pair = pty_system()
                .openpty(PtySize {
                    rows: 24,
                    cols: 80,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .expect("openpty");
            let mut reader = pair.master.try_clone_reader().expect("reader");
            let mut cmd = CommandBuilder::new("sh");
            // trap 里写 ~256KB，远超 pty buffer（典型 64KB 以下）。读端不消费必然阻塞。
            cmd.args([
                "-c",
                "trap 'i=0; while [ $i -lt 2048 ]; do \
                 printf \"%0128d\\n\" $i; i=$((i+1)); done; exit 42' TERM; sleep 10 & wait",
            ]);
            let mut child = pair.slave.spawn_command(cmd).expect("spawn");
            drop(pair.slave);

            let draining = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(drain));
            let flag = draining.clone();
            let pump = thread::spawn(move || {
                let mut buf = [0u8; 8192];
                while flag.load(std::sync::atomic::Ordering::Relaxed) {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                }
            });

            thread::sleep(Duration::from_millis(300));
            terminate_child_graceful(child.as_mut());

            // 给 trap 充分时间；卡住的那一侧不会在 3 秒内退出。
            let deadline = std::time::Instant::now() + Duration::from_secs(3);
            let mut code = None;
            while std::time::Instant::now() < deadline {
                if let Ok(Some(st)) = child.try_wait() {
                    code = Some(st.exit_code());
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            draining.store(false, std::sync::atomic::Ordering::Relaxed);
            let _ = child.kill();
            let _ = pump.join();
            code
        }

        assert_eq!(
            run(true),
            Some(42),
            "读端持续消费时，TERM trap 应能写完全部输出并以 42 退出"
        );
        assert_ne!(
            run(false),
            Some(42),
            "读端不消费时 trap 会在写 pty 时阻塞、跑不完——这正是不能提前摘掉 pty reader 的原因"
        );
    }
}
