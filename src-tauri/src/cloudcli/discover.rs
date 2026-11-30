//! 把 CloudCLI 网页新建的 claude 会话导入成灵妙任务。
//!
//! 为什么需要：两边索引的是同一批 `~/.claude/projects/**/*.jsonl`，所以灵妙起的任务
//! CloudCLI 一定看得见（它扫盘）。反方向不成立——在 CloudCLI 网页里新建的会话，灵妙
//! 从没见过那个进程，任务列表里就是没有，用户只能切回 web 端找。
//!
//! **判据是两个 id 分叉，不是磁盘上的任何标记**：CloudCLI 的 `sessions` 表里，磁盘扫
//! 来的会话 `session_id == provider_session_id`，而它自己新建的会话先分配 app 级
//! `session_id`、等 CLI 报出自己的 id 再填 `provider_session_id`，于是两列不同值。
//! 磁盘 JSONL 的首行**不能用**：CloudCLI 建的首行恰好是 `queue-operation`、灵妙建的是
//! `last-prompt`，但那只是两边当下的写入顺序，不是任何一侧承诺的格式。
//!
//! **直读 DB 而不走 REST**：现成的 `GET /sessions/handoff-candidates` 字段齐全，但
//! `MAX_CANDIDATES = 200` 是对方源码里的硬截断（按 `updated_at` 取前 200），实测 6 条
//! 候选里已经漏掉 2 条，而漏掉的表现是「那个会话在灵妙里就是不出现」，与功能没生效
//! 无法区分。`/sessions/recent` 能翻页但不返回 `project_path` 和 `providerSessionId`,
//! 判别和建任务所需的两个字段都缺。REST 还要求服务正在跑 + 凭据已配，而本功能该在
//! 服务常态不开时照样工作。
//!
//! **只读，绝不写**：`mod.rs` 约束⑱禁的是写那个库（better-sqlite3 并发写有锁风险，
//! 且绕过服务不触发它的缓存失效与 WS 广播）。只读打开两条都不触碰。

use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::storage::{Project, Task};

/// 任务名的字符上限。与 `names.rs::MAX_SUMMARY_LEN` 同值不是巧合——导入的名字很可能
/// 被那条路径原样同步回 CloudCLI，超过它的 500 会吃一个 400。
const MAX_NAME_LEN: usize = 500;

/// CloudCLI `sessions` 表里一行我们关心的部分。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DivergentSession {
    /// CloudCLI 自己的 app 级 id。接管三端点只认这个。
    pub session_id: String,
    /// claude CLI 报出的 id，等于磁盘 jsonl 的文件名。本地 resume 只认这个。
    pub provider_session_id: String,
    pub custom_name: Option<String>,
    pub project_path: String,
    pub jsonl_path: Option<String>,
    /// 原始时间戳串。格式**两种混用**，见 `parse_db_timestamp`。
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub handed_off_at: Option<String>,
}

/// 一轮发现的结果。
#[derive(Serialize, Debug, Default)]
pub struct DiscoverReport {
    /// 本轮新建并落盘的任务。前端据此并入 state，不必重新读一遍磁盘。
    pub imported: Vec<Task>,
    /// 读到的分叉会话总数（含已导入过、项目不在灵妙的）。供排查「为什么一条都没进来」。
    pub scanned: usize,
    /// CloudCLI 的库不存在或读不出来。**不算错误**：用户可能根本没装 CloudCLI。
    pub unavailable: bool,
}

/// CloudCLI 的凭据库路径。
fn default_db_path() -> Option<PathBuf> {
    dirs_home().map(|h| h.join(".cloudcli").join("auth.db"))
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// 读出全部「CloudCLI 网页新建」的 claude 会话。
///
/// **`mode=ro` 而非 `OpenFlags` 默认的读写**：那个库归 CloudCLI 的 better-sqlite3 管，
/// 以读写打开会创建 `-wal` / `-shm` 并参与它的锁协议，而我们只是旁观者。
///
/// 读不出来一律返回 `None` 而不是 `Err`：库不存在（没装 CloudCLI）、schema 变了、
/// 文件正被独占——三种都该降级成「没有可导入的会话」，而不是让启动路径冒一个错误。
/// 这与 `mod.rs` 约束① 对探测类命令的要求一致。
pub(crate) fn read_divergent_sessions(db: &Path) -> Option<Vec<DivergentSession>> {
    if !db.exists() {
        return None;
    }
    // URI 形式才能表达 mode=ro；immutable 不能加——那会让 SQLite 忽略 WAL，
    // 读到的可能是几小时前的快照（CloudCLI 常开，新会话全在 WAL 里）。
    let uri = format!("file:{}?mode=ro", db.to_string_lossy());
    let conn = rusqlite::Connection::open_with_flags(
        uri,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT session_id, provider_session_id, custom_name, project_path, \
                    jsonl_path, created_at, updated_at, handed_off_at \
             FROM sessions \
             WHERE provider = 'claude' \
               AND provider_session_id IS NOT NULL \
               AND provider_session_id <> session_id \
               AND COALESCE(isArchived, 0) = 0 \
               AND project_path IS NOT NULL \
               AND TRIM(project_path) <> ''",
        )
        .ok()?;
    let rows = stmt
        .query_map([], |r| {
            Ok(DivergentSession {
                session_id: r.get(0)?,
                provider_session_id: r.get(1)?,
                custom_name: r.get(2)?,
                project_path: r.get(3)?,
                jsonl_path: r.get(4)?,
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
                handed_off_at: r.get(7)?,
            })
        })
        .ok()?;
    Some(rows.flatten().collect())
}

/// 把 CloudCLI 的时间戳串转成 epoch ms。
///
/// **两种格式混用，而且同一行内就混**（实测：`created_at = "2026-10-27 11:53:28"` 配
/// `updated_at = "2026-10-27T12:43:52.333Z"`）。前者是 SQLite 的 `CURRENT_TIMESTAMP`
/// 默认值，后者是服务用 JS 写进去的。
///
/// 空格式**必须按 UTC 解析**：`CURRENT_TIMESTAMP` 产出的就是 UTC（已核对——同一行里
/// 它比带 `Z` 的 `updated_at` 早，两者同为 UTC）。当成本地时间会让任务在列表里排错
/// 8 小时，而任务列表正是按时间戳排序的。
fn parse_db_timestamp(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp_millis());
    }
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|naive| naive.and_utc().timestamp_millis())
}

/// 按字符截断。
///
/// **不能按字节**：中文一字 3 字节，`&s[..500]` 落在 UTF-8 序列中间直接 panic，而
/// CloudCLI 的会话名几乎都是中文首句。
fn truncate_name(name: &str) -> String {
    if name.chars().count() <= MAX_NAME_LEN {
        return name.to_string();
    }
    name.chars().take(MAX_NAME_LEN).collect()
}

/// 路径归一化，用于项目匹配。
///
/// `canonicalize` 失败就退回 trim 后的原串：项目目录可能已被删除或在未挂载的卷上，
/// 那时字符串相等仍是有意义的判据，直接判为不匹配会让这些项目的会话永不导入。
fn normalize_path(p: &str) -> String {
    let trimmed = p.trim();
    std::fs::canonicalize(trimmed)
        .map(|c| c.to_string_lossy().to_string())
        .unwrap_or_else(|_| trimmed.trim_end_matches('/').to_string())
}

/// 一条会话 → 一个任务。
///
/// `prompt` 与 `name` 同取 `custom_name`：我们拿不到用户在 CloudCLI 上敲的原始提问
/// （那在 transcript 里，而读它是另一件事），而 `custom_name` 本身就是对方从首条
/// 提示词提的标题，当 prompt 显示比空串有用。
///
/// `status` 固定 `handed_off`——驱动权确实在 CloudCLI 那边，而这个状态在灵妙里已有
/// 完整的展示与「接回」通路（`App.tsx::handleHandBackTask`）。不新造状态是因为
/// `TaskStatus` 的每个值都连带 `isActiveTaskStatus`、`taskNormalize`、图标、排序、
/// i18n 五处分支。
fn task_from_session(s: &DivergentSession, project_id: &str, now_ms: i64) -> Task {
    let name = s
        .custom_name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(truncate_name);
    let created = s
        .created_at
        .as_deref()
        .and_then(parse_db_timestamp)
        .unwrap_or(now_ms);
    let updated = s
        .updated_at
        .as_deref()
        .and_then(parse_db_timestamp)
        .unwrap_or(created);
    Task {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: project_id.to_string(),
        // prompt 不能是空串：任务详情页与会话匹配兜底都读它。
        prompt: name.clone().unwrap_or_else(|| s.session_id.clone()),
        name,
        agent: "claude".to_string(),
        // 这个任务不会由灵妙 spawn，权限模式只在 resume 时才用上，取最保守的默认。
        permission_mode: "ask".to_string(),
        model: None,
        reasoning_effort: None,
        status: "handed_off".to_string(),
        created_at: created,
        updated_at: Some(updated),
        attention_requested_at: None,
        // 对方没记归属时间就用创建时间：`handed_off` 状态下这个字段必须有值，
        // 缺了前端的「已转交 X 分钟」会显示成 1970。
        handed_off_at: Some(
            s.handed_off_at
                .as_deref()
                .and_then(parse_db_timestamp)
                .unwrap_or(created),
        ),
        cloudcli_session_id: Some(s.session_id.clone()),
        claude_session_id: Some(s.provider_session_id.clone()),
        claude_session_path: s
            .jsonl_path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_string),
        codex_session_id: None,
        codex_session_path: None,
        happy_session_id: None,
        happy_starting_mode: None,
        starred: None,
        failure_reason: None,
        worktree_path: None,
        worktree_branch: None,
        worktree_repo: None,
        base_branch: None,
        worktree_discarded: None,
        additions: None,
        deletions: None,
    }
}

/// 挑出该导入的会话并按项目分组。纯函数：不读磁盘、不写盘。
///
/// `known_session_ids` 要同时含两种 id——灵妙已有任务的 `claude_session_id`（可能是
/// 之前导入的，也可能是灵妙自己跑的）与 `cloudcli_session_id`。只比一种的后果是
/// 同一个会话被反复导入成新任务，每次启动多一条。
pub(crate) fn plan_import(
    sessions: &[DivergentSession],
    projects: &[Project],
    known_session_ids: &HashSet<String>,
    now_ms: i64,
) -> Vec<(String, Task)> {
    // Scoped projects get sessions directly from CloudCLI; never mirror
    // their local path into legacy task storage, including path aliases.
    let managed_paths: HashSet<String> = projects.iter()
        .filter(|p| p.cloudcli_association.is_some())
        .map(|p| normalize_path(&p.path)).collect();
    let project_by_path: Vec<(String, &str)> = projects
        .iter()
        .filter(|p| !managed_paths.contains(&normalize_path(&p.path)))
        .map(|p| (normalize_path(&p.path), p.id.as_str()))
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for s in sessions {
        if s.session_id.trim().is_empty() || s.provider_session_id.trim().is_empty() {
            continue;
        }
        if known_session_ids.contains(&s.session_id)
            || known_session_ids.contains(&s.provider_session_id)
        {
            continue;
        }
        // 同一轮内去重：一个 provider 会话理论上只有一行，但 fork 过的会话可能
        // 共用同一个 provider id，那时导入第一条就够（两条指向同一份 transcript）。
        if !seen.insert(s.provider_session_id.clone()) {
            continue;
        }
        let target = normalize_path(&s.project_path);
        let Some((_, project_id)) = project_by_path.iter().find(|(p, _)| *p == target) else {
            continue;
        };
        out.push((
            (*project_id).to_string(),
            task_from_session(s, project_id, now_ms),
        ));
    }
    out
}

/// 扫 `~/.lingmiao/projects/*/tasks.json` 收集已占用的会话 id。
///
/// **不复用 `storage::load_project_tasks`**：那个函数对解析失败的文件会挪到
/// `tasks.json.corrupt-<ts>`，那是启动路径该做的决定。发现会话是个后台的附带动作，
/// 不该因为某个项目的文件坏了就动用户数据（照 `names.rs::collect_from_disk` 的先例）。
///
/// 解析失败的项目这里贡献不了任何 id——这是安全的方向：缺了已知 id 只会让该项目的
/// 会话**重复导入**，而写盘那侧对同一个文件会严格解析并跳过，所以实际结果是不导入。
fn collect_known_session_ids() -> HashSet<String> {
    let mut out = HashSet::new();
    let Ok(dir) = crate::storage::lingmiao_dir() else {
        return out;
    };
    let Ok(entries) = std::fs::read_dir(dir.join("projects")) else {
        return out;
    };
    for entry in entries.flatten() {
        let Ok(raw) = std::fs::read_to_string(entry.path().join("tasks.json")) else {
            continue;
        };
        let Ok(tasks) = serde_json::from_str::<Vec<Task>>(&raw) else {
            continue;
        };
        for t in tasks {
            out.extend(t.claude_session_id);
            out.extend(t.cloudcli_session_id);
        }
    }
    out
}

/// 把新任务追加到某个项目的 `tasks.json`。
///
/// **解析失败就放弃这个项目，不写盘**：此刻手上只有「新发现的任务」，拿它去覆盖一个
/// 解析不了的文件等于把用户那个项目的全部历史任务换成几条导入记录。读那侧对损坏文件
/// 返回空集合，所以不挡的话正好走到这条最坏路径上。
///
/// 返回实际落盘的任务。失败（含解析失败、写盘失败）返回空——调用方据此不把它们报给
/// 前端，前端 state 与磁盘才不会分叉。
fn append_tasks(project_id: &str, new_tasks: Vec<Task>) -> Vec<Task> {
    // Recheck persisted ownership just before appending. A concurrent link
    // may have invalidated the earlier import plan. Fail closed on read error.
    let Ok(projects) = crate::storage::load_projects() else { return Vec::new(); };
    let Some(project) = projects.iter().find(|p| p.id == project_id) else { return Vec::new(); };
    if projects.iter().any(|p| p.cloudcli_association.is_some()
        && normalize_path(&p.path) == normalize_path(&project.path)) {
        return Vec::new();
    }
    let mut existing = match crate::storage::read_project_tasks_strict(project_id) {
        Ok(tasks) => tasks,
        Err(_) => return Vec::new(),
    };
    // 再查一次去重：`collect_known_session_ids` 对损坏文件返回空，而那种文件此刻
    // 已经解析成功（上面那行），里面的 id 必须算上。
    let mut taken: HashSet<&str> = HashSet::new();
    for t in &existing {
        taken.extend(t.claude_session_id.as_deref());
        taken.extend(t.cloudcli_session_id.as_deref());
    }
    let fresh: Vec<Task> = new_tasks
        .into_iter()
        .filter(|t| {
            !t.claude_session_id
                .as_deref()
                .is_some_and(|id| taken.contains(id))
        })
        .collect();
    if fresh.is_empty() {
        return Vec::new();
    }
    existing.extend(fresh.iter().cloned());
    match crate::storage::save_project_tasks(project_id.to_string(), existing) {
        Ok(()) => fresh,
        Err(_) => Vec::new(),
    }
}

/// 发现并导入的全部编排。抽出来是为了能在隔离的 `HOME` 下跑真写盘的测试——
/// `plan_import` 的单测证明不了 `append_tasks` 的双重去重与损坏文件保护真的生效，
/// 而那两条恰好是会动用户数据的部分。
fn discover_once(db: &Path) -> DiscoverReport {
    let Some(sessions) = read_divergent_sessions(db) else {
        return DiscoverReport {
            unavailable: true,
            ..Default::default()
        };
    };
    {
        let scanned = sessions.len();
        let projects = crate::storage::load_projects().unwrap_or_default();
        let known = collect_known_session_ids();
        let now = chrono::Utc::now().timestamp_millis();
        let planned = plan_import(&sessions, &projects, &known, now);

        // 按项目归组后一次写一个文件：逐条写会让 N 条同项目的会话触发 N 次全量
        // 重写（`save_project_tasks` 写的是整个数组）。
        let mut by_project: Vec<(String, Vec<Task>)> = Vec::new();
        for (project_id, task) in planned {
            match by_project.iter_mut().find(|(p, _)| *p == project_id) {
                Some((_, bucket)) => bucket.push(task),
                None => by_project.push((project_id, vec![task])),
            }
        }
        let mut imported = Vec::new();
        for (project_id, tasks) in by_project {
            imported.extend(append_tasks(&project_id, tasks));
        }
        DiscoverReport {
            imported,
            scanned,
            unavailable: false,
        }
    }
}

/// 发现并导入 CloudCLI 网页新建的会话。
///
/// 读不到库时返回 `unavailable: true` 而不是 `Err`（约束① 的同一条理由：用户可能
/// 根本没装 CloudCLI，而这个命令在启动路径上跑）。
#[tauri::command]
pub async fn cloudcli_discover_sessions() -> Result<DiscoverReport, String> {
    tokio::task::spawn_blocking(|| match default_db_path() {
        Some(db) => discover_once(&db),
        None => DiscoverReport {
            unavailable: true,
            ..Default::default()
        },
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SID: &str = "fb47d0e1-2b58-479c-986a-3e1103815bb9";
    const PID: &str = "29d6f9b5-5a8a-4318-aced-52a21089145e";

    fn session(session_id: &str, provider_session_id: &str, project: &str) -> DivergentSession {
        DivergentSession {
            session_id: session_id.into(),
            provider_session_id: provider_session_id.into(),
            custom_name: Some("改一下按钮颜色".into()),
            project_path: project.into(),
            jsonl_path: Some(format!("/home/u/.claude/projects/x/{provider_session_id}.jsonl")),
            created_at: Some("2026-10-27 06:05:49".into()),
            updated_at: Some("2026-10-27T06:47:31.447Z".into()),
            handed_off_at: None,
        }
    }

    fn project(id: &str, path: &str) -> Project {
        Project {
            id: id.into(),
            name: "p".into(),
            path: path.into(),
            branch: None,
            last_opened_at: 0,
            hidden_from_rail: false,
            avatar: None,
            cloudcli_project_id: None,
            cloudcli_association: None,
        }
    }

    fn no_known() -> HashSet<String> {
        HashSet::new()
    }

    #[test]
    fn linked_projects_and_path_aliases_do_not_import_new_local_tasks() {
        let mut linked = project("p1", "/tmp");
        linked.cloudcli_association = Some(crate::storage::CloudCliProjectAssociation {
            target: "remote".into(), base_url: "https://remote.example".into(),
            account_username: "user".into(), project_id: "remote-project".into(),
        });
        let s = [session(SID, PID, "/tmp")];
        assert!(plan_import(&s, &[linked, project("alias", "/tmp")], &no_known(), 999).is_empty());
    }

    #[test]
    fn imports_a_session_whose_project_is_known() {
        let s = [session(SID, PID, "/tmp")];
        let out = plan_import(&s, &[project("p1", "/tmp")], &no_known(), 999);
        assert_eq!(out.len(), 1);
        let (project_id, task) = &out[0];
        assert_eq!(project_id, "p1");
        assert_eq!(task.project_id, "p1");
        // 两个 id 各归各位：接管端点只认 cloudcli 的，磁盘与 resume 只认 provider 的。
        assert_eq!(task.cloudcli_session_id.as_deref(), Some(SID));
        assert_eq!(task.claude_session_id.as_deref(), Some(PID));
        assert_eq!(task.status, "handed_off");
        assert_eq!(task.agent, "claude");
        // handed_off 状态下这个字段必须有值，否则界面显示 1970。
        assert!(task.handed_off_at.is_some());
    }

    /// 项目不在灵妙里 → 不导入。CloudCLI 索引整机会话，它见过的项目远多于灵妙。
    #[test]
    fn skips_sessions_from_projects_lingmiao_does_not_have() {
        let s = [session(SID, PID, "/tmp/elsewhere")];
        assert!(plan_import(&s, &[project("p1", "/tmp")], &no_known(), 0).is_empty());
    }

    /// 已有任务持有该会话 → 不重复导入。**两种 id 都要查**：只查一种会让同一个
    /// 会话每次启动都多一条任务。
    #[test]
    fn skips_sessions_already_held_by_a_task() {
        let s = [session(SID, PID, "/tmp")];
        let p = [project("p1", "/tmp")];
        for known_id in [SID, PID] {
            let known: HashSet<String> = [known_id.to_string()].into_iter().collect();
            assert!(
                plan_import(&s, &p, &known, 0).is_empty(),
                "按 {known_id} 去重失败"
            );
        }
    }

    /// 同一轮里重复的 provider id 只导一条（fork 过的会话可能共用 transcript）。
    #[test]
    fn deduplicates_within_one_sweep() {
        let s = [
            session(SID, PID, "/tmp"),
            session("other-app-id", PID, "/tmp"),
        ];
        assert_eq!(plan_import(&s, &[project("p1", "/tmp")], &no_known(), 0).len(), 1);
    }

    #[test]
    fn skips_rows_with_a_blank_id() {
        let s = [session("", PID, "/tmp"), session(SID, "  ", "/tmp")];
        assert!(plan_import(&s, &[project("p1", "/tmp")], &no_known(), 0).is_empty());
    }

    /// 空格式按 **UTC** 解析。当成本地时间会让任务在列表里排错 8 小时，而任务列表
    /// 正是按时间戳排序的。两种格式同一行内就混用（实测）。
    #[test]
    fn parses_both_timestamp_shapes_as_utc() {
        // 2026-10-27 06:05:49 UTC。写死而不是现算：按本地时区解析会得到
        // 1793052349000（差 8 小时），而这条测试的全部意义就是钉住这个差。
        assert_eq!(
            parse_db_timestamp("2026-10-27 06:05:49"),
            Some(1_793_081_149_000)
        );
        assert_eq!(
            parse_db_timestamp("2026-10-27T06:47:31.447Z"),
            Some(1_793_083_651_447)
        );
        assert_eq!(parse_db_timestamp("  "), None);
        assert_eq!(parse_db_timestamp("not a date"), None);
    }

    /// 名字缺失时 prompt 不能是空串——任务详情页与会话匹配兜底都读它。
    #[test]
    fn falls_back_when_the_session_has_no_name() {
        let mut s = session(SID, PID, "/tmp");
        s.custom_name = Some("   ".into());
        s.created_at = None;
        s.updated_at = None;
        let out = plan_import(&[s], &[project("p1", "/tmp")], &no_known(), 4242);
        let (_, task) = &out[0];
        assert_eq!(task.name, None);
        assert!(!task.prompt.is_empty());
        // 时间戳全缺时落到 now，而不是 0（列表会把它排到 1970）。
        assert_eq!(task.created_at, 4242);
        assert_eq!(task.updated_at, Some(4242));
    }

    /// 按字符截断，不按字节。中文一字 3 字节，`&s[..500]` 落在 UTF-8 序列中间
    /// 直接 panic——而 CloudCLI 的会话名几乎都是中文首句。
    #[test]
    fn truncates_by_chars_so_chinese_names_do_not_panic() {
        let name = "妙".repeat(MAX_NAME_LEN + 20);
        let cut = truncate_name(&name);
        assert_eq!(cut.chars().count(), MAX_NAME_LEN);
        assert!(cut.len() > MAX_NAME_LEN, "字节数应大于字符数，确认是多字节");
        assert_eq!(truncate_name("短名"), "短名");
    }

    /// 尾斜杠不该让同一个项目算两个。
    #[test]
    fn matches_projects_despite_a_trailing_slash() {
        let s = [session(SID, PID, "/tmp/nope/")];
        let out = plan_import(&s, &[project("p1", "/tmp/nope")], &no_known(), 0);
        assert_eq!(out.len(), 1);
    }

    /// 对真实数据跑完整的 `plan_import`，**不写盘**。
    ///
    /// 验三件只有真实数据能暴露的事：项目路径真的匹配得上、两种时间戳格式都解析出
    /// 合理值、已有任务真的被去重掉。手写夹具对这三件都给不出证据。
    #[test]
    #[ignore = "读用户真实数据，手动联调用"]
    fn live_plan_import_against_real_data() {
        let db = default_db_path().expect("HOME");
        let sessions = read_divergent_sessions(&db).expect("读不出 auth.db");
        let projects = crate::storage::load_projects().expect("读不出 projects.json");
        let known = collect_known_session_ids();
        let now = chrono::Utc::now().timestamp_millis();
        let planned = plan_import(&sessions, &projects, &known, now);
        println!(
            "分叉会话 {} 条，灵妙项目 {} 个，已占用 id {} 个 → 待导入 {} 条",
            sessions.len(),
            projects.len(),
            known.len(),
            planned.len()
        );
        for (pid, t) in &planned {
            println!(
                "  [{pid}] {:?}\n      created={} handedOff={:?}\n      cloudcli={:?} claude={:?}",
                t.name, t.created_at, t.handed_off_at, t.cloudcli_session_id, t.claude_session_id
            );
        }
        for (_, t) in &planned {
            assert!(
                t.created_at > 1_600_000_000_000,
                "时间戳没解析出来: {}",
                t.created_at
            );
            assert_ne!(t.cloudcli_session_id, t.claude_session_id);
            assert_eq!(t.status, "handed_off");
        }
    }

    /// 建一个只含我们关心的列的假 `auth.db`。
    ///
    /// 列集合刻意比真表窄：这样「真表加了一列」不会让测试失败，而「我们 SELECT 的列
    /// 改了名」会立刻失败——后者才是会让功能静默失效的改动。
    fn fake_db(dir: &Path, rows: &[(&str, &str, &str, &str)]) -> PathBuf {
        let path = dir.join("auth.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE sessions (
                 session_id TEXT PRIMARY KEY, provider TEXT, provider_session_id TEXT,
                 custom_name TEXT, project_path TEXT, jsonl_path TEXT,
                 created_at TEXT, updated_at TEXT, handed_off_at TEXT, isArchived BOOLEAN);",
        )
        .unwrap();
        for (sid, pid, name, project) in rows {
            conn.execute(
                "INSERT INTO sessions VALUES (?1,'claude',?2,?3,?4,'/x.jsonl',
                     '2026-10-27 06:05:49','2026-10-27T06:47:31.447Z',NULL,0)",
                rusqlite::params![sid, pid, name, project],
            )
            .unwrap();
        }
        path
    }

    /// `HOME` 是**进程级**状态，而 `cargo test` 默认并行跑同一个进程里的测试。
    /// 两条改 `HOME` 的测试必须互斥，否则其中一条会读到另一条的根目录——实测并行
    /// 模式下 3 次有 2 次失败。
    static HOME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 临时改 `HOME`，**Drop 时一定还原**。
    ///
    /// 不靠测试末尾手动还原：断言失败会 panic，那行就跑不到，于是 `HOME` 泄漏给
    /// 后续所有测试——表现是一堆无关测试跟着红，真因却在另一个文件里。
    struct HomeOverride(Option<std::ffi::OsString>);

    impl HomeOverride {
        fn set(path: &Path) -> Self {
            let saved = std::env::var_os("HOME");
            // SAFETY: 调用方持有 HOME_LOCK，同一时刻只有一个测试在改。
            unsafe { std::env::set_var("HOME", path) };
            Self(saved)
        }
    }

    impl Drop for HomeOverride {
        fn drop(&mut self) {
            // SAFETY: 同上。
            unsafe {
                match self.0.take() {
                    Some(h) => std::env::set_var("HOME", h),
                    None => std::env::remove_var("HOME"),
                }
            }
        }
    }

    /// 在隔离的 `HOME` 下跑完整编排并**真的写盘**。
    ///
    /// `plan_import` 的单测证明不了 `append_tasks` 真的工作——而它是唯一会动用户
    /// `tasks.json` 的部分。
    #[test]
    fn end_to_end_writes_tasks_and_never_duplicates() {
        let _guard = HOME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = std::env::temp_dir().join("lm-discover-e2e");
        let _ = std::fs::remove_dir_all(&tmp);
        let project_dir = tmp.join("work");
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::create_dir_all(tmp.join(".lingmiao")).unwrap();
        let project_path = project_dir.to_string_lossy().to_string();
        std::fs::write(
            tmp.join(".lingmiao").join("projects.json"),
            serde_json::to_string(&vec![project("p1", &project_path)]).unwrap(),
        )
        .unwrap();
        let db = fake_db(&tmp, &[(SID, PID, "改一下按钮颜色", &project_path)]);

        let _home = HomeOverride::set(&tmp);

        let first = discover_once(&db);
        assert!(!first.unavailable);
        assert_eq!(first.scanned, 1);
        assert_eq!(first.imported.len(), 1, "第一轮应导入 1 条");

        // 真的落到磁盘了（不是只在返回值里）。
        let on_disk = crate::storage::load_project_tasks("p1".into()).unwrap();
        assert_eq!(on_disk.len(), 1);
        assert_eq!(on_disk[0].cloudcli_session_id.as_deref(), Some(SID));
        assert_eq!(on_disk[0].claude_session_id.as_deref(), Some(PID));
        assert_eq!(on_disk[0].status, "handed_off");

        // 第二轮不该再导——否则每次启动/切项目都多一条。
        let second = discover_once(&db);
        assert_eq!(second.imported.len(), 0, "第二轮不该重复导入");
        assert_eq!(
            crate::storage::load_project_tasks("p1".into()).unwrap().len(),
            1,
            "磁盘上仍该只有 1 条"
        );
    }

    /// 损坏的 `tasks.json` 必须被完整保留。
    ///
    /// 这是本功能唯一会损坏用户数据的路径：`collect_known_session_ids` 对损坏文件
    /// 返回空集合，于是该会话看起来「没导过」，若写盘那侧不挡，就会拿一条新任务
    /// 覆盖掉用户那个项目的全部历史。
    #[test]
    fn leaves_a_corrupt_tasks_file_untouched() {
        let _guard = HOME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = std::env::temp_dir().join("lm-discover-corrupt");
        let _ = std::fs::remove_dir_all(&tmp);
        let project_dir = tmp.join("work");
        std::fs::create_dir_all(&project_dir).unwrap();
        let p1 = tmp.join(".lingmiao").join("projects").join("p1");
        std::fs::create_dir_all(&p1).unwrap();
        let project_path = project_dir.to_string_lossy().to_string();
        std::fs::write(
            tmp.join(".lingmiao").join("projects.json"),
            serde_json::to_string(&vec![project("p1", &project_path)]).unwrap(),
        )
        .unwrap();
        const CORRUPT: &str = "{ truncated by a power cut";
        std::fs::write(p1.join("tasks.json"), CORRUPT).unwrap();
        let db = fake_db(&tmp, &[(SID, PID, "改一下按钮颜色", &project_path)]);

        let _home = HomeOverride::set(&tmp);

        let report = discover_once(&db);
        assert_eq!(report.imported.len(), 0, "解析不了就不该报告导入成功");
        assert_eq!(
            std::fs::read_to_string(p1.join("tasks.json")).unwrap(),
            CORRUPT,
            "损坏文件必须原样保留，不能被覆盖"
        );
        // 也不该像 load_project_tasks 那样把文件挪走——发现是只读的附带动作。
        let moved: Vec<_> = std::fs::read_dir(&p1)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("corrupt-"))
            .collect();
        assert!(moved.is_empty(), "不该搬走用户文件");
    }

    /// 库不存在 → `unavailable`，不是 `Err`。用户可能根本没装 CloudCLI。
    #[test]
    fn missing_db_degrades_instead_of_failing() {
        let report = discover_once(Path::new("/nonexistent/auth.db"));
        assert!(report.unavailable);
        assert_eq!(report.scanned, 0);
        assert!(report.imported.is_empty());
    }

    /// 对真实的 `~/.cloudcli/auth.db` 跑一遍。
    ///
    /// 上面那些会话是手写的，验的是判定逻辑。这条验**真实 schema 读得出来**——
    /// 列名改一个字，`read_divergent_sessions` 会静默返回 `None`，而界面上的表现
    /// 是「一条都没导入」，与「没有可导入的」无法区分。
    #[test]
    #[ignore = "读用户真实数据，手动联调用"]
    fn live_reads_divergent_sessions_from_the_real_db() {
        let db = default_db_path().expect("HOME");
        let rows = read_divergent_sessions(&db).expect("读不出 auth.db");
        println!("分叉会话 {} 条", rows.len());
        for r in rows.iter().take(5) {
            println!("  {} ← {}  {}", r.session_id, r.provider_session_id, r.project_path);
        }
        assert!(rows.iter().all(|r| r.session_id != r.provider_session_id));
    }
}

