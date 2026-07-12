// ── Session metrics ───────────────────────────────────────────────────────────

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::HashMap;

#[derive(serde::Serialize, Clone, Default)]
pub(crate) struct SessionMetrics {
    pub(crate) tool_calls: u64,
    pub(crate) duration_secs: f64,
    pub(crate) session_file_bytes: u64,
    /// 任务累计 token 消耗（包含缓存命中 / reasoning），用于 UI"总消耗"。
    pub(crate) total_tokens: u64,
    /// 当前上下文占用（最后一轮 prompt 大小）。Codex 直读，Claude 由最后一条 assistant 推导。
    pub(crate) context_tokens: u64,
    /// 模型上下文窗口大小。仅 Codex 自带；Claude session 不暴露此值，留 0 让前端隐藏。
    pub(crate) context_window: u64,
}

/// 增量读缓存条目：记录已消费到的字节偏移及累加/最新态，
/// 使追加写入的会话文件无需每次全量重读整个文件。
#[derive(Clone, Default)]
struct MetricsCacheEntry {
    last_size: u64,
    last_offset: u64,             // 已消费到的字节偏移
    first_ts_raw: Option<String>, // 首行原始 timestamp 串，用于重写检测（仅全量读时写入）
    // 累加/最新态（Claude 与 Codex 共用字段，未用到的留默认）
    input_tokens: u64,
    output_tokens: u64,
    cache_creation: u64,
    cache_read: u64,
    last_context: u64,
    tool_calls: u64,
    codex_last_token_info: Option<Value>,
    codex_context_window: u64,
    first_ts: Option<f64>,
    last_ts: Option<f64>,
    is_codex: bool,
}

/// 缓存：session_path → 增量读游标 + 累加态
static METRICS_CACHE: Lazy<Mutex<HashMap<String, MetricsCacheEntry>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn parse_rfc3339_secs(ts: &str) -> Option<f64> {
    chrono::DateTime::parse_from_rfc3339(ts)
        .ok()
        .map(|dt| dt.timestamp() as f64 + dt.timestamp_subsec_millis() as f64 / 1000.0)
}

fn track_timestamp(val: &Value, first: &mut Option<f64>, last: &mut Option<f64>) {
    if let Some(ts_str) = val.get("timestamp").and_then(|v| v.as_str()) {
        if let Some(ts) = parse_rfc3339_secs(ts_str) {
            if first.is_none() {
                *first = Some(ts);
            }
            *last = Some(ts);
        }
    }
}

fn duration_from(first: Option<f64>, last: Option<f64>) -> f64 {
    match (first, last) {
        (Some(a), Some(b)) => (b - a).max(0.0),
        _ => 0.0,
    }
}

/// 探测格式：与 `session.rs::is_codex_format` 保持一致——前 10 行内出现
/// `type=session_meta` 或 `type=event_msg` 即视为 Codex。
/// Why: Codex 各版本 `payload.originator` 取值漂移（codex_cli_rs / codex-tui / ...），
/// 仅靠 originator 前缀判定会让部分可正常回放的 Codex session 被错走 Claude 解析，
/// token/tool_calls 全部归零；判定标准必须与会话查看器保持一致。
fn is_codex_session(content: &str) -> bool {
    for line in content.lines().take(10) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("session_meta") | Some("event_msg") => return true,
            _ => {}
        }
    }
    false
}

// 保留：全量解析的参考实现。`accumulate_into` 增量重写了同等逐行逻辑（并额外维护
// first_ts/last_ts 供后续增量续算 duration），因此下面三个函数当前无调用点；
// 按 brief 要求原样保留，供 Task 2+ 需要独立全量解析时复用。
#[allow(dead_code)]
fn parse_claude_metrics(content: &str) -> SessionMetrics {
    let mut input_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;
    let mut cache_creation: u64 = 0;
    let mut cache_read: u64 = 0;
    let mut tool_calls: u64 = 0;
    let mut last_context: u64 = 0;
    let mut first_ts: Option<f64> = None;
    let mut last_ts: Option<f64> = None;

    for line in content.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line) else { continue };
        track_timestamp(&val, &mut first_ts, &mut last_ts);

        if val.get("type").and_then(|v| v.as_str()) != Some("assistant") {
            continue;
        }
        let Some(message) = val.get("message") else { continue };

        if let Some(usage) = message.get("usage") {
            let inp = usage.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let out = usage.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cc = usage.get("cache_creation_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cr = usage.get("cache_read_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            input_tokens += inp;
            output_tokens += out;
            cache_creation += cc;
            cache_read += cr;
            // 最后一条 assistant 的 prompt 总大小 ≈ 当前上下文占用
            last_context = inp + cc + cr;
        }

        if let Some(arr) = message.get("content").and_then(|v| v.as_array()) {
            for item in arr {
                if item.get("type").and_then(|v| v.as_str()) == Some("tool_use") {
                    tool_calls += 1;
                }
            }
        }
    }

    SessionMetrics {
        tool_calls,
        duration_secs: duration_from(first_ts, last_ts),
        session_file_bytes: 0,
        total_tokens: input_tokens + output_tokens + cache_creation + cache_read,
        context_tokens: last_context,
        context_window: 0, // Claude session 不带窗口大小
    }
}

#[allow(dead_code)]
fn parse_codex_metrics(content: &str) -> SessionMetrics {
    let mut tool_calls: u64 = 0;
    let mut last_token_info: Option<Value> = None;
    let mut first_ts: Option<f64> = None;
    let mut last_ts: Option<f64> = None;

    for line in content.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line) else { continue };
        track_timestamp(&val, &mut first_ts, &mut last_ts);

        let t = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let payload = val.get("payload");
        let pt = payload
            .and_then(|p| p.get("type"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        match (t, pt) {
            ("event_msg", "token_count") => {
                if let Some(info) = payload.and_then(|p| p.get("info")) {
                    if !info.is_null() {
                        last_token_info = Some(info.clone());
                    }
                }
            }
            ("response_item", "function_call") | ("response_item", "custom_tool_call") => {
                tool_calls += 1;
            }
            _ => {}
        }
    }

    let (total_tokens, context_tokens, context_window) =
        if let Some(info) = last_token_info.as_ref() {
            let total = info.get("total_token_usage");
            let last = info.get("last_token_usage");
            let tot = total
                .and_then(|t| t.get("total_tokens"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let ctx = last
                .and_then(|l| l.get("total_tokens"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let win = info
                .get("model_context_window")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            (tot, ctx, win)
        } else {
            (0, 0, 0)
        };

    SessionMetrics {
        tool_calls,
        duration_secs: duration_from(first_ts, last_ts),
        session_file_bytes: 0,
        total_tokens,
        context_tokens,
        context_window,
    }
}

#[allow(dead_code)]
pub(crate) fn parse_session_metrics_from_path(path: &std::path::Path) -> SessionMetrics {
    let Ok(content) = std::fs::read_to_string(path) else {
        return SessionMetrics::default();
    };
    let session_file_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let mut metrics = if is_codex_session(&content) {
        parse_codex_metrics(&content)
    } else {
        parse_claude_metrics(&content)
    };
    metrics.session_file_bytes = session_file_bytes;
    metrics
}

/// 把逐行 parse 累加到 entry：Claude 分支累加 token/tool_calls，
/// 若一行 assistant usage 出现则覆盖 last_context；Codex 分支覆盖
/// codex_last_token_info 为最后一条 token_count 事件。
/// 增量段若无对应字段的新数据，entry 上的旧累加值保持不变（不归零）。
fn accumulate_into(entry: &mut MetricsCacheEntry, content: &str) {
    if entry.is_codex {
        for line in content.lines() {
            let Ok(val) = serde_json::from_str::<Value>(line) else { continue };
            track_timestamp(&val, &mut entry.first_ts, &mut entry.last_ts);

            let t = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let payload = val.get("payload");
            let pt = payload
                .and_then(|p| p.get("type"))
                .and_then(|v| v.as_str())
                .unwrap_or("");

            match (t, pt) {
                ("event_msg", "token_count") => {
                    if let Some(info) = payload.and_then(|p| p.get("info")) {
                        if !info.is_null() {
                            entry.codex_last_token_info = Some(info.clone());
                        }
                    }
                }
                ("response_item", "function_call") | ("response_item", "custom_tool_call") => {
                    entry.tool_calls += 1;
                }
                _ => {}
            }
        }
    } else {
        for line in content.lines() {
            let Ok(val) = serde_json::from_str::<Value>(line) else { continue };
            track_timestamp(&val, &mut entry.first_ts, &mut entry.last_ts);

            if val.get("type").and_then(|v| v.as_str()) != Some("assistant") {
                continue;
            }
            let Some(message) = val.get("message") else { continue };

            if let Some(usage) = message.get("usage") {
                let inp = usage.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let out = usage.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cc = usage.get("cache_creation_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cr = usage.get("cache_read_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                entry.input_tokens += inp;
                entry.output_tokens += out;
                entry.cache_creation += cc;
                entry.cache_read += cr;
                // 最后一条 assistant 的 prompt 总大小 ≈ 当前上下文占用；
                // 增量段若无 assistant usage 则不进这个分支，entry.last_context 保留上次值。
                entry.last_context = inp + cc + cr;
            }

            if let Some(arr) = message.get("content").and_then(|v| v.as_array()) {
                for item in arr {
                    if item.get("type").and_then(|v| v.as_str()) == Some("tool_use") {
                        entry.tool_calls += 1;
                    }
                }
            }
        }
    }
}

/// 把 entry 的累加态折算为对外的 SessionMetrics。
fn build_metrics(entry: &MetricsCacheEntry, cur_size: u64) -> SessionMetrics {
    if entry.is_codex {
        let (total_tokens, context_tokens, context_window) =
            if let Some(info) = entry.codex_last_token_info.as_ref() {
                let total = info.get("total_token_usage");
                let last = info.get("last_token_usage");
                let tot = total
                    .and_then(|t| t.get("total_tokens"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let ctx = last
                    .and_then(|l| l.get("total_tokens"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let win = info
                    .get("model_context_window")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                (tot, ctx, win)
            } else {
                (0, 0, 0)
            };
        SessionMetrics {
            tool_calls: entry.tool_calls,
            duration_secs: duration_from(entry.first_ts, entry.last_ts),
            session_file_bytes: cur_size,
            total_tokens,
            context_tokens,
            context_window,
        }
    } else {
        SessionMetrics {
            tool_calls: entry.tool_calls,
            duration_secs: duration_from(entry.first_ts, entry.last_ts),
            session_file_bytes: cur_size,
            total_tokens: entry.input_tokens + entry.output_tokens + entry.cache_creation + entry.cache_read,
            context_tokens: entry.last_context,
            context_window: entry.codex_context_window,
        }
    }
}

/// 取一段内容里第一条能解析出 timestamp 的原始字符串，用于重写检测。
fn first_timestamp_raw(content: &str) -> Option<String> {
    for line in content.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line) else { continue };
        if let Some(ts) = val.get("timestamp").and_then(|v| v.as_str()) {
            return Some(ts.to_string());
        }
    }
    None
}

/// 带增量读缓存的 session 指标解析。
///
/// 三种分支：
/// - 文件大小未变 → 直接返回缓存折算结果，零读盘。
/// - 文件增大 → 只读从 `last_offset` 起的新增字节，在缓存的累加态上继续累加/覆盖。
///   若怀疑是"大小恰好相近的重写"（新增段首行 timestamp 与缓存记录的整文件首行不一致），
///   则丢弃缓存对整文件重新全量解析一次。
/// - 文件变小，或无缓存 → 全量重新解析一次并重建缓存。
///
/// 任一步 I/O 失败 → 返回 `SessionMetrics::default()`（与全量版本行为一致）。
pub(crate) fn parse_session_metrics_cached(path: &std::path::Path) -> SessionMetrics {
    use std::io::{Read, Seek, SeekFrom};

    let path_str = path.to_string_lossy().to_string();
    let Ok(meta) = std::fs::metadata(path) else { return SessionMetrics::default() };
    let cur_size = meta.len();

    let mut cache = METRICS_CACHE.lock();
    let prev = cache.get(&path_str).cloned();

    // 判定：未变 / 增量 / 重写(全量)
    let (mut entry, start_offset, mut full_reparse) = match &prev {
        Some(e) if e.last_size == cur_size => {
            return build_metrics(e, cur_size); // 未变，零读盘
        }
        Some(e) if cur_size > e.last_size => (e.clone(), e.last_offset, false),
        _ => (MetricsCacheEntry::default(), 0u64, true), // 变小或无缓存 → 全量
    };

    // 读取从 start_offset 起的字节（增量段），或整文件（全量）
    let read_segment = |offset: u64| -> Option<String> {
        let mut file = std::fs::File::open(path).ok()?;
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut buf = String::new();
        file.read_to_string(&mut buf).ok()?;
        Some(buf)
    };

    // 重写检测兜底（仅在非全量分支需要判断）：读文件头部一小段，
    // 与缓存记录的整文件首行 timestamp 比对。不一致说明这不是纯追加
    // （例如 compact/resume 重写了文件但恰好没变小甚至变大），需要丢弃
    // 缓存对整文件重新全量解析一次。只读头部若干字节，不读整个大文件，
    // 保持这一步本身也是廉价的。
    if !full_reparse {
        if let Some(prev_ts) = entry.first_ts_raw.clone() {
            const HEAD_PROBE_BYTES: usize = 8192;
            let head_matches = {
                let mut file = std::fs::File::open(path).ok();
                match file.as_mut().and_then(|f| {
                    let mut buf = vec![0u8; HEAD_PROBE_BYTES.min(cur_size as usize)];
                    f.read_exact(&mut buf).ok().map(|_| buf)
                }) {
                    Some(bytes) => {
                        let head = String::from_utf8_lossy(&bytes);
                        first_timestamp_raw(&head).as_deref() == Some(prev_ts.as_str())
                    }
                    None => false,
                }
            };
            if !head_matches {
                full_reparse = true;
            }
        }
    }

    let Some(mut buf) = read_segment(if full_reparse { 0 } else { start_offset }) else {
        return SessionMetrics::default();
    };

    if full_reparse {
        // 确保全量分支读的是整文件（若上面因重写检测才切换为 full_reparse，
        // start_offset 可能非 0，需要重新从头读），并重建 entry。
        match read_segment(0) {
            Some(whole) => buf = whole,
            None => return SessionMetrics::default(),
        }
        entry = MetricsCacheEntry::default();
        entry.is_codex = is_codex_session(&buf);
        entry.first_ts_raw = first_timestamp_raw(&buf);
    }

    accumulate_into(&mut entry, &buf);

    entry.last_size = cur_size;
    entry.last_offset = cur_size; // 已消费到文件末尾
    let metrics = build_metrics(&entry, cur_size);
    cache.insert(path_str, entry);
    metrics
}

#[cfg(test)]
mod incremental_tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn claude_assistant_line(ts: &str, inp: u64, out: u64, tool: bool) -> String {
        let content = if tool {
            format!(r#"[{{"type":"tool_use"}}]"#)
        } else {
            format!(r#"[{{"type":"text","text":"hi"}}]"#)
        };
        format!(
            r#"{{"type":"assistant","timestamp":"{ts}","message":{{"usage":{{"input_tokens":{inp},"output_tokens":{out},"cache_creation_input_tokens":0,"cache_read_input_tokens":0}},"content":{content}}}}}"#
        )
    }

    #[test]
    fn incremental_append_accumulates_tool_calls() {
        let mut f = NamedTempFile::new().unwrap();
        writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:00.000Z", 100, 10, true)).unwrap();
        let m1 = parse_session_metrics_cached(f.path());
        assert_eq!(m1.tool_calls, 1);

        // 追加一行带 tool_use
        writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:05.000Z", 200, 20, true)).unwrap();
        let m2 = parse_session_metrics_cached(f.path());
        assert_eq!(m2.tool_calls, 2, "增量追加应在旧值上累加 tool_calls");
        assert_eq!(m2.total_tokens, 100 + 10 + 200 + 20);
    }
}

#[tauri::command]
pub async fn read_session_metrics(session_path: String) -> Result<SessionMetrics, String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&session_path);
        if !path.exists() {
            return Err(format!("Session file not found: {}", session_path));
        }
        Ok(parse_session_metrics_cached(path))
    })
    .await
    .map_err(|e| format!("read_session_metrics join error: {}", e))?
}
