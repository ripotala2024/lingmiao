//! 把灵妙的任务名写到 CloudCLI 的会话上。
//!
//! 为什么需要：两边索引的是同一批 claude 会话（`~/.claude/projects/**/*.jsonl`），
//! 灵妙按任务名显示，CloudCLI 自己从 transcript 的 `last-prompt` 提标题——同一个
//! 会话在两处叫不同名字，接管时得靠时间戳和项目路径猜，而那是用户手上最容易错的
//! 一步。
//!
//! **走 REST 不写它的库**：`~/.cloudcli/auth.db` 是 better-sqlite3，服务常开时并发写
//! 有锁风险，而且绕过服务改名不会触发它的缓存失效。现成通路是
//! `PUT /api/providers/sessions/:id` + `{summary}`（实测 200）。
//!
//! **写进去不会被它的扫描覆盖**：`claude-session-synchronizer.provider.ts` 在
//! `custom_name` 非空且不等于 `'Untitled Claude Session'` 时直接沿用，不再回头读
//! transcript。所以回填是稳定的，不会下一轮扫描就被打回去。

use serde::Serialize;
use std::collections::HashMap;

use super::{
    authed_request_with_body, load_config, resolve_base_url, validate_session_id, CloudCliConfig,
};
use crate::storage::Task;

/// CloudCLI 侧 `summary` 的长度上限（`provider.routes.ts::parseSessionRenameSummary`
/// 超过 500 返回 400）。它自己入库前还会 `normalizeSessionName` 截到 120，所以这里
/// 按 500 截只为避免白跑一次请求——不是为了对齐它的显示长度。
const MAX_SUMMARY_LEN: usize = 500;

/// 一轮同步的结果。
///
/// 三个计数分开是因为它们对应三种不同的用户动作：`renamed` 是成功，`skipped` 说明
/// 「那个会话 CloudCLI 还没索引到」（等 6 秒轮询，或者会话文件已被清理），`failed`
/// 才需要看错误。合成一个「成功 N 条」会让后两种都显示为静默丢失。
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct NameSyncReport {
    /// 送进来的待同步条数。
    pub total: usize,
    pub renamed: usize,
    /// CloudCLI 侧查不到该会话（404 / SESSION_NOT_FOUND）。
    pub skipped: usize,
    pub failed: usize,
    /// 第一条失败的原因，供界面显示。全部成功时为 `None`。
    #[serde(rename = "firstError")]
    pub first_error: Option<String>,
}

/// 一条待同步的「会话 → 名字」。
#[derive(serde::Deserialize, Debug, Clone)]
pub struct NameSyncItem {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub name: String,
}

/// 从一份 `tasks.json` 的内容里挑出该同步的任务。
///
/// **只要 `claude_session_id`**：那是两边共享的那一个 id（CloudCLI 的 `sessions` 表里
/// 磁盘扫出来的 claude 会话 `session_id == provider_session_id`，实测 24250 条里
/// 24242 条如此）。codex 任务的 `codex_session_id` 在对方库里是另一个 provider 的行，
/// 拿它去 PUT 要么 404、要么改到一个无关的会话上。
///
/// **解析失败返回空而不是 `Err`**：`storage::load_project_tasks` 对损坏的
/// `tasks.json` 会把文件挪到 `tasks.json.corrupt-<ts>`，那是启动路径该做的事。
/// 同步名字是个只读的附带动作，不该因为某个项目的文件坏了就动用户的数据，
/// 也不该因此中止另外 51 个项目的同步。
fn items_from_tasks_json(raw: &str) -> Vec<NameSyncItem> {
    let Ok(tasks) = serde_json::from_str::<Vec<Task>>(raw) else {
        return Vec::new();
    };
    tasks
        .into_iter()
        .filter_map(|t| {
            Some(NameSyncItem {
                session_id: t.claude_session_id?,
                name: t.name?,
            })
        })
        .collect()
}

/// 扫 `~/.lingmiao/projects/*/tasks.json`，收集所有带 claude 会话的任务名。
///
/// **在 Rust 侧扫而不是从前端传 `tasks`**：设置对话框拿不到任务列表（它挂在
/// `SidebarFooterActions` 下，与 `App.tsx` 的 `tasks` 隔着四层组件），为这一个动作
/// 把 `tasks` 透传下来会给四个组件各加一个它们都不用的 prop。而且前端的 `tasks`
/// 只含**已加载项目**的任务——冷启动后没打开过项目时那是空数组，用户点下去会得到
/// 「没有可同步的」，而磁盘上有八百条。
fn collect_from_disk() -> Vec<NameSyncItem> {
    let Ok(dir) = crate::storage::lingmiao_dir() else {
        return Vec::new();
    };
    let projects = dir.join("projects");
    let Ok(entries) = std::fs::read_dir(&projects) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path().join("tasks.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            out.extend(items_from_tasks_json(&raw));
        }
    }
    out
}

/// 改名端点。**前缀是 `/api/providers`**——漏掉不会得到 404，而是 200 + 一整篇
/// SPA 的 HTML，然后在 JSON 解析处炸掉（与 `build_handoff_url` 同一个坑）。
fn build_rename_url(base: &str, session_id: &str) -> String {
    format!(
        "{}/api/providers/sessions/{}",
        base.trim_end_matches('/'),
        session_id
    )
}

/// 一条 rename 请求该怎么收场。
#[derive(Debug, PartialEq, Eq)]
enum RenameOutcome {
    Renamed,
    /// 对方没索引到这个会话。**不算失败**：会话文件可能已被清理，或 watcher 的
    /// 6 秒轮询还没跑到。当成失败会让一次正常的批量回填显示成「几十条出错」。
    Skipped,
    Failed,
}

fn classify_rename_status(status: Option<u16>, body: &str) -> RenameOutcome {
    match status {
        Some(s) if (200..300).contains(&s) => RenameOutcome::Renamed,
        Some(404) => RenameOutcome::Skipped,
        // 200 带 SESSION_NOT_FOUND 不会发生（那条路径返回 404），但 400
        // `INVALID_SESSION_SUMMARY` 会——那是我们送了空名字，属于调用方的错。
        Some(_) => RenameOutcome::Failed,
        // 连接失败：服务没跑。按失败计，因为批量回填是用户主动点的，
        // 「服务没开」必须说出来而不是静默跳过 805 条。
        None => {
            let _ = body;
            RenameOutcome::Failed
        }
    }
}

/// 待同步项里哪些值得发请求。
///
/// 空名字要挡住：CloudCLI 对空 `summary` 返回 400，而那条请求本来就不该发——
/// 灵妙里没名字的任务（还没生成任务名）不该把对方已有的标题擦成空。
///
/// 去重按 sessionId 保留**最后一条**：灵妙侧一个 sessionId 只会挂一个任务
/// （实测 837 条无重复），但这里不依赖那个前提，重复时后写的覆盖前面的。
fn plan_sync(items: Vec<NameSyncItem>) -> Vec<NameSyncItem> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut out: Vec<NameSyncItem> = Vec::new();
    for item in items {
        let name = item.name.trim();
        if name.is_empty() || item.session_id.trim().is_empty() {
            continue;
        }
        if validate_session_id(item.session_id.trim()).is_err() {
            continue;
        }
        let normalized = NameSyncItem {
            session_id: item.session_id.trim().to_string(),
            name: truncate_summary(name),
        };
        match seen.get(&normalized.session_id) {
            Some(&idx) => out[idx] = normalized,
            None => {
                seen.insert(normalized.session_id.clone(), out.len());
                out.push(normalized);
            }
        }
    }
    out
}

/// 按**字符**截断，不是按字节。任务名是中文为主，按字节截会切出半个 UTF-8
/// 序列，`serde_json` 不会报错（它序列化的是 `String`，已经是合法 UTF-8），
/// 但 `&s[..500]` 会 panic。
fn truncate_summary(name: &str) -> String {
    if name.chars().count() <= MAX_SUMMARY_LEN {
        return name.to_string();
    }
    name.chars().take(MAX_SUMMARY_LEN).collect()
}

/// 改一个会话的名字。`Ok` 的三态由 `RenameOutcome` 表达。
async fn rename_one(cfg: &CloudCliConfig, item: &NameSyncItem) -> (RenameOutcome, String) {
    let url = build_rename_url(&resolve_base_url(Some(cfg)), &item.session_id);
    let body = serde_json::json!({ "summary": item.name });
    match authed_request_with_body(reqwest::Method::PUT, &url, cfg, Some(body)).await {
        Ok((status, body)) => {
            let outcome = classify_rename_status(status, &body);
            let detail = match outcome {
                RenameOutcome::Failed => match status {
                    Some(s) => format!("HTTP {s}"),
                    None => "cloudcli.names.unreachable".to_string(),
                },
                _ => String::new(),
            };
            (outcome, detail)
        }
        // 取 token 失败（凭据错、服务不可达）。错误串可能是纯 i18n key，
        // 原样带出去由前端过一道 `t()`。
        Err(e) => (RenameOutcome::Failed, e),
    }
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

/// 把一批「会话 → 任务名」写到 CloudCLI。
///
/// `items` 为 `None` 时自己扫盘（设置面板的一键回填）；给了就只同步那些
/// （交接那一刻只同步一条）。两条路径共用同一套 `plan_sync` 与计数，否则
/// 「交接时写进去的名字」与「回填写进去的名字」可能按不同规则截断。
///
/// **串行发**，不并发：批量回填可达八百多条，并发打一个本机单进程 node 服务没有
/// 收益（它的 rename 是一条 UPDATE，瓶颈在往返而不在它的处理），而并发会让
/// 「失败时停下来」变得不确定。实测单条往返约 3ms，805 条约 2.5 秒。
///
/// 连接层失败（服务没跑）会**立刻中止整轮**：继续发剩下八百次注定失败的请求，
/// 只是让用户多等 805 × 10 秒的超时。
#[tauri::command]
pub async fn cloudcli_sync_session_names(
    items: Option<Vec<NameSyncItem>>,
) -> Result<NameSyncReport, String> {
    let raw = match items {
        Some(given) => given,
        // 扫盘是文件 I/O，必须进 spawn_blocking——52 个项目各一次 read_to_string。
        None => tokio::task::spawn_blocking(collect_from_disk)
            .await
            .map_err(|e| e.to_string())?,
    };
    let planned = plan_sync(raw);
    let mut report = NameSyncReport {
        total: planned.len(),
        ..Default::default()
    };
    if planned.is_empty() {
        return Ok(report);
    }

    let cfg = tokio::task::spawn_blocking(load_config)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "cloudcli.names.notConfigured".to_string())?;

    for item in &planned {
        let (outcome, detail) = rename_one(&cfg, item).await;
        match outcome {
            RenameOutcome::Renamed => report.renamed += 1,
            RenameOutcome::Skipped => report.skipped += 1,
            RenameOutcome::Failed => {
                report.failed += 1;
                if report.first_error.is_none() {
                    report.first_error = Some(detail.clone());
                }
                // 服务不可达：后面每条都会等满超时，没有继续的意义。
                if detail == "cloudcli.names.unreachable" {
                    report.failed = report.total - report.renamed - report.skipped;
                    break;
                }
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(sid: &str, name: &str) -> NameSyncItem {
        NameSyncItem {
            session_id: sid.into(),
            name: name.into(),
        }
    }

    const SID: &str = "b216bdbc-d6c6-4c2e-b47a-83696e3d9152";

    /// 对真实的 `~/.lingmiao/projects/*/tasks.json` 跑一遍扫盘。
    ///
    /// 单测里那几条 json 是我手写的，验的是 serde 的字段名对不对。这条验的是
    /// **真实数据真的能被扫出来**——`storage::Task` 的 serde 重命名漏一个字段，
    /// 整个扫盘会静默返回空数组，而界面显示的是「没有可同步的」。
    #[test]
    #[ignore = "读用户真实数据，手动联调用"]
    fn live_the_disk_scan_finds_real_tasks() {
        let items = collect_from_disk();
        eprintln!("扫出 {} 条带 claude 会话的任务名", items.len());
        assert!(!items.is_empty(), "真实数据里该有任务");
        let planned = plan_sync(items);
        eprintln!("去重与校验后 {} 条待同步", planned.len());
        eprintln!("样本: {:?}", planned.iter().take(3).collect::<Vec<_>>());
        assert!(!planned.is_empty());
    }

    #[test]
    fn the_rename_url_carries_the_providers_prefix() {
        // 漏掉 `/api/providers` 不会得到 404，而是 200 + 一整篇 SPA 的 HTML。
        // 归因成本远高于 404，所以拼 URL 必须有测试锁着（同 build_handoff_url）。
        assert_eq!(
            build_rename_url("http://127.0.0.1:3001/", SID),
            format!("http://127.0.0.1:3001/api/providers/sessions/{SID}")
        );
    }

    #[test]
    fn a_session_cloudcli_has_not_indexed_yet_is_skipped_not_failed() {
        // 404 的常见原因不是「会话不存在」，是 watcher 的 6 秒轮询还没跑到，
        // 或者会话文件已被清理。算成失败会让一次正常的批量回填显示成
        // 「几十条出错」，用户据此去排查一个不存在的问题。
        assert_eq!(classify_rename_status(Some(404), ""), RenameOutcome::Skipped);
        assert_eq!(classify_rename_status(Some(200), ""), RenameOutcome::Renamed);
        assert_eq!(classify_rename_status(Some(400), ""), RenameOutcome::Failed);
        assert_eq!(classify_rename_status(Some(401), ""), RenameOutcome::Failed);
    }

    #[test]
    fn an_unreachable_service_counts_as_failure_not_a_silent_skip() {
        // 批量回填是用户主动点的。服务没开时静默跳过 805 条，界面会显示
        // 「同步完成，0 条」——与「全都已经一致」无法区分。
        assert_eq!(classify_rename_status(None, ""), RenameOutcome::Failed);
    }

    #[test]
    fn tasks_without_a_name_are_not_sent() {
        // 还没生成任务名的任务送上去是一个空 summary：CloudCLI 返回 400，
        // 而我们本来也不该把对方已有的标题擦掉。
        let planned = plan_sync(vec![item(SID, ""), item(SID, "   ")]);
        assert!(planned.is_empty());
    }

    #[test]
    fn a_malformed_session_id_never_reaches_the_url() {
        // sessionId 直接拼进 URL 路径。含 `/` 或 `..` 的值会把请求打到别的端点，
        // 而那个端点可能是 DELETE 语义的某条路由。
        let planned = plan_sync(vec![
            item("../../etc/passwd", "x"),
            item("abc/def", "x"),
            item("", "x"),
        ]);
        assert!(planned.is_empty(), "{planned:?}");
    }

    #[test]
    fn a_long_name_is_truncated_by_characters_not_bytes() {
        // 任务名以中文为主（一个字 3 字节）。按字节截会切出半个 UTF-8 序列，
        // 而 `&s[..500]` 对那种位置是 panic，不是错误返回。
        let long = "灵".repeat(600);
        let planned = plan_sync(vec![item(SID, &long)]);
        assert_eq!(planned.len(), 1);
        assert_eq!(planned[0].name.chars().count(), MAX_SUMMARY_LEN);
        // 截断后仍是合法 UTF-8（能走到这里就说明没 panic，但显式断言意图）。
        assert!(planned[0].name.ends_with('灵'));
    }

    #[test]
    fn a_name_at_the_limit_is_left_alone() {
        let exact = "x".repeat(MAX_SUMMARY_LEN);
        let planned = plan_sync(vec![item(SID, &exact)]);
        assert_eq!(planned[0].name.chars().count(), MAX_SUMMARY_LEN);
    }

    #[test]
    fn duplicate_session_ids_collapse_to_the_last_one() {
        // 灵妙侧一个 sessionId 只挂一个任务（实测 837 条无重复），但不依赖
        // 那个前提：重复时发两次请求只是让后一次赢，白跑一个往返。
        let planned = plan_sync(vec![item(SID, "旧名字"), item(SID, "新名字")]);
        assert_eq!(planned.len(), 1);
        assert_eq!(planned[0].name, "新名字");
    }

    #[test]
    fn surrounding_whitespace_is_trimmed_from_both_fields() {
        let planned = plan_sync(vec![NameSyncItem {
            session_id: format!("  {SID}  "),
            name: "  修一个 bug  ".into(),
        }]);
        assert_eq!(planned[0].session_id, SID);
        assert_eq!(planned[0].name, "修一个 bug");
    }

    /// 一份最小的 `tasks.json`，字段按 `storage::Task` 的 serde 名字。
    fn tasks_json(extra: &str) -> String {
        format!(
            r#"[{{
                "id":"t1","projectId":"p1","name":"修一个 bug","prompt":"x",
                "agent":"claude","permissionMode":"ask","status":"done",
                "createdAt":1,"claudeSessionId":"{SID}"
            }}{extra}]"#
        )
    }

    #[test]
    fn only_claude_sessions_are_collected() {
        // codex 任务的 codexSessionId 在对方库里是另一个 provider 的行。拿它去 PUT
        // 要么 404、要么把灵妙的名字写到一个无关的会话上——后者不报错。
        let codex = r#",{
            "id":"t2","projectId":"p1","name":"codex 的任务","prompt":"x",
            "agent":"codex","permissionMode":"ask","status":"done",
            "createdAt":2,"codexSessionId":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        }"#;
        let items = items_from_tasks_json(&tasks_json(codex));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].session_id, SID);
    }

    #[test]
    fn a_task_without_a_name_is_not_collected() {
        // 还没生成任务名的任务（启动后命名是异步的）送上去是个空 summary。
        let unnamed = r#",{
            "id":"t3","projectId":"p1","prompt":"x",
            "agent":"claude","permissionMode":"ask","status":"running",
            "createdAt":3,"claudeSessionId":"ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee"
        }"#;
        let items = items_from_tasks_json(&tasks_json(unnamed));
        assert_eq!(items.len(), 1, "{items:?}");
    }

    #[test]
    fn a_corrupt_tasks_file_yields_nothing_instead_of_being_moved_aside() {
        // `storage::load_project_tasks` 对损坏文件会把它挪到 tasks.json.corrupt-<ts>。
        // 那是启动路径该做的事。同步名字是只读的附带动作——因为某个项目的文件坏了
        // 就动用户的数据，或者中止另外 51 个项目的同步，两者都不可接受。
        for bad in ["", "not json", "{}", "[{\"id\":1}]"] {
            assert!(items_from_tasks_json(bad).is_empty(), "{bad:?}");
        }
    }

    #[test]
    fn an_empty_batch_reports_zero_instead_of_erroring() {
        // 没有可同步的任务不是错误——用户可能刚建完项目还没跑过会话。
        // 这里只断言 plan 的结果：命令在 planned 为空时提前返回，不去读凭据，
        // 所以「没配凭据 + 没有可同步的」不该报「未配置」。
        assert!(plan_sync(vec![]).is_empty());
    }
}
