//! Local, digest-checked CloudCLI archive staging and isolated preparation.
//! Staging/preparation never execute candidate contents. An explicit opt-in
//! smoke action uses a disposable copy and never activates the service.
mod smoke;
mod selection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};
use tokio::io::AsyncReadExt;

const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 4 * MAX_ARCHIVE;
const MAX_CANDIDATES: usize = 64;
const MAX_MANIFEST: usize = 128 * 1024;
const MAX_LOCKFILE: usize = 16 * 1024 * 1024;
const MAX_UNPACKED: u64 = 3 * MAX_ARCHIVE;
const MAX_PREPARED_TOTAL: u64 = 8 * MAX_ARCHIVE;
const MAX_ENTRIES: usize = 250_000;
const EXTRACT: &str = "runtime.staging.unsafeArchive";
const PREPARE: &str = "runtime.staging.prepareFailed";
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prepared: Option<PreparedBundle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    smoke: Option<smoke::SmokeReceipt>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NodeObservation {
    status: String,
    version: Option<String>,
    abi: Option<String>,
    executable: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedBundle {
    schema_version: u32,
    candidate_id: String,
    archive_sha256: String,
    state: String,
    unpacked_bytes: u64,
    entries: usize,
    prepared_at: String,
    node: NodeObservation,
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

// Cooperating APP processes serialize all staging mutations, not just the
// selection record. No automatic stale-lock breaking: a crash needs inspection.
struct MutationLock(PathBuf);
impl MutationLock {
    fn acquire(root: &Path) -> Result<Self, String> {
        let lock = root.join(".mutation-lock");
        private_dir(&lock).map_err(|_| "runtime.selection.locked".to_string())?;
        Ok(Self(lock))
    }
}
impl Drop for MutationLock {
    fn drop(&mut self) { let _ = fs::remove_dir(&self.0); }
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
        if !ty.is_dir() || ty.is_symlink() || entry.file_name() == ".mutation-lock" { continue; }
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
        bytes, staged_at: chrono::Utc::now().to_rfc3339(), prepared: None, smoke: None,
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
    let root = staging_root()?;
    let _mutation = MutationLock::acquire(&root)?;
    stage_at(root, request).await
}

// Use the same bounded receipt checks for listing and preparation. A local
// receipt is not a signature; the copied archive is rehashed before extraction.
fn read_staged(root: &Path, id: &str) -> Result<StagedBundle, String> {
    if uuid::Uuid::parse_str(id).ok().map(|u| u.to_string()).as_deref() != Some(id) {
        return Err(INVALID.into());
    }
    let dir = root.join(id);
    let dir_meta = fs::symlink_metadata(&dir).map_err(|_| STORAGE.to_string())?;
    if !dir_meta.is_dir() || dir_meta.file_type().is_symlink() { return Err(STORAGE.into()); }
    let path = dir.join("receipt.json");
    let mut row: StagedBundle = read_small_json(&path)?;
    let archive = fs::symlink_metadata(dir.join("bundle.tar.gz")).map_err(|_| STORAGE.to_string())?;
    if row.id != id || row.schema_version != 1 || row.state != "staged-only"
        || !valid_hex(&row.sha256, 64) || !valid_revision(&row.source_commit) || !valid_version(&row.version)
        || !matches!(row.channel.as_str(), "stable" | "preview") || row.bytes == 0 || row.bytes > MAX_ARCHIVE
        || !archive.is_file() || archive.file_type().is_symlink() || archive.len() != row.bytes
    { return Err(STORAGE.into()); }
    row.prepared = None;
    let prepared_dir = dir.join("prepared");
    match fs::symlink_metadata(&prepared_dir) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
            let value: PreparedBundle = read_small_json(&prepared_dir.join("preparation.json"))?;
            if value.schema_version != 1 || value.state != "prepared-only" || value.candidate_id != id
                || value.archive_sha256 != row.sha256 || value.unpacked_bytes > MAX_UNPACKED
                || value.entries > MAX_ENTRIES
            { return Err(STORAGE.into()); }
            row.prepared = Some(value);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err(STORAGE.into()),
    }
    row.smoke = smoke::read_receipt(&dir, &row)?;
    Ok(row)
}

fn read_small_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| STORAGE.to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_MANIFEST as u64 {
        return Err(STORAGE.into());
    }
    let mut bytes = Vec::new();
    File::open(path).map_err(|_| STORAGE.to_string())?.take(MAX_MANIFEST as u64 + 1)
        .read_to_end(&mut bytes).map_err(|_| STORAGE.to_string())?;
    if bytes.len() > MAX_MANIFEST { return Err(STORAGE.into()); }
    serde_json::from_slice(&bytes).map_err(|_| STORAGE.to_string())
}

// Treat both Unix and Windows separators/device names conservatively. No
// absolute paths, alternate data streams, traversal or ambiguous aliases.
fn safe_segment(s: &str) -> bool {
    if s.is_empty() || s == "." || s == ".." || s.ends_with('.') || s.ends_with(' ')
        || s.chars().any(|c| c.is_control() || matches!(c, '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))
    { return false; }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") { return false; }
    if (stem.starts_with("COM") || stem.starts_with("LPT"))
        && matches!(&stem[3..], "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
    { return false; }
    true
}

fn archive_path(value: &[u8]) -> Result<PathBuf, String> {
    let s = std::str::from_utf8(value).map_err(|_| EXTRACT.to_string())?;
    if s.len() > 4096 || s.starts_with('/') { return Err(EXTRACT.into()); }
    let s = s.strip_prefix("./").unwrap_or(s).trim_end_matches('/');
    if s.is_empty() || s == "." { return Ok(PathBuf::new()); }
    let mut path = PathBuf::new();
    for part in s.split('/') {
        if !safe_segment(part) { return Err(EXTRACT.into()); }
        path.push(part);
    }
    Ok(path)
}

fn link_target(path: &Path, value: &[u8]) -> Result<(PathBuf, PathBuf), String> {
    let raw = std::str::from_utf8(value).map_err(|_| EXTRACT.to_string())?;
    if raw.is_empty() || raw.len() > 4096 || raw.starts_with('/') { return Err(EXTRACT.into()); }
    let mut resolved = path.parent().ok_or(EXTRACT)?.to_path_buf();
    let mut relative = PathBuf::new();
    let mut descended = false;
    for part in raw.split('/') {
        match part {
            "." => {},
            ".." => {
                // A component followed by '..' might become a link at publish
                // time. Do not preserve an ambiguous lexical resolution.
                if descended || !resolved.pop() { return Err(EXTRACT.into()); }
                relative.push("..");
            }
            _ if safe_segment(part) => { descended = true; resolved.push(part); relative.push(part); }
            _ => return Err(EXTRACT.into()),
        }
    }
    if resolved.as_os_str().is_empty() || relative.as_os_str().is_empty() { return Err(EXTRACT.into()); }
    Ok((relative, resolved))
}

fn ensure_dirs(root: &Path, path: &Path) -> Result<(), String> {
    let mut current = root.to_path_buf();
    for segment in path.components() {
        if !matches!(segment, std::path::Component::Normal(_)) { return Err(EXTRACT.into()); }
        current.push(segment.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => private_dir(&current)?,
            _ => return Err(EXTRACT.into()),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn write_link(relative: &Path, dest: &Path, _is_dir: bool) -> Result<(), String> {
    std::os::unix::fs::symlink(relative, dest).map_err(|_| EXTRACT.into())
}
#[cfg(windows)]
fn write_link(relative: &Path, dest: &Path, is_dir: bool) -> Result<(), String> {
    let result = if is_dir { std::os::windows::fs::symlink_dir(relative, dest) }
        else { std::os::windows::fs::symlink_file(relative, dest) };
    result.map_err(|_| EXTRACT.into())
}

struct BoundedRead<R> { inner: R, remaining: u64 }
impl<R: Read> Read for BoundedRead<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() { return Ok(0); }
        if self.remaining == 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "archive expansion limit"));
        }
        let max = buf.len().min(self.remaining.min(usize::MAX as u64) as usize);
        let n = self.inner.read(&mut buf[..max])?;
        self.remaining -= n as u64;
        Ok(n)
    }
}

// Never use tar::unpack or entry.unpack. Write only regular files, directories,
// then vetted internal links. No ownership, xattrs, ACLs, setuid or hardlinks.
fn extract_candidate(archive: &Path, root: &Path, budget: u64) -> Result<(u64, usize), String> {
    let input = File::open(archive).map_err(|_| EXTRACT.to_string())?;
    let decoder = flate2::read::GzDecoder::new(input);
    // Bound decompressed headers/PAX/padding as well as regular file bytes.
    let mut tar = tar::Archive::new(BoundedRead { inner: decoder, remaining: budget + 512 * 1024 * 1024 });
    let mut seen = std::collections::HashSet::new();
    let mut links = Vec::new();
    let mut bytes = 0u64;
    let mut count = 0usize;
    for item in tar.entries().map_err(|_| EXTRACT.to_string())? {
        let mut entry = item.map_err(|_| EXTRACT.to_string())?;
        count += 1;
        if count > MAX_ENTRIES { return Err(LIMIT.into()); }
        let path = archive_path(&entry.path_bytes())?;
        let kind = entry.header().entry_type();
        if path.as_os_str().is_empty() {
            if kind.is_dir() { continue; }
            return Err(EXTRACT.into());
        }
        // Reject duplicate entries, including case-insensitive aliases, even
        // on case-sensitive systems so the same candidate is portable.
        let key = path.to_string_lossy().to_lowercase();
        if !seen.insert(key) { return Err(EXTRACT.into()); }
        ensure_dirs(root, path.parent().ok_or(EXTRACT)?)?;
        let dest = root.join(&path);
        if kind.is_dir() {
            ensure_dirs(root, &path)?;
        } else if kind.is_file() {
            let size = entry.size();
            bytes = bytes.checked_add(size).ok_or(LIMIT)?;
            if bytes > budget { return Err(LIMIT.into()); }
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                // Only retain owner execute permission; never archive special bits.
                let exec = entry.header().mode().map_err(|_| EXTRACT.to_string())? & 0o111 != 0;
                opts.mode(if exec { 0o700 } else { 0o600 });
            }
            let mut file = opts.open(&dest).map_err(|_| EXTRACT.to_string())?;
            let n = std::io::copy(&mut entry, &mut file).map_err(|_| EXTRACT.to_string())?;
            if n != size { return Err(EXTRACT.into()); }
        } else if kind.is_symlink() {
            let target = entry.link_name_bytes().ok_or(EXTRACT)?;
            let (relative, resolved) = link_target(&path, &target)?;
            links.push((path, relative, resolved));
        } else {
            return Err(EXTRACT.into());
        }
    }
    // Validate all link targets before creating any link. Target must be a
    // real regular file or directory inside the new tree, not a chain/link.
    let canonical_root = root.canonicalize().map_err(|_| EXTRACT.to_string())?;
    let mut checked = Vec::new();
    for (path, relative, resolved) in links {
        let dest = root.join(path);
        if fs::symlink_metadata(&dest).is_ok() { return Err(EXTRACT.into()); }
        let target = root.join(resolved);
        let meta = fs::symlink_metadata(&target).map_err(|_| EXTRACT.to_string())?;
        let canonical = target.canonicalize().map_err(|_| EXTRACT.to_string())?;
        // npm .bin links to real files are supported. Directory link graphs
        // are not accepted until the real producer proves a need for them.
        if meta.file_type().is_symlink() || !meta.is_file()
            || !canonical.starts_with(&canonical_root) { return Err(EXTRACT.into()); }
        checked.push((relative, dest, meta.is_dir()));
    }
    for (relative, dest, is_dir) in checked { write_link(&relative, &dest, is_dir)?; }
    Ok((bytes, count))
}

fn regular_file(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut current = root.to_path_buf();
    let relative = Path::new(relative);
    for part in relative.parent().ok_or(MANIFEST)?.components() {
        current.push(part.as_os_str());
        let meta = fs::symlink_metadata(&current).map_err(|_| MANIFEST.to_string())?;
        if !meta.is_dir() || meta.file_type().is_symlink() { return Err(MANIFEST.into()); }
    }
    let path = root.join(relative);
    let meta = fs::symlink_metadata(&path).map_err(|_| MANIFEST.to_string())?;
    let canonical = path.canonicalize().map_err(|_| MANIFEST.to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink()
        || !canonical.starts_with(root.canonicalize().map_err(|_| MANIFEST.to_string())?) {
        return Err(MANIFEST.into());
    }
    Ok(path)
}

fn prepare_files(root: &Path, row: &StagedBundle, dest: &Path, budget: u64) -> Result<(u64, usize), String> {
    let original = root.join(&row.id).join("bundle.tar.gz");
    let copy = dest.join("verified.tar.gz");
    copy_verified(&original, &copy, &row.sha256, row.bytes)?;
    let tree = dest.join("server");
    private_dir(&tree)?;
    let stats = extract_candidate(&copy, &tree, budget)?;
    // Revalidate the exact extracted files with the same parser/identity.
    let manifest: BundleManifest = read_small_json(&regular_file(&tree, ".bundle-manifest.json")?)?;
    let marker: InstallMarker = read_small_json(&regular_file(&tree, ".installed.json")?)?;
    let lock = regular_file(&tree, "package-lock.json")?;
    let mut data = Vec::new();
    File::open(lock).map_err(|_| MANIFEST.to_string())?.take(MAX_LOCKFILE as u64 + 1)
        .read_to_end(&mut data).map_err(|_| MANIFEST.to_string())?;
    if data.len() > MAX_LOCKFILE { return Err(MANIFEST.into()); }
    let req = StageRequest { archive_path: String::new(), expected_sha256: row.sha256.clone(),
        expected_version: row.version.clone(), expected_revision: row.source_commit.clone(), channel: row.channel.clone() };
    let lock_digest = format!("{:x}", Sha256::digest(&data));
    validate_manifest(&req, &manifest, &marker, &lock_digest, current_target().ok_or(MANIFEST)?)?;
    if manifest.node_abi.as_deref() != Some(row.node_abi.as_str())
        || manifest.node_version.as_deref() != Some(row.node_version.as_str()) { return Err(MANIFEST.into()); }
    regular_file(&tree, "dist-server/server/index.js")?;
    fs::remove_file(copy).map_err(|_| STORAGE.to_string())?;
    Ok(stats)
}

#[derive(Deserialize)]
struct NodeFacts { version: String, abi: String, platform: String, arch: String }

fn node_status(facts: &NodeFacts, row: &StagedBundle) -> &'static str {
    let platform = match facts.platform.as_str() { "darwin" => "mac", "win32" => "win", "linux" => "linux", _ => "" };
    if platform != row.platform || facts.arch != row.arch || facts.abi != row.node_abi { "mismatch" }
    else if !valid_version(facts.version.strip_prefix('v').unwrap_or(&facts.version)) { "unknown" }
    else { "abi-match" }
}

async fn probe_node(row: &StagedBundle, cwd: &Path) -> NodeObservation {
    let mut observation = NodeObservation { status: "unknown".into(), version: None, abi: None, executable: None };
    let Ok(path) = tokio::task::spawn_blocking(|| crate::platform::detect_path("node")).await else { return observation; };
    if path.is_empty() { observation.status = "missing".into(); return observation; }
    let path = PathBuf::from(path);
    if !path.is_absolute() || !path.is_file() { return observation; }
    observation.executable = Some(path.to_string_lossy().into_owned());
    // Only run a detected local executable with a fixed expression. Never
    // run a binary from the candidate or require its JavaScript/native addons.
    let mut cmd = tokio::process::Command::new(path);
    cmd.arg("-p").arg("JSON.stringify({version:process.version,abi:process.versions.modules,platform:process.platform,arch:process.arch})")
        .env_clear().current_dir(cwd).stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") { cmd.env("SystemRoot", root); }
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    let Ok(mut child) = cmd.spawn() else { return observation; };
    let Some(stdout) = child.stdout.take() else { return observation; };
    let result: Result<Result<NodeFacts, String>, _> = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut bytes = Vec::new();
        stdout.take(4097).read_to_end(&mut bytes).await.map_err(|_| PREPARE.to_string())?;
        if bytes.len() > 4096 || !child.wait().await.map_err(|_| PREPARE.to_string())?.success() {
            return Err(PREPARE.into());
        }
        serde_json::from_slice(&bytes).map_err(|_| PREPARE.to_string())
    }).await;
    match result {
        Ok(Ok(facts)) => {
            observation.status = node_status(&facts, row).into();
            observation.version = Some(facts.version);
            observation.abi = Some(facts.abi);
        }
        _ => { let _ = child.kill().await; }
    }
    observation
}

#[tauri::command]
pub async fn prepare_cloudcli_bundle(id: String, expected_sha256: String) -> Result<PreparedBundle, String> {
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let _mutation = MutationLock::acquire(&root)?;
    let row = read_staged(&root, &id)?;
    if row.sha256 != expected_sha256 || row.prepared.is_some() { return Err(PREPARE.into()); }
    // Receipt budget is advisory until activation. Count all prepared receipts
    // and fail closed on invalid ones; no automatic cleanup of other candidates.
    let mut used = 0u64;
    for entry in fs::read_dir(&root).map_err(|_| STORAGE.to_string())? {
        let entry = entry.map_err(|_| STORAGE.to_string())?;
        let other_id = entry.file_name().to_string_lossy().into_owned();
        if uuid::Uuid::parse_str(&other_id).is_ok() {
            if let Some(prepared) = read_staged(&root, &other_id)?.prepared {
                used = used.checked_add(prepared.unpacked_bytes).ok_or(LIMIT)?;
            }
        }
    }
    let budget = MAX_PREPARED_TOTAL.checked_sub(used).ok_or(LIMIT)?.min(MAX_UNPACKED);
    if budget == 0 { return Err(LIMIT.into()); }
    let parent = root.join(&id);
    let tmp = parent.join(format!(".prepare-{}", uuid::Uuid::new_v4()));
    private_dir(&tmp)?;
    let partial = PartialDir(tmp);
    let stats = {
        let root = root.clone();
        let row = row.clone();
        let tmp = partial.0.clone();
        tokio::task::spawn_blocking(move || prepare_files(&root, &row, &tmp, budget))
            .await.map_err(|_| PREPARE.to_string())??
    };
    let node = probe_node(&row, &partial.0).await;
    let prepared = PreparedBundle { schema_version: 1, candidate_id: id, archive_sha256: row.sha256,
        state: "prepared-only".into(), unpacked_bytes: stats.0, entries: stats.1,
        prepared_at: chrono::Utc::now().to_rfc3339(), node };
    let body = serde_json::to_string_pretty(&prepared).map_err(|_| STORAGE.to_string())?;
    crate::storage::atomic_write(&partial.0.join("preparation.json"), &body).map_err(|_| STORAGE.to_string())?;
    let final_dir = parent.join("prepared");
    if fs::symlink_metadata(&final_dir).is_ok() { return Err(PREPARE.into()); }
    fs::rename(&partial.0, &final_dir).map_err(|_| STORAGE.to_string())?;
    Ok(prepared)
}

#[tauri::command]
pub fn cloudcli_candidate_smoke_available() -> bool { smoke::available() }

#[tauri::command]
pub async fn smoke_cloudcli_bundle(id: String, expected_sha256: String, approved: bool) -> Result<smoke::SmokeReceipt, String> {
    if !approved || !smoke::available() { return Err("runtime.smoke.disabled".into()); }
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let _mutation = MutationLock::acquire(&root)?;
    let row = read_staged(&root, &id)?;
    if row.sha256 != expected_sha256 || row.prepared.is_none() { return Err("runtime.smoke.identity".into()); }
    smoke::run(root, row).await
}

#[tauri::command]
pub async fn cloudcli_candidate_selections() -> Result<Vec<selection::Selection>, String> {
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    selection::list(&root)
}

#[tauri::command]
pub async fn select_cloudcli_candidate(id: String, expected_sha256: String, channel: String,
    expected_operation_id: Option<String>, approved: bool) -> Result<selection::Selection, String> {
    if !approved || !smoke::available() { return Err("runtime.selection.disabled".into()); }
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let _mutation = MutationLock::acquire(&root)?;
    selection::change(root, channel, id, expected_sha256, expected_operation_id, false).await
}

#[tauri::command]
pub async fn rollback_cloudcli_candidate(channel: String, expected_operation_id: String,
    expected_id: String, expected_sha256: String, approved: bool) -> Result<selection::Selection, String> {
    if !approved || !smoke::available() { return Err("runtime.selection.disabled".into()); }
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let _mutation = MutationLock::acquire(&root)?;
    selection::change(root, channel, expected_id, expected_sha256, Some(expected_operation_id), true).await
}

#[tauri::command]
pub async fn list_staged_cloudcli_bundles() -> Result<Vec<StagedBundle>, String> {
    let _guard = STAGE_GATE.lock().await;
    let root = staging_root()?;
    let mut rows = Vec::new();
    for entry in fs::read_dir(&root).map_err(|_| STORAGE.to_string())? {
        let entry = entry.map_err(|_| STORAGE.to_string())?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if uuid::Uuid::parse_str(&id).is_err() { continue; }
        if !entry.file_type().map_err(|_| STORAGE.to_string())?.is_dir() { continue; }
        rows.push(read_staged(&root, &id)?);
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
    fn rejects_archive_traversal_and_ambiguous_windows_paths() {
        for path in ["../escape", "/etc/passwd", "C:/file", "./x/../y", "x\\y", "x/CON.txt", "x/file:stream", "x/abc."] {
            assert!(archive_path(path.as_bytes()).is_err(), "{path}");
        }
        assert_eq!(archive_path(b"./node_modules/.bin/cli").unwrap(), PathBuf::from("node_modules/.bin/cli"));
        assert!(link_target(Path::new("node_modules/.bin/cli"), b"../../../outside").is_err());
        assert!(link_target(Path::new("node_modules/.bin/cli"), b"../pkg/../other").is_err());
        assert_eq!(link_target(Path::new("node_modules/.bin/cli"), b"../pkg/cli.js").unwrap().1,
            PathBuf::from("node_modules/pkg/cli.js"));
    }

    #[cfg(unix)]
    #[test]
    fn extracts_internal_file_link_only_after_regular_file_and_rejects_link_escape() {
        fn write_archive(path: &Path, target: &str) {
            let file = File::create(path).unwrap();
            let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut builder = tar::Builder::new(encoder);
            let mut link = tar::Header::new_gnu();
            link.set_entry_type(tar::EntryType::Symlink);
            link.set_size(0);
            link.set_mode(0o777);
            builder.append_link(&mut link, "node_modules/.bin/cli", target).unwrap();
            let data = b"candidate";
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder.append_data(&mut header, "node_modules/pkg/cli.js", &data[..]).unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }
        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("a.tar.gz");
        write_archive(&archive, "../pkg/cli.js");
        let good = temp.path().join("good");
        private_dir(&good).unwrap();
        assert!(extract_candidate(&archive, &good, 1024).is_ok());
        assert_eq!(fs::read(good.join("node_modules/.bin/cli")).unwrap(), b"candidate");
        write_archive(&archive, "../../../outside");
        let bad = temp.path().join("bad");
        private_dir(&bad).unwrap();
        assert!(extract_candidate(&archive, &bad, 1024).is_err());
        assert!(!temp.path().join("outside").exists());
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
        // Reuse producer-shaped staged archive; preparation never executes JS.
        let row = read_staged(&root, staged.file_name().unwrap().to_str().unwrap()).unwrap();
        let target = staged.join(".test-prepare");
        private_dir(&target).unwrap();
        let (bytes, entries) = prepare_files(&root, &row, &target, MAX_UNPACKED).unwrap();
        assert!(bytes > 0 && entries > 0);
        assert!(target.join("server/dist-server/server/index.js").is_file());
        assert!(!target.join("verified.tar.gz").exists());
        assert!(!staged.join("prepared").exists());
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
