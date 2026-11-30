//! Experimental local smoke test for a manually trusted archive.
//! HOME/data/process environment isolation is not an OS security sandbox.
use super::*;
use std::time::Duration;

const DISABLED: &str = "runtime.smoke.disabled";
const CLEANUP: &str = "runtime.smoke.cleanupFailed";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmokeReceipt {
    schema_version: u32,
    candidate_id: String,
    archive_sha256: String,
    source_commit: String,
    observed_at: String,
    result: String,
    node: NodeObservation,
    native_modules: String,
    health: String,
    protected_api: String,
    cleanup: String,
    reason: Option<String>,
}

impl SmokeReceipt {
    // read_receipt validates every individual gate. Use the same rule for
    // a freshly returned result, and bind the evidence to this archive.
    pub(super) fn passed_at(&self, row: &StagedBundle) -> Option<&str> {
        if self.candidate_id == row.id && self.archive_sha256 == row.sha256
            && self.source_commit == row.source_commit && self.result == "PASS"
            && self.node.status == "abi-match" && self.reason.is_none()
            && [&self.native_modules, &self.health, &self.protected_api, &self.cleanup]
                .iter().all(|s| s.as_str() == "PASS")
        { Some(&self.observed_at) } else { None }
    }
}

pub(super) fn available() -> bool {
    cfg!(target_os = "macos") && std::env::var("LINGMIAO_EXPERIMENTAL_SMOKE").as_deref() == Ok("1")
}

fn has_leftover(dir: &Path) -> Result<bool, String> {
    for entry in fs::read_dir(dir).map_err(|_| STORAGE.to_string())? {
        if entry.map_err(|_| STORAGE.to_string())?.file_name().to_string_lossy().starts_with(".smoke-") {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn read_receipt(dir: &Path, row: &StagedBundle) -> Result<Option<SmokeReceipt>, String> {
    // An interrupted execution or an incomplete cleanup invalidates any
    // previously recorded pass, even if writing the new receipt failed.
    if has_leftover(dir)? {
        let mut blocked = receipt(row);
        blocked.cleanup = "FAIL".into();
        blocked.reason = Some(CLEANUP.into());
        return Ok(Some(blocked));
    }
    let path = dir.join("smoke.json");
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(STORAGE.into()),
        Ok(_) => {
            let receipt: SmokeReceipt = read_small_json(&path)?;
            if receipt.schema_version != 1 || receipt.candidate_id != row.id
                || receipt.archive_sha256 != row.sha256 || receipt.source_commit != row.source_commit
                || !["PASS", "FAIL", "BLOCKED"].contains(&receipt.result.as_str())
                || [&receipt.native_modules, &receipt.health, &receipt.protected_api, &receipt.cleanup]
                    .iter().any(|s| !["PASS", "FAIL", "NOT_RUN"].contains(&s.as_str()))
                || (receipt.result == "PASS" && (receipt.node.status != "abi-match" ||
                    [&receipt.native_modules, &receipt.health, &receipt.protected_api, &receipt.cleanup]
                        .iter().any(|s| s.as_str() != "PASS")))
            { return Err(STORAGE.into()); }
            Ok(Some(receipt))
        }
    }
}

#[derive(Deserialize)]
struct Health {
    status: String,
    version: String,
    runtime: String,
    #[serde(rename = "nodeAbi")]
    node_abi: String,
    platform: String,
    arch: String,
    #[serde(rename = "bundleSchema")]
    bundle_schema: u32,
}

fn health_matches(health: &Health, row: &StagedBundle) -> bool {
    health.status == "ok" && health.version == row.version && health.runtime == "node"
        && health.node_abi == row.node_abi && health.platform == row.platform
        && health.arch == row.arch && health.bundle_schema == 1
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Marker { pid: u32, host: String, port: u16, app_root: String }

fn marker_matches(marker: &Marker, pid: u32, port: u16, tree: &Path) -> bool {
    marker.pid == pid && marker.host == "127.0.0.1" && marker.port == port
        && Path::new(&marker.app_root).canonicalize().ok().zip(tree.canonicalize().ok())
            .is_some_and(|(a,b)| a == b)
}

fn receipt(row: &StagedBundle) -> SmokeReceipt {
    SmokeReceipt {
        schema_version: 1, candidate_id: row.id.clone(), archive_sha256: row.sha256.clone(),
        source_commit: row.source_commit.clone(), observed_at: chrono::Utc::now().to_rfc3339(),
        result: "BLOCKED".into(), node: NodeObservation { status: "unknown".into(), version: None, abi: None, executable: None },
        native_modules: "NOT_RUN".into(), health: "NOT_RUN".into(), protected_api: "NOT_RUN".into(),
        cleanup: "NOT_RUN".into(), reason: None,
    }
}

// Allocate two distinct currently-free loopback ports. A port reservation
// necessarily closes before the server binds; the fresh marker and child
// identity prevent another listener from being accepted as the candidate.
#[cfg(target_os = "macos")]
fn free_ports() -> Result<(u16,u16), String> {
    let a = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "runtime.smoke.port")?;
    let b = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "runtime.smoke.port")?;
    Ok((a.local_addr().map_err(|_| "runtime.smoke.port")?.port(),
        b.local_addr().map_err(|_| "runtime.smoke.port")?.port()))
}

#[cfg(target_os = "macos")]
fn command(node: &Path, tree: &Path, home: &Path, port: u16, vite: u16) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(node);
    cmd.env_clear().current_dir(tree)
        .env("HOME", home).env("USERPROFILE", home)
        .env("TMPDIR", home.join("tmp"))
        .env("XDG_CONFIG_HOME", home.join("config"))
        .env("XDG_DATA_HOME", home.join("data"))
        .env("XDG_CACHE_HOME", home.join("cache"))
        .env("XDG_STATE_HOME", home.join("state"))
        .env("DATABASE_PATH", home.join("auth.db"))
        .env("SERVER_PORT", port.to_string()).env("VITE_PORT", vite.to_string())
        .env("HOST", "127.0.0.1")
        .env("PATH", "/usr/bin:/bin")
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null()).kill_on_drop(true);
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    cmd
}

#[cfg(target_os = "macos")]
async fn stop_child(child: &mut tokio::process::Child) -> Result<(), String> {
    if child.try_wait().map_err(|_| CLEANUP)?.is_some() { return Ok(()); }
    let pid = child.id().ok_or(CLEANUP)?;
    // Signal only the owned direct child while its handle is live.
    let pid = i32::try_from(pid).map_err(|_| CLEANUP)?;
    if pid <= 0 { return Err(CLEANUP.into()); }
    unsafe { libc::kill(pid, libc::SIGTERM); }
    if let Ok(Ok(_)) = tokio::time::timeout(Duration::from_secs(5), child.wait()).await { return Ok(()); }
    child.start_kill().map_err(|_| CLEANUP)?;
    tokio::time::timeout(Duration::from_secs(5), child.wait()).await
        .map_err(|_| CLEANUP.to_string())?.map_err(|_| CLEANUP.to_string())?;
    Ok(())
}

#[cfg(target_os = "macos")]
async fn bounded_health(client: &reqwest::Client, base: &str) -> Result<Health, String> {
    let mut response = client.get(format!("{base}/health")).send().await.map_err(|_| "runtime.smoke.health")?;
    if !response.status().is_success() { return Err("runtime.smoke.health".into()); }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "runtime.smoke.health")? {
        if body.len().saturating_add(chunk.len()) > 16 * 1024 { return Err("runtime.smoke.health".into()); }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "runtime.smoke.health".into())
}

#[cfg(target_os = "macos")]
async fn observe_server(child: &mut tokio::process::Child, row: &StagedBundle, tree: &Path,
    home: &Path, port: u16, out: &mut SmokeReceipt) -> Result<(), String> {
    let pid = child.id().ok_or("runtime.smoke.health")?;
    let marker_path = home.join(".cloudcli/local-server.json");
    let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).no_proxy()
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "runtime.smoke.health")?;
    let base = format!("http://127.0.0.1:{port}");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        if child.try_wait().map_err(|_| "runtime.smoke.health")?.is_some() {
            return Err("runtime.smoke.health".into());
        }
        if let Ok(marker) = read_small_json::<Marker>(&marker_path) {
            if !marker_matches(&marker, pid, port, tree) { return Err("runtime.smoke.marker".into()); }
            if let Ok(health) = bounded_health(&client, &base).await {
                if !health_matches(&health, row) { return Err("runtime.smoke.health".into()); }
                // Recheck marker and process after observing health.
                let marker: Marker = read_small_json(&marker_path).map_err(|_| "runtime.smoke.marker")?;
                if !marker_matches(&marker, pid, port, tree) ||
                    child.try_wait().map_err(|_| "runtime.smoke.health")?.is_some() {
                    return Err("runtime.smoke.marker".into());
                }
                out.health = "PASS".into();
                let guarded = client.get(format!("{base}/api/providers/sessions/running")).send().await
                    .map_err(|_| "runtime.smoke.protected")?;
                if guarded.status() != reqwest::StatusCode::UNAUTHORIZED { return Err("runtime.smoke.protected".into()); }
                out.protected_api = "PASS".into();
                return Ok(());
            }
        }
        if tokio::time::Instant::now() >= deadline { return Err("runtime.smoke.health".into()); }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(target_os = "macos")]
async fn perform(root: &Path, row: &StagedBundle, scratch: &Path, out: &mut SmokeReceipt) -> Result<(), String> {
    // Never execute a previously extracted (and potentially modified) tree.
    let (root_copy, row_copy, scratch_copy) = (root.to_owned(), row.clone(), scratch.to_owned());
    tokio::task::spawn_blocking(move || prepare_files(&root_copy, &row_copy, &scratch_copy, MAX_UNPACKED))
        .await.map_err(|_| PREPARE.to_string())??;
    let tree = scratch.join("server");
    // Upstream load-env reads a bundle-root .env. Producer does not include it.
    if fs::symlink_metadata(tree.join(".env")).is_ok() || fs::symlink_metadata(tree.join(".git")).is_ok() {
        return Err("runtime.smoke.unsafeConfig".into());
    }
    let home = scratch.join("home");
    private_dir(&home)?;
    for name in ["tmp", "config", "data", "cache", "state"] { private_dir(&home.join(name))?; }
    out.node = probe_node(row, &home).await;
    if out.node.status != "abi-match" { return Err("runtime.smoke.nodeMismatch".into()); }
    let node = PathBuf::from(out.node.executable.as_deref().ok_or("runtime.smoke.nodeMismatch")?);
    let (port, vite) = free_ports()?;
    out.result = "FAIL".into();
    out.native_modules = "FAIL".into();
    let mut native = command(&node, &tree, &home, port, vite);
    native.arg("-e").arg("for (const name of ['better-sqlite3','node-pty','bcrypt']) require(name);");
    let mut child = native.spawn().map_err(|_| "runtime.smoke.native")?;
    match tokio::time::timeout(Duration::from_secs(20), child.wait()).await {
        Ok(Ok(status)) if status.success() => {},
        _ => { stop_child(&mut child).await?; return Err("runtime.smoke.native".into()); }
    }
    out.native_modules = "PASS".into();
    out.health = "FAIL".into();
    let entry = regular_file(&tree, "dist-server/server/index.js")?;
    let mut service = command(&node, &tree, &home, port, vite);
    service.arg(entry);
    let mut child = service.spawn().map_err(|_| "runtime.smoke.health")?;
    let result = observe_server(&mut child, row, &tree, &home, port, out).await;
    if result.is_err() && out.health == "PASS" { out.protected_api = "FAIL".into(); }
    stop_child(&mut child).await?;
    // The upstream startup may launch helper processes. A successful direct
    // child exit and released loopback port are not OS-level sandbox proof.
    if std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
        return Err(CLEANUP.into());
    }
    result
}

#[cfg(target_os = "macos")]
pub(super) async fn run(root: PathBuf, row: StagedBundle) -> Result<SmokeReceipt, String> {
    if !available() { return Err(DISABLED.into()); }
    let dir = root.join(&row.id);
    // Block retries after an interrupted cleanup until the user has inspected
    // and removed the leftover scratch directory while APP is closed.
    if has_leftover(&dir)? { return Err(CLEANUP.into()); }
    let scratch = dir.join(format!(".smoke-{}", uuid::Uuid::new_v4()));
    let mut out = receipt(&row);
    // Invalidate previous evidence before executing a new attempt.
    let running = serde_json::to_string_pretty(&out).map_err(|_| STORAGE.to_string())?;
    crate::storage::atomic_write(&dir.join("smoke.json"), &running).map_err(|_| STORAGE.to_string())?;
    private_dir(&scratch)?;
    let result = perform(&root, &row, &scratch, &mut out).await;
    if result.as_ref().err().is_some_and(|e| e == CLEANUP) {
        out.cleanup = "FAIL".into();
    } else {
        out.cleanup = if fs::remove_dir_all(&scratch).is_ok() { "PASS".into() } else { "FAIL".into() };
    }
    if let Err(error) = result { out.reason = Some(error); }
    if out.cleanup == "FAIL" { out.reason = Some(CLEANUP.into()); out.result = "BLOCKED".into(); }
    else if out.native_modules == "PASS" && out.health == "PASS" && out.protected_api == "PASS" && out.reason.is_none() {
        out.result = "PASS".into();
    }
    out.observed_at = chrono::Utc::now().to_rfc3339();
    let json = serde_json::to_string_pretty(&out).map_err(|_| STORAGE.to_string())?;
    crate::storage::atomic_write(&dir.join("smoke.json"), &json).map_err(|_| STORAGE.to_string())?;
    Ok(out)
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn run(_root: PathBuf, _row: StagedBundle) -> Result<SmokeReceipt, String> {
    Err(DISABLED.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row() -> StagedBundle {
        StagedBundle { schema_version: 1, id: uuid::Uuid::new_v4().to_string(), state: "staged-only".into(),
            channel: "preview".into(), version: "1.37.8.10".into(), platform: "mac".into(), arch: "arm64".into(),
            node_version: "v22.16.0".into(), node_abi: "127".into(), source_commit: "a".repeat(40),
            sha256: "b".repeat(64), bytes: 1, staged_at: chrono::Utc::now().to_rfc3339(), prepared: None, smoke: None }
    }
    #[test]
    fn health_requires_exact_version_platform_and_abi() {
        let row = row();
        let mut h = Health { status: "ok".into(), version: row.version.clone(), runtime: "node".into(),
            node_abi: row.node_abi.clone(), platform: "mac".into(), arch: "arm64".into(), bundle_schema: 1 };
        assert!(health_matches(&h, &row));
        h.version = "1.37.8.2".into();
        assert!(!health_matches(&h, &row));
        h.version = row.version.clone(); h.node_abi = "115".into();
        assert!(!health_matches(&h, &row));
    }
    #[test]
    fn marker_must_match_owned_child_and_fresh_application_root() {
        let tree = tempfile::tempdir().unwrap();
        let mut marker = Marker { pid: 42, host: "127.0.0.1".into(), port: 30001, app_root: tree.path().to_string_lossy().into_owned() };
        assert!(marker_matches(&marker, 42, 30001, tree.path()));
        assert!(!marker_matches(&marker, 43, 30001, tree.path()));
        marker.host = "0.0.0.0".into();
        assert!(!marker_matches(&marker, 42, 30001, tree.path()));
    }
    #[test]
    fn leftover_scratch_invalidates_previous_receipt() {
        let row = row();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(".smoke-leftover")).unwrap();
        let r = read_receipt(dir.path(), &row).unwrap().unwrap();
        assert_eq!(r.result, "BLOCKED");
        assert_eq!(r.cleanup, "FAIL");
    }
    #[test]
    fn imported_receipt_cannot_claim_pass_without_all_checks() {
        let row = row();
        let dir = tempfile::tempdir().unwrap();
        let mut r = receipt(&row);
        r.result = "PASS".into();
        fs::write(dir.path().join("smoke.json"), serde_json::to_string(&r).unwrap()).unwrap();
        assert!(read_receipt(dir.path(), &row).is_err());
    }
}
