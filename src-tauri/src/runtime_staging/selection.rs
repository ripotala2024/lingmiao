//! Per-channel candidate selection slots. A selection is NOT a running service,
//! installation authorization, schema migration, or production rollback.
use super::*;

const STALE: &str = "runtime.selection.stale";
const BAD: &str = "runtime.selection.invalid";
const NOT_READY: &str = "runtime.selection.notReady";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CandidateRef {
    id: String,
    sha256: String,
    source_commit: String,
    version: String,
    smoke_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    schema_version: u32,
    state: String,
    component: String,
    channel: String,
    operation_id: String,
    action: String,
    current: CandidateRef,
    previous: Option<CandidateRef>,
    selected_at: String,
}

fn uuid_valid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).ok().map(|u| u.to_string()).as_deref() == Some(id)
}

fn version_key(version: &str) -> Option<[u32; 4]> {
    if !valid_version(version) { return None; }
    let mut parts = [0; 4];
    for (index, part) in version.split('.').enumerate() { parts[index] = part.parse().ok()?; }
    Some(parts)
}

fn timestamp_valid(value: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(value).ok()
        .is_some_and(|t| t.with_timezone(&chrono::Utc) <= chrono::Utc::now())
}

fn valid_ref(value: &CandidateRef) -> bool {
    uuid_valid(&value.id) && valid_hex(&value.sha256, 64)
        && valid_revision(&value.source_commit) && valid_version(&value.version)
        && timestamp_valid(&value.smoke_at)
}

fn record_path(root: &Path, channel: &str) -> Result<PathBuf, String> {
    match channel {
        "stable" => Ok(root.join("selection-stable.json")),
        "preview" => Ok(root.join("selection-preview.json")),
        _ => Err(BAD.into()),
    }
}

fn read(root: &Path, channel: &str) -> Result<Option<Selection>, String> {
    let path = record_path(root, channel)?;
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(STORAGE.into()),
        Ok(_) => {
            let record: Selection = read_small_json(&path)?;
            if record.schema_version != 1 || record.state != "selected-only"
                || record.component != "cloudcli-server" || record.channel != channel
                || !uuid_valid(&record.operation_id) || !matches!(record.action.as_str(), "select" | "rollback")
                || !valid_ref(&record.current) || !timestamp_valid(&record.selected_at)
                || record.previous.as_ref().is_some_and(|p| !valid_ref(p) || p.id == record.current.id)
                || (record.action == "rollback" && record.previous.is_none())
            { return Err(BAD.into()); }
            Ok(Some(record))
        }
    }
}

pub(super) fn list(root: &Path) -> Result<Vec<Selection>, String> {
    let mut records = Vec::new();
    for channel in ["stable", "preview"] {
        if let Some(record) = read(root, channel)? { records.push(record); }
    }
    Ok(records)
}

fn check_request(old: Option<&Selection>, channel: &str, id: &str, sha: &str,
    expected_operation_id: Option<&str>, rollback: bool) -> Result<(), String> {
    if !matches!(channel, "stable" | "preview") || !uuid_valid(id) || !valid_hex(sha, 64) {
        return Err(BAD.into());
    }
    if old.map(|r| r.operation_id.as_str()) != expected_operation_id { return Err(STALE.into()); }
    if old.is_some_and(|r| r.channel != channel) { return Err(BAD.into()); }
    if rollback {
        let previous = old.and_then(|r| r.previous.as_ref()).ok_or(NOT_READY)?;
        if previous.id != id || previous.sha256 != sha { return Err(STALE.into()); }
    } else if old.is_some_and(|r| r.current.id == id) {
        return Err(NOT_READY.into());
    }
    Ok(())
}

fn validate_target(old: Option<&Selection>, row: &StagedBundle, channel: &str, rollback: bool) -> Result<(), String> {
    if row.channel != channel || row.prepared.is_none() { return Err(NOT_READY.into()); }
    if let Some(old) = old {
        if rollback {
            let p = old.previous.as_ref().ok_or(NOT_READY)?;
            if p.id != row.id || p.sha256 != row.sha256 || p.source_commit != row.source_commit
                || p.version != row.version { return Err(STALE.into()); }
        } else if version_key(&row.version).ok_or(BAD)? <= version_key(&old.current.version).ok_or(BAD)? {
            // Never silently downgrade or replace a same-version artifact.
            return Err("runtime.selection.versionOrder".into());
        }
    }
    Ok(())
}

fn next_record(old: Option<&Selection>, row: &StagedBundle, channel: &str, rollback: bool, smoke_at: &str) -> Selection {
    Selection {
        schema_version: 1, state: "selected-only".into(), component: "cloudcli-server".into(),
        channel: channel.into(), operation_id: uuid::Uuid::new_v4().to_string(),
        action: if rollback { "rollback".into() } else { "select".into() },
        current: CandidateRef { id: row.id.clone(), sha256: row.sha256.clone(), source_commit: row.source_commit.clone(),
            version: row.version.clone(), smoke_at: smoke_at.into() },
        previous: old.map(|r| r.current.clone()), selected_at: chrono::Utc::now().to_rfc3339(),
    }
}

// The caller holds both APP and filesystem mutation gates. Re-read the record
// immediately before publish as an additional guard against stale UI requests.
fn publish(root: &Path, old: Option<&Selection>, next: &Selection) -> Result<(), String> {
    if read(root, &next.channel)?.as_ref() != old { return Err(STALE.into()); }
    let body = serde_json::to_string_pretty(next).map_err(|_| STORAGE.to_string())?;
    crate::storage::atomic_write(&record_path(root, &next.channel)?, &body).map_err(|_| STORAGE.to_string())
}

pub(super) async fn change(root: PathBuf, channel: String, id: String, expected_sha256: String,
    expected_operation_id: Option<String>, rollback: bool) -> Result<Selection, String> {
    if !smoke::available() { return Err("runtime.selection.disabled".into()); }
    let old = read(&root, &channel)?;
    check_request(old.as_ref(), &channel, &id, &expected_sha256, expected_operation_id.as_deref(), rollback)?;
    let row = read_staged(&root, &id)?;
    if row.sha256 != expected_sha256 { return Err(STALE.into()); }
    validate_target(old.as_ref(), &row, &channel, rollback)?;
    // Always run a fresh smoke from a reverified archive. An old PASS or an
    // imported JSON record is insufficient to select or roll back a slot.
    let receipt = smoke::run(root.clone(), row.clone()).await?;
    let smoke_at = receipt.passed_at(&row).ok_or("runtime.selection.smokeFailed")?;
    let refreshed = read_staged(&root, &id)?;
    if refreshed.sha256 != row.sha256 || refreshed.source_commit != row.source_commit
        || refreshed.version != row.version || refreshed.channel != row.channel
        || refreshed.smoke.as_ref().and_then(|r| r.passed_at(&refreshed)) != Some(smoke_at)
    { return Err(STALE.into()); }
    let next = next_record(old.as_ref(), &row, &channel, rollback, smoke_at);
    publish(&root, old.as_ref(), &next)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(version: &str, channel: &str) -> StagedBundle {
        let id = uuid::Uuid::new_v4().to_string();
        let hash = "a".repeat(64);
        StagedBundle { schema_version:1, id:id.clone(), state:"staged-only".into(), channel:channel.into(),
            version:version.into(), platform:"mac".into(), arch:"arm64".into(),
            node_version:"v22.16.0".into(), node_abi:"127".into(), source_commit:"b".repeat(40),
            sha256:hash.clone(), bytes:1, staged_at:chrono::Utc::now().to_rfc3339(),
            prepared:Some(PreparedBundle { schema_version:1, candidate_id:id, archive_sha256:hash,
                state:"prepared-only".into(), unpacked_bytes:1, entries:1,
                prepared_at:chrono::Utc::now().to_rfc3339(), node:NodeObservation {
                    status:"abi-match".into(), version:Some("v22.16.0".into()), abi:Some("127".into()), executable:None }}),
            smoke:None }
    }
    fn now() -> String { chrono::Utc::now().to_rfc3339() }
    #[test]
    fn channels_are_independent_and_previous_selection_is_retained() {
        let temp = tempfile::tempdir().unwrap();
        let a = row("1.37.8.2", "stable");
        let b = row("1.37.8.10", "stable");
        let preview = row("1.37.9.1", "preview");
        let first = next_record(None, &a, "stable", false, &now());
        publish(temp.path(), None, &first).unwrap();
        let other = next_record(None, &preview, "preview", false, &now());
        publish(temp.path(), None, &other).unwrap();
        assert!(validate_target(Some(&first), &b, "stable", false).is_ok());
        let second = next_record(Some(&first), &b, "stable", false, &now());
        publish(temp.path(), Some(&first), &second).unwrap();
        assert_eq!(second.previous.as_ref().unwrap().id, a.id);
        assert_eq!(read(temp.path(), "preview").unwrap().unwrap(), other);
        assert!(publish(temp.path(), Some(&first), &second).is_err());
        assert_eq!(read(temp.path(), "stable").unwrap().unwrap(), second);
    }
    #[test]
    fn rollback_requires_exact_previous_and_stale_operations_are_rejected() {
        let a = row("1.37.8.2", "stable");
        let b = row("1.37.8.10", "stable");
        let first = next_record(None, &a, "stable", false, &now());
        let second = next_record(Some(&first), &b, "stable", false, &now());
        assert!(check_request(Some(&second), "stable", &a.id, &a.sha256, Some(&first.operation_id), true).is_err());
        assert!(check_request(Some(&second), "stable", &b.id, &b.sha256, Some(&second.operation_id), true).is_err());
        assert!(check_request(Some(&second), "stable", &a.id, &a.sha256, Some(&second.operation_id), true).is_ok());
        assert!(validate_target(Some(&second), &a, "stable", true).is_ok());
        assert!(validate_target(Some(&second), &a, "stable", false).is_err());
        let reverted = next_record(Some(&second), &a, "stable", true, &now());
        assert_eq!(reverted.current.id, a.id);
        assert_eq!(reverted.previous.unwrap().id, b.id);
    }
    #[test]
    fn mutation_lock_excludes_other_writers() {
        let dir = tempfile::tempdir().unwrap();
        let lock = MutationLock::acquire(dir.path()).unwrap();
        assert!(MutationLock::acquire(dir.path()).is_err());
        drop(lock);
        assert!(MutationLock::acquire(dir.path()).is_ok());
    }
}
