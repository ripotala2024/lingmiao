//! Local, digest-checked CloudCLI archive staging. Never extracts an archive
//! to disk, executes its contents, modifies an active generation or starts a service.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};
use tokio::io::AsyncReadExt;

const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 4 * MAX_ARCHIVE;
const MAX_CANDIDATES: usize = 64;
const MAX_MANIFEST: usize = 128 * 1024;
const MAX_LOCKFILE: usize = 16 * 1024 * 1024;
const INVALID: &str = "runtime.staging.invalid";
const INVALID_ARCHIVE: &str = "runtime.staging.invalidArchive";
const MANIFEST: &str = "runtime.staging.invalidManifest";
const STORAGE: &str = "runtime.staging.storageFailed";
const CHECKSUM: &str = "runtime.staging.checksumMismatch";
const LIMIT: &str = "runtime.staging.limit";
const INSPECT: &str = "runtime.staging.inspectFailed";

static STAGE_GATE: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageRequest {
    archive_path: String,
    expected_sha256: String,
    expected_version: String,
    expected_revision: String,
    channel: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BundleManifest {
    schema_version: u32,
    kind: String,
    runtime: String,
    version: String,
    platform: String,
    arch: String,
    node_version: Option<String>,
    node_abi: Option<String>,
    source_commit: Option<String>,
    lockfile_sha256: String,
    native_modules: Vec<String>,
    entrypoint: String,
    health_path: String,
    artifact_format: String,
    built_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallMarker {
    version: String,
    runtime: String,
    platform: String,
    arch: String,
    built_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedBundle {
    schema_version: u32,
    id: String,
    state: String,
    channel: String,
    version: String,
    platform: String,
    arch: String,
    node_version: String,
    node_abi: String,
    source_commit: String,
    sha256: String,
    bytes: u64,
    staged_at: String,
}

fn valid_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit()) && s.bytes().any(|b| b != b'0')
}

fn valid_revision(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && valid_hex(s, s.len())
        && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_version(s: &str) -> bool {
    let parts: Vec<_> = s.split('.').collect();
    matches!(parts.len(), 3 | 4) && parts.iter().all(|p| !p.is_empty()
        && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u32>().is_ok())
}

fn valid_request(req: &StageRequest) -> bool {
    valid_hex(&req.expected_sha256, 64) && valid_revision(&req.expected_revision)
        && valid_version(&req.expected_version) && matches!(req.channel.as_str(), "stable" | "preview")
}

fn current_target() -> Option<(&'static str, &'static str)> {
    let platform = match std::env::consts::OS { "macos" => "mac", "windows" => "win", "linux" => "linux", _ => return None };
    let arch = match std::env::consts::ARCH { "aarch64" => "arm64", "x86_64" => "x64", _ => return None };
    Some((platform, arch))
}

fn private_dir(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| STORAGE.to_string())
}

fn staging_root() -> Result<PathBuf, String> {
    crate::storage::ensure_lingmiao_dirs().map_err(|_| STORAGE.to_string())?;
    let root = crate::storage::lingmiao_dir()?.join("runtime-staging");
    if !root.exists() {
        // A different APP process may create it first. Never accept a link.
        let _ = private_dir(&root);
    }
    let meta = fs::symlink_metadata(&root).map_err(|_| STORAGE.to_string())?;
    if !meta.is_dir() || meta.file_type().is_symlink() { return Err(STORAGE.into()); }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).map_err(|_| STORAGE.to_string())?;
    }
    root.canonicalize().map_err(|_| STORAGE.to_string())
}

// Own only a freshly created directory; never clean an existing generation.
struct PartialDir(PathBuf);
impl Drop for PartialDir {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

fn stage_budget(root: &Path, incoming: u64) -> Result<(), String> {
    let mut bytes = 0u64;
    let mut count = 0usize;
    for entry in fs::read_dir(root).map_err(|_| STORAGE.to_string())? {
        let entry = entry.map_err(|_| STORAGE.to_string())?;
        let ty = entry.file_type().map_err(|_| STORAGE.to_string())?;
        if !ty.is_dir() || ty.is_symlink() { continue; }
        count += 1;
        if let Ok(meta) = fs::symlink_metadata(entry.path().join("bundle.tar.gz")) {
            if meta.is_file() && !meta.file_type().is_symlink() {
                bytes = bytes.checked_add(meta.len()).ok_or(LIMIT)?;
            }
        }
    }
    if count >= MAX_CANDIDATES || bytes.checked_add(incoming).ok_or(LIMIT)? > MAX_TOTAL {
        return Err(LIMIT.into());
    }
    Ok(())
}

fn copy_verified(source: &Path, dest: &Path, expected: &str, max_bytes: u64) -> Result<u64, String> {
    let meta = fs::symlink_metadata(source).map_err(|_| INVALID_ARCHIVE.to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() == 0 || meta.len() > max_bytes {
        return Err(INVALID_ARCHIVE.into());
    }
    let mut input = File::open(source).map_err(|_| INVALID_ARCHIVE.to_string())?;
    if !input.metadata().map_err(|_| INVALID_ARCHIVE.to_string())?.is_file() { return Err(INVALID_ARCHIVE.into()); }
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut output = opts.open(dest).map_err(|_| STORAGE.to_string())?;
    let mut hash = Sha256::new();
    let mut total = 0u64;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = input.read(&mut buf).map_err(|_| INVALID_ARCHIVE.to_string())?;
        if n == 0 { break; }
        total = total.checked_add(n as u64).ok_or(INVALID_ARCHIVE)?;
        if total > max_bytes || total > meta.len() { return Err(INVALID_ARCHIVE.into()); }
        hash.update(&buf[..n]);
        output.write_all(&buf[..n]).map_err(|_| STORAGE.to_string())?;
    }
    if total != meta.len() || format!("{:x}", hash.finalize()) != expected.to_ascii_lowercase() {
        return Err(CHECKSUM.into());
    }
    output.sync_all().map_err(|_| STORAGE.to_string())?;
    Ok(total)
}

fn system_tar() -> Option<PathBuf> {
    #[cfg(windows)]
    let candidates = [PathBuf::from(std::env::var_os("SystemRoot")?).join("System32").join("tar.exe")];
    #[cfg(not(windows))]
    let candidates = [PathBuf::from("/usr/bin/tar"), PathBuf::from("/bin/tar")];
    candidates.into_iter().find(|p| p.is_file())
}

// Producer uses tar -czf archive -C stage . . Read only specific, fixed members
// to stdout after verifying the copied compressed bytes. Never call tar -xf.
async fn archive_member(archive: &Path, member: &'static str, limit: usize) -> Result<Vec<u8>, String> {
    let tar = system_tar().ok_or("runtime.staging.tarUnavailable")?;
    let mut cmd = tokio::process::Command::new(tar);
    cmd.arg("-xOf").arg(archive).arg(member)
        .env_remove("TAR_OPTIONS").env_remove("GZIP").env_remove("BZIP2")
        .env_remove("XZ_OPT").env_remove("RSH")
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null()).kill_on_drop(true);
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    let mut child = cmd.spawn().map_err(|_| INSPECT.to_string())?;
    let stdout = child.stdout.take().ok_or(INSPECT)?;
    let result: Result<Result<Vec<u8>, String>, _> = tokio::time::timeout(std::time::Duration::from_secs(90), async {
        let mut bytes = Vec::new();
        stdout.take(limit as u64 + 1).read_to_end(&mut bytes).await.map_err(|_| INSPECT.to_string())?;
        if bytes.is_empty() || bytes.len() > limit { return Err(INSPECT.into()); }
        let status = child.wait().await.map_err(|_| INSPECT.to_string())?;
        if !status.success() { return Err(INSPECT.into()); }
        Ok(bytes)
    }).await;
    match result {
        Ok(Ok(bytes)) => Ok(bytes),
        _ => { let _ = child.kill().await; Err(INSPECT.into()) }
    }
}

fn validate_manifest(req: &StageRequest, manifest: &BundleManifest, marker: &InstallMarker, lock_digest: &str, target: (&str, &str)) -> Result<(), String> {
    if manifest.platform != target.0 || manifest.arch != target.1 {
        return Err("runtime.staging.platformMismatch".into());
    }
    if manifest.schema_version != 1 || manifest.kind != "cloudcli-server" || manifest.runtime != "node"
        || manifest.version != req.expected_version || manifest.source_commit.as_deref() != Some(req.expected_revision.as_str())
        || manifest.artifact_format != "tar.gz" || manifest.entrypoint != "dist-server/server/index.js"
        || manifest.health_path != "/health" || !valid_hex(&manifest.lockfile_sha256, 64)
        || !manifest.lockfile_sha256.eq_ignore_ascii_case(lock_digest)
        || !manifest.node_version.as_deref().is_some_and(|v| valid_version(v.strip_prefix('v').unwrap_or(v)))
        || !manifest.node_abi.as_deref().is_some_and(|abi| !abi.is_empty() && abi.len() <= 8 && abi.bytes().all(|b| b.is_ascii_digit()))
        || !["better-sqlite3", "node-pty", "bcrypt"].iter().all(|name| manifest.native_modules.iter().any(|m| m.as_str() == *name))
        || chrono::DateTime::parse_from_rfc3339(&manifest.built_at).is_err()
        || marker.version != manifest.version || marker.runtime != manifest.runtime
        || marker.platform != manifest.platform || marker.arch != manifest.arch || marker.built_at != manifest.built_at
    { return Err(MANIFEST.into()); }
    Ok(())
}

async fn stage_at(root: PathBuf, req: StageRequest) -> Result<StagedBundle, String> {
    if !valid_request(&req) { return Err(INVALID.into()); }
    let source = PathBuf::from(&req.archive_path);
    let meta = fs::symlink_metadata(&source).map_err(|_| INVALID_ARCHIVE.to_string())?;
    if !source.is_absolute() || !meta.is_file() || meta.file_type().is_symlink() || meta.len() == 0 || meta.len() > MAX_ARCHIVE {
        return Err(INVALID_ARCHIVE.into());
    }
    stage_budget(&root, meta.len())?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = root.join(format!(".partial-{id}"));
    private_dir(&path)?;
    let partial = PartialDir(path);
    let archive = partial.0.join("bundle.tar.gz");
    let bytes = {
        let source = source.clone();
        let archive = archive.clone();
        let expected = req.expected_sha256.clone();
        let max = meta.len();
        // Await the blocking copy before removing its directory.
        tokio::task::spawn_blocking(move || copy_verified(&source, &archive, &expected, max))
            .await.map_err(|_| STORAGE.to_string())??
    };
    // Reject a non-gzip archive even if someone labeled it tar.gz.
    let mut magic = [0u8; 2];
    File::open(&archive).and_then(|mut file| file.read_exact(&mut magic))
        .map_err(|_| INVALID_ARCHIVE.to_string())?;
    if magic != [0x1f, 0x8b] { return Err(INVALID_ARCHIVE.into()); }
    let manifest_bytes = archive_member(&archive, "./.bundle-manifest.json", MAX_MANIFEST).await?;
    let manifest: BundleManifest = serde_json::from_slice(&manifest_bytes).map_err(|_| MANIFEST.to_string())?;
    let marker_bytes = archive_member(&archive, "./.installed.json", MAX_MANIFEST).await?;
    let marker: InstallMarker = serde_json::from_slice(&marker_bytes).map_err(|_| MANIFEST.to_string())?;
    let lock_bytes = archive_member(&archive, "./package-lock.json", MAX_LOCKFILE).await?;
    let lock_digest = format!("{:x}", Sha256::digest(&lock_bytes));
    validate_manifest(&req, &manifest, &marker, &lock_digest, current_target().ok_or("runtime.staging.platformMismatch")?)?;
    // A manifest declaration is not proof that the actual fixed entrypoint exists.
    // Read it only to stdout, bounded; do not interpret/execute it.
    archive_member(&archive, "./dist-server/server/index.js", MAX_LOCKFILE).await?;
    let receipt = StagedBundle {
        schema_version: 1, id: id.clone(), state: "staged-only".into(), channel: req.channel,
        version: manifest.version, platform: manifest.platform, arch: manifest.arch,
        node_version: manifest.node_version.ok_or(MANIFEST)?, node_abi: manifest.node_abi.ok_or(MANIFEST)?,
        source_commit: req.expected_revision, sha256: req.expected_sha256.to_ascii_lowercase(),
        bytes, staged_at: chrono::Utc::now().to_rfc3339(),
    };
    let body = serde_json::to_string_pretty(&receipt).map_err(|_| STORAGE.to_string())?;
    crate::storage::atomic_write(&partial.0.join("receipt.json"), &body).map_err(|_| STORAGE.to_string())?;
    let final_dir = root.join(&id);
    if final_dir.exists() { return Err(STORAGE.into()); }
    fs::rename(&partial.0, final_dir).map_err(|_| STORAGE.to_string())?;
    Ok(receipt)
}

#[tauri::command]
pub async fn stage_cloudcli_bundle(request: StageRequest) -> Result<StagedBundle, String> {
    let _guard = STAGE_GATE.lock().await;
    stage_at(staging_root()?, request).await
}

#[tauri::command]
pub async fn list_staged_cloudcli_bundles() -> Result<Vec<StagedBundle>, String> {
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let mut rows = Vec::new();
    for entry in fs::read_dir(root).map_err(|_| STORAGE.to_string())? {
        let entry = entry.map_err(|_| STORAGE.to_string())?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if uuid::Uuid::parse_str(&id).is_err() { continue; }
        if !entry.file_type().map_err(|_| STORAGE.to_string())?.is_dir() { continue; }
        let path = entry.path().join("receipt.json");
        let meta = fs::symlink_metadata(&path).map_err(|_| STORAGE.to_string())?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_MANIFEST as u64 {
            return Err(STORAGE.into());
        }
        let row: StagedBundle = serde_json::from_slice(&fs::read(path).map_err(|_| STORAGE.to_string())?)
            .map_err(|_| STORAGE.to_string())?;
        let archive = fs::symlink_metadata(entry.path().join("bundle.tar.gz")).map_err(|_| STORAGE.to_string())?;
        if row.id != id || row.schema_version != 1 || row.state != "staged-only"
            || !valid_hex(&row.sha256, 64) || !valid_revision(&row.source_commit) || !valid_version(&row.version)
            || !matches!(row.channel.as_str(), "stable" | "preview") || row.bytes == 0 || row.bytes > MAX_ARCHIVE
            || !archive.is_file() || archive.file_type().is_symlink() || archive.len() != row.bytes
        { return Err(STORAGE.into()); }
        rows.push(row);
        if rows.len() > MAX_CANDIDATES { return Err(LIMIT.into()); }
    }
    rows.sort_by(|a, b| b.staged_at.cmp(&a.staged_at));
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> StageRequest {
        StageRequest { archive_path: "/unused".into(), expected_sha256: "a".repeat(64),
            expected_version: "1.37.8.10".into(), expected_revision: "b".repeat(40), channel: "preview".into() }
    }
    #[test]
    fn rejects_invalid_expected_identity() {
        let mut req = request();
        assert!(valid_request(&req));
        req.expected_revision = "main".into();
        assert!(!valid_request(&req));
    }
    #[test]
    fn copy_checks_exact_bytes_and_rejects_mismatch() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("source");
        fs::write(&src, b"candidate").unwrap();
        let expected = format!("{:x}", Sha256::digest(b"candidate"));
        assert_eq!(copy_verified(&src, &temp.path().join("verified"), &expected, 1024).unwrap(), 9);
        assert_eq!(copy_verified(&src, &temp.path().join("wrong"), &"a".repeat(64), 1024).unwrap_err(), CHECKSUM);
        assert_eq!(copy_verified(&src, &temp.path().join("large"), &expected, 3).unwrap_err(), INVALID_ARCHIVE);
    }
    #[test]
    fn verifies_actual_manifest_identity_and_marker() {
        let req = request();
        let mut manifest = BundleManifest {
            schema_version: 1, kind: "cloudcli-server".into(), runtime: "node".into(),
            version: req.expected_version.clone(), platform: "mac".into(), arch: "arm64".into(),
            node_version: Some("v22.16.0".into()), node_abi: Some("127".into()),
            source_commit: Some(req.expected_revision.clone()), lockfile_sha256: "c".repeat(64),
            native_modules: vec!["better-sqlite3".into(), "node-pty".into(), "bcrypt".into()],
            entrypoint: "dist-server/server/index.js".into(), health_path: "/health".into(),
            artifact_format: "tar.gz".into(), built_at: "2026-11-27T00:00:00Z".into(),
        };
        let marker = InstallMarker { version: manifest.version.clone(), runtime: "node".into(),
            platform: "mac".into(), arch: "arm64".into(), built_at: manifest.built_at.clone() };
        assert!(validate_manifest(&req, &manifest, &marker, &"c".repeat(64), ("mac", "arm64")).is_ok());
        assert!(validate_manifest(&req, &manifest, &marker, &"c".repeat(64), ("win", "x64")).is_err());
        assert!(validate_manifest(&req, &manifest, &marker, &"d".repeat(64), ("mac", "arm64")).is_err());
        manifest.source_commit = None;
        assert!(validate_manifest(&req, &manifest, &marker, &"c".repeat(64), ("mac", "arm64")).is_err());
    }
    #[tokio::test]
    async fn producer_shaped_archive_stages_only_archive_and_receipt() {
        let tar = system_tar().expect("system tar is required for this integration test");
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let root = temp.path().join("staging");
        fs::create_dir_all(source.join("dist-server/server")).unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(source.join("dist-server/server/index.js"), b"// Never execute this fixture").unwrap();
        let lock = b"{}";
        fs::write(source.join("package-lock.json"), lock).unwrap();
        let lock_sha = format!("{:x}", Sha256::digest(lock));
        let mut req = request();
        let (platform, arch) = current_target().unwrap();
        let built_at = "2026-11-27T00:00:00Z";
        let manifest = serde_json::json!({
            "schemaVersion":1, "kind":"cloudcli-server", "runtime":"node",
            "version":req.expected_version, "platform":platform, "arch":arch,
            "nodeVersion":"v22.16.0", "nodeAbi":"127", "sourceCommit":req.expected_revision,
            "lockfileSha256":lock_sha, "nativeModules":["better-sqlite3","node-pty","bcrypt"],
            "entrypoint":"dist-server/server/index.js", "healthPath":"/health",
            "artifactFormat":"tar.gz", "builtAt":built_at
        });
        let marker = serde_json::json!({
            "version":req.expected_version, "runtime":"node", "platform":platform, "arch":arch, "builtAt":built_at
        });
        fs::write(source.join(".bundle-manifest.json"), manifest.to_string()).unwrap();
        fs::write(source.join(".installed.json"), marker.to_string()).unwrap();
        let archive = temp.path().join("candidate.tar.gz");
        let status = std::process::Command::new(tar).arg("-czf").arg(&archive)
            .arg("-C").arg(&source).arg(".").status().unwrap();
        assert!(status.success());
        req.archive_path = archive.to_string_lossy().into_owned();
        req.expected_sha256 = format!("{:x}", Sha256::digest(fs::read(&archive).unwrap()));
        let receipt = stage_at(root.clone(), req).await.unwrap();
        let staged = root.join(receipt.id);
        assert_eq!(receipt.state, "staged-only");
        assert_eq!(fs::read_dir(&staged).unwrap().count(), 2);
        assert!(staged.join("bundle.tar.gz").is_file());
        assert!(staged.join("receipt.json").is_file());
        assert!(!staged.join("dist-server").exists());
    }

    #[tokio::test]
    async fn invalid_archive_does_not_publish_candidate() {
        let root = tempfile::tempdir().unwrap();
        let src = root.path().join("input.tar.gz");
        fs::write(&src, b"not an archive").unwrap();
        let mut req = request();
        req.archive_path = src.to_string_lossy().into_owned();
        assert!(stage_at(root.path().to_owned(), req).await.is_err());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}
