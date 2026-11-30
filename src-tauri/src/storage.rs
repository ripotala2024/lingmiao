use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

// ── Data types (mirror TypeScript interfaces) ────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub branch: Option<String>,
    #[serde(rename = "lastOpenedAt")]
    pub last_opened_at: i64,
    // 缺省=常驻；旧数据无此字段时默认 false，序列化时省略 false 以保持文件简洁。
    #[serde(
        rename = "hiddenFromRail",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub hidden_from_rail: bool,
    // 用户自定义头像外观；与前端 types.ts 的 ProjectAvatarStyle 同步。
    // 缺省 None，序列化时省略，旧数据无需迁移。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<ProjectAvatar>,
    /// Legacy unscoped reference, retained for old project records and rollback.
    #[serde(rename = "cloudCliProjectId", default, skip_serializing_if = "Option::is_none")]
    pub cloudcli_project_id: Option<String>,
    /// Non-secret association; never persist session data or authentication tokens here.
    #[serde(rename = "cloudCliAssociation", default, skip_serializing_if = "Option::is_none")]
    pub cloudcli_association: Option<CloudCliProjectAssociation>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CloudCliProjectAssociation {
    pub target: String,
    pub base_url: String,
    pub account_username: String,
    pub project_id: String,
}

/// 项目头像自定义项（颜色 key / emoji / 缩写），三项全部可选。
/// color 存色板 key（如 "red"）而非 hex，具体颜色值由前端主题决定。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProjectAvatar {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Task {
    pub id: String,
    #[serde(rename = "projectId")]
    pub project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub prompt: String,
    pub agent: String,
    #[serde(rename = "permissionMode")]
    pub permission_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(
        rename = "reasoningEffort",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub reasoning_effort: Option<String>,
    pub status: String,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    #[serde(rename = "updatedAt", default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    #[serde(rename = "attentionRequestedAt", skip_serializing_if = "Option::is_none")]
    pub attention_requested_at: Option<i64>,
    /// 驱动权转交给 CloudCLI 的时间戳（epoch ms）。仅 status == "handed_off" 时有意义。
    #[serde(rename = "handedOffAt", default, skip_serializing_if = "Option::is_none")]
    pub handed_off_at: Option<i64>,
    /// CloudCLI 侧那条 `sessions` 行的 `session_id`。**与 `claude_session_id` 不是同一个
    /// 值**：CloudCLI 网页新建的会话里 `session_id ≠ provider_session_id`，前者是它
    /// 自己的 app 级 id、接管三端点只认它（实测拿 provider id 去问
    /// `handoff-eligibility` 返回 `SESSION_NOT_FOUND`），后者才是磁盘 jsonl 的文件名、
    /// 本地 resume 只认它。
    ///
    /// 灵妙自己起的任务不填这个字段——那种会话两列同值，`claude_session_id` 一个就够。
    #[serde(
        rename = "cloudcliSessionId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub cloudcli_session_id: Option<String>,
    #[serde(rename = "claudeSessionId", skip_serializing_if = "Option::is_none")]
    pub claude_session_id: Option<String>,
    #[serde(rename = "claudeSessionPath", skip_serializing_if = "Option::is_none")]
    pub claude_session_path: Option<String>,
    #[serde(rename = "codexSessionId", skip_serializing_if = "Option::is_none")]
    pub codex_session_id: Option<String>,
    #[serde(rename = "codexSessionPath", skip_serializing_if = "Option::is_none")]
    pub codex_session_path: Option<String>,
    #[serde(rename = "happySessionId", skip_serializing_if = "Option::is_none")]
    pub happy_session_id: Option<String>,
    #[serde(rename = "happyStartingMode", skip_serializing_if = "Option::is_none")]
    pub happy_starting_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starred: Option<bool>,
    #[serde(rename = "failureReason", skip_serializing_if = "Option::is_none")]
    pub failure_reason: Option<String>,
    #[serde(rename = "worktreePath", skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(rename = "worktreeBranch", skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    #[serde(rename = "worktreeRepo", skip_serializing_if = "Option::is_none")]
    pub worktree_repo: Option<String>,
    #[serde(rename = "baseBranch", skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(rename = "worktreeDiscarded", skip_serializing_if = "Option::is_none")]
    pub worktree_discarded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additions: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deletions: Option<i32>,
}

// ── Path helpers ─────────────────────────────────────────────────────────────

pub(crate) fn lingmiao_dir() -> Result<PathBuf, String> {
    let home = crate::platform::home_dir().ok_or_else(|| "Cannot find home directory".to_string())?;
    Ok(home.join(".lingmiao"))
}

fn projects_path() -> Result<PathBuf, String> {
    Ok(lingmiao_dir()?.join("projects.json"))
}

fn tasks_path(project_id: &str) -> Result<PathBuf, String> {
    Ok(project_dir(project_id)?.join("tasks.json"))
}

fn project_dir(project_id: &str) -> Result<PathBuf, String> {
    Ok(lingmiao_dir()?.join("projects").join(project_id))
}

pub(crate) fn ensure_lingmiao_dirs() -> Result<(), String> {
    fs::create_dir_all(lingmiao_dir()?).map_err(|e| e.to_string())
}

/// 启动时一次性把 `~/.nezha` 迁移到 `~/.lingmiao`（单向、幂等、原子）。
/// 用真实 home 调用；测试走 `migrate_legacy_global_dir_at`。
pub(crate) fn migrate_legacy_global_dir() -> Result<(), String> {
    let home = crate::platform::home_dir().ok_or_else(|| "Cannot find home directory".to_string())?;
    migrate_legacy_global_dir_at(&home)
}

fn migrate_legacy_global_dir_at(home: &Path) -> Result<(), String> {
    let new_dir = home.join(".lingmiao");
    let legacy = home.join(".nezha");
    if !legacy.exists() {
        return Ok(()); // 全新用户，或已迁移完毕
    }
    if !new_dir.exists() {
        // 目标不存在：整体 rename（最快路径），跨盘失败降级复制并保留源
        return match fs::rename(&legacy, &new_dir) {
            Ok(()) => Ok(()),
            Err(rename_err) => {
                copy_dir_recursive(&legacy, &new_dir)
                    .map_err(|e| format!("迁移 .nezha 失败（rename: {rename_err}; copy: {e}）"))?;
                eprintln!("[migrate] rename 失败已降级为复制，保留旧目录 {legacy:?}");
                Ok(())
            }
        };
    }
    // 目标已存在（如插件预创建的 ~/.lingmiao）：逐条合并，目标已有的保留不覆盖，
    // 缺失的（projects.json 等老数据）从 legacy 补入，否则老用户升级后项目永远为空。
    merge_dir_into(&legacy, &new_dir)
        .map_err(|e| format!("合并 .nezha → .lingmiao 失败: {e}"))?;
    // 合并后 legacy 中未冲突的条目已移走；尝试删除已空的旧目录（非空则保留供人工核对）。
    let _ = fs::remove_dir(&legacy);
    Ok(())
}

/// 把 `src` 合并进 `dst`：`dst` 已有的同名条目保留不覆盖，`dst` 缺失的从 `src` 移入；
/// 目录冲突则递归合并。同盘走 rename，跨盘降级复制。文件冲突保留 `dst`。
pub(crate) fn merge_dir_into(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if to.exists() {
            // 目标已有同名：仅当两侧都是目录时递归合并，否则保留 dst（不覆盖用户数据）
            if entry.file_type()?.is_dir() && to.is_dir() {
                merge_dir_into(&from, &to)?;
            }
        } else if fs::rename(&from, &to).is_err() {
            // 跨盘 rename 失败：降级复制
            if entry.file_type()?.is_dir() {
                copy_dir_recursive(&from, &to)?;
            } else {
                fs::copy(&from, &to)?;
            }
        }
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

fn ensure_project_dir(project_id: &str) -> Result<(), String> {
    fs::create_dir_all(project_dir(project_id)?).map_err(|e| e.to_string())
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn load_projects() -> Result<Vec<Project>, String> {
    let path = projects_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_projects(projects: Vec<Project>) -> Result<(), String> {
    ensure_lingmiao_dirs()?;
    let raw = serde_json::to_string_pretty(&projects).map_err(|e| e.to_string())?;
    atomic_write(&projects_path()?, &raw)
}

#[tauri::command]
pub fn load_project_tasks(project_id: String) -> Result<Vec<Task>, String> {
    let path = tasks_path(&project_id)?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|parse_err| {
        // 系统崩溃(掉电/蓝屏)可能留下空或截断的 tasks.json。把损坏文件挪走
        // 保留人工恢复现场,下次启动即回到正常空列表,不会永久卡死在解析报错上。
        let secs = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let backup = path.with_file_name(format!("tasks.json.corrupt-{secs}"));
        match fs::rename(&path, &backup) {
            Ok(()) => format!(
                "tasks.json is corrupted ({parse_err}); moved to {} for manual recovery",
                backup.display()
            ),
            Err(mv_err) => {
                format!("tasks.json is corrupted ({parse_err}); failed to move it aside: {mv_err}")
            }
        }
    })
}

/// 读一个项目的任务，**解析失败就报错、不动文件**。
///
/// 与 `load_project_tasks` 的区别只有一条：那个会把损坏文件挪成
/// `tasks.json.corrupt-<ts>`，因为它跑在启动路径上、要让用户回到一个可用的空列表。
/// 后台的附带动作（如 `cloudcli::discover` 的导入）需要的是相反的保证：解析不了就
/// 完全不碰那个项目——它手上只有几条新任务，拿去覆盖等于把用户的历史任务换掉。
pub(crate) fn read_project_tasks_strict(project_id: &str) -> Result<Vec<Task>, String> {
    let path = tasks_path(project_id)?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_project_tasks(project_id: String, tasks: Vec<Task>) -> Result<(), String> {
    ensure_project_dir(&project_id)?;
    // 空列表也照常写 "[]",不删文件:删除路径曾放大过崩溃后的数据丢失
    // (加载失败 → 前端空 state → 空列表保存把磁盘上仅存的原始文件删掉)。
    let raw = serde_json::to_string_pretty(&tasks).map_err(|e| e.to_string())?;
    atomic_write(&tasks_path(&project_id)?, &raw)
}

// ── Atomic write (write to tmp then rename) ───────────────────────────────────

/// 原子写入：先写入唯一临时文件，fsync 落盘后再 rename 到目标路径。
/// 临时文件名包含 pid + 纳秒时间戳，避免并发写入时临时文件相互覆盖。
///
/// rename 只保证元数据原子性,不保证数据先于 rename 落盘——NTFS/APFS 都只
/// journal 元数据,掉电/系统崩溃时会留下 0 字节或截断的目标文件(Windows 用户
/// 实际踩过:突然重启后 tasks.json 清空)。rename 前必须 sync_all
/// (Windows=FlushFileBuffers,macOS=F_FULLFSYNC)强制数据先持久化。
pub fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    let uid = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{file_name}.{uid}.tmp"));
    let write_and_sync = || -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()
    };
    if let Err(e) = write_and_sync() {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod migration_tests {
    use super::*;
    use std::fs;

    fn unique_tmp(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("lingmiao_mig_{}_{}", tag, std::process::id()))
    }

    #[test]
    fn migrates_when_only_legacy_exists() {
        let home = unique_tmp("legacy_only");
        let _ = fs::remove_dir_all(&home);
        let legacy = home.join(".nezha");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("projects.json"), b"[]").unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(!legacy.exists(), "legacy dir should be gone after rename");
        let new = home.join(".lingmiao");
        assert!(new.join("projects.json").exists(), "content must survive");
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn merges_into_existing_without_overwriting() {
        // 目标已存在（如插件预创建）：缺失的老数据补入，已有的保留不覆盖
        let home = unique_tmp("merge");
        let _ = fs::remove_dir_all(&home);
        let legacy = home.join(".nezha");
        let new = home.join(".lingmiao");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&new).unwrap();
        // legacy 独有：老项目数据，应被补入
        fs::write(legacy.join("projects.json"), b"[{\"id\":\"p1\"}]").unwrap();
        // 两侧同名文件：dst 应保留自己的版本
        fs::write(legacy.join("settings.json"), b"OLD").unwrap();
        fs::write(new.join("settings.json"), b"NEW").unwrap();
        // dst 独有：插件数据，应保留
        fs::create_dir_all(new.join("bin")).unwrap();
        fs::write(new.join("bin").join("tool"), b"x").unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        // 老数据补入
        assert_eq!(fs::read(new.join("projects.json")).unwrap(), b"[{\"id\":\"p1\"}]");
        // 冲突文件保留 dst
        assert_eq!(fs::read(new.join("settings.json")).unwrap(), b"NEW");
        // 插件数据保留
        assert!(new.join("bin").join("tool").exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn merges_nested_dirs_recursively() {
        let home = unique_tmp("merge_nested");
        let _ = fs::remove_dir_all(&home);
        let legacy = home.join(".nezha");
        let new = home.join(".lingmiao");
        // 两侧都有 projects/ 目录，各含不同项目，应合并
        fs::create_dir_all(legacy.join("projects").join("a")).unwrap();
        fs::write(legacy.join("projects").join("a").join("tasks.json"), b"A").unwrap();
        fs::create_dir_all(new.join("projects").join("b")).unwrap();
        fs::write(new.join("projects").join("b").join("tasks.json"), b"B").unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(new.join("projects").join("a").join("tasks.json").exists());
        assert!(new.join("projects").join("b").join("tasks.json").exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn noop_when_neither_exists() {
        let home = unique_tmp("neither");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(&home).unwrap();

        migrate_legacy_global_dir_at(&home).unwrap();

        assert!(!home.join(".lingmiao").exists());
        assert!(!home.join(".nezha").exists());
        fs::remove_dir_all(&home).ok();
    }

    // `~/.lingmiao/` 是用户数据。新增 handedOffAt 字段后，没有该字段的存量任务
    // 必须照常读写——漏了 `default` 会让整个 tasks.json 反序列化失败，
    // 表现是「打开项目后任务列表空了」，而不是某个字段缺失。
    #[test]
    fn reads_legacy_task_without_handed_off_at() {
        let legacy = r#"{
            "id": "t1", "projectId": "p1", "prompt": "hi", "agent": "claude",
            "permissionMode": "ask", "status": "done", "createdAt": 1700000000000
        }"#;
        let task: Task = serde_json::from_str(legacy).expect("存量任务必须能反序列化");
        assert_eq!(task.handed_off_at, None);

        // 回写时不得凭空长出 handedOffAt:null——会污染用户数据文件。
        let round = serde_json::to_string(&task).expect("序列化");
        assert!(
            !round.contains("handedOffAt"),
            "缺省的 handedOffAt 不应被写回磁盘，got {round}"
        );
    }

    #[test]
    fn round_trips_handed_off_task() {
        let task: Task = serde_json::from_str(
            r#"{
            "id": "t2", "projectId": "p1", "prompt": "hi", "agent": "claude",
            "permissionMode": "ask", "status": "handed_off", "createdAt": 1,
            "handedOffAt": 1792900000000
        }"#,
        )
        .expect("反序列化");
        assert_eq!(task.status, "handed_off");
        assert_eq!(task.handed_off_at, Some(1792900000000));
        assert!(serde_json::to_string(&task)
            .expect("序列化")
            .contains("\"handedOffAt\":1792900000000"));
    }
}
