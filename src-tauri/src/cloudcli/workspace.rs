//! Read-only CloudCLI workspace adapter used by the desktop workbench.
//!
//! The APP keeps its project rail and desktop preferences, while CloudCLI remains
//! authoritative for real projects and sessions. This adapter uses the
//! authenticated CloudCLI API, never its database or a local agent process.

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};

use super::{load_config_raw, local_credentials_present, resolve_base_url, validate_session_id, CloudCliConfig, REQUEST_TIMEOUT};
use crate::storage::CloudCliProjectAssociation;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSession {
    pub id: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub last_activity: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub message_count: Option<u64>,
    #[serde(default)]
    pub handed_off_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProject {
    pub project_id: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub full_path: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub sessions: Vec<WorkspaceSession>,
    #[serde(default)]
    pub session_meta: Option<serde_json::Value>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub target: String,
    pub base_url: String,
    pub account_username: String,
    pub projects: Vec<WorkspaceProject>,
    pub matched_project_id: Option<String>,
    pub fetched_at: String,
    pub embedded_available: bool,
    pub embedded_layout_available: bool,
}

// Resolve credentials from saved configuration, never a frontend-supplied URL.
fn config_for_target(mut cfg: CloudCliConfig, target: &str) -> Result<CloudCliConfig, String> {
    if target == "local" {
        if !local_credentials_present(&cfg) {
            return Err("cloudcli.credentials.missing".into());
        }
        cfg.base_url = resolve_base_url(Some(&cfg)).trim_end_matches('/').to_string();
        return Ok(cfg);
    }
    let mut matches = cfg.remotes.iter().filter(|remote| remote.id == target);
    let remote = matches.next().ok_or_else(|| "cloudcli.remote.notFound".to_string())?;
    if matches.next().is_some() || target.is_empty() || remote.base_url.trim().is_empty()
        || remote.username.is_empty() || remote.password.is_empty()
    {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    Ok(CloudCliConfig {
        base_url: remote.base_url.trim_end_matches('/').to_string(),
        username: remote.username.clone(),
        password: remote.password.clone(),
        remotes: Vec::new(),
    })
}

fn target_config(target: &str) -> Result<CloudCliConfig, String> {
    let cfg = load_config_raw().ok_or_else(|| "cloudcli.credentials.missing".to_string())?;
    config_for_target(cfg, target)
}

fn same_credentials(a: &CloudCliConfig, b: &CloudCliConfig) -> bool {
    a.base_url == b.base_url && a.local_username() == b.local_username()
        && a.local_password() == b.local_password()
}

fn require_current(target: &str, config: &CloudCliConfig) -> Result<(), String> {
    let current = target_config(target).map_err(|_| "cloudcli.workspace.reassociationRequired".to_string())?;
    if !same_credentials(&current, config) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    Ok(())
}

fn normalize_path(value: &str) -> String {
    value.trim().trim_end_matches(|character| character == '/' || character == '\\').to_string()
}

fn project_matches_path(project: &WorkspaceProject, requested_path: &str) -> bool {
    let requested = normalize_path(requested_path);
    if requested.is_empty() {
        return false;
    }

    [project.path.as_deref(), Some(project.full_path.as_str())]
        .into_iter()
        .flatten()
        .map(normalize_path)
        .any(|candidate| !candidate.is_empty() && candidate == requested)
}

fn unique_path_match(projects: &[WorkspaceProject], requested_path: &str) -> Option<String> {
    let mut matches = projects.iter().filter(|project| project_matches_path(project, requested_path));
    let first = matches.next()?;
    if matches.next().is_some() || first.project_id.is_empty() {
        return None;
    }
    Some(first.project_id.clone())
}

fn allows_local_path_match(base_url: &str) -> bool {
    reqwest::Url::parse(base_url).ok().is_some_and(|url| {
        // url::Url::host_str() returns "::1" for a bracketed IPv6 host.
        matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
    })
}

async fn read_projects(
    client: &Client,
    base_url: &str,
    token: &str,
) -> Result<Vec<WorkspaceProject>, String> {
    read_projects_mode(client, base_url, token, false).await
}

async fn read_projects_mode(client: &Client, base_url: &str, token: &str, synchronize: bool)
    -> Result<Vec<WorkspaceProject>, String> {
    let url = format!("{}/api/projects?skipSynchronization={}&sessionsLimit=20",
        base_url.trim_end_matches('/'), if synchronize { "0" } else { "1" });
    let response = client
        .get(url)
        .bearer_auth(token)
        .timeout(if synchronize { std::time::Duration::from_secs(120) } else { REQUEST_TIMEOUT })
        .send()
        .await
        .map_err(|error| if synchronize && error.is_timeout() {
            "cloudcli.startup.scanTimeout".to_string()
        } else { "cloudcli.workspace.unreachable".to_string() })?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("cloudcli.workspace.unauthorized".to_string());
    }
    if !response.status().is_success() {
        return Err("cloudcli.workspace.failed".to_string());
    }

    response
        .json::<Vec<WorkspaceProject>>()
        .await
        .map_err(|_| "cloudcli.workspace.invalidResponse".to_string())
}

/// Advertised presentation contract, not an authentication grant. Older servers
/// and unreachable health endpoints are treated as compatibility mode.
pub(super) async fn embedded_layout_available(client: &Client, base: &str) -> bool {
    let Ok(mut url) = validated_base_url(base) else { return false; };
    let Ok(mut path) = url.path_segments_mut() else { return false; };
    path.pop_if_empty().push("health");
    drop(path);
    let Ok(response) = client.get(url).timeout(std::time::Duration::from_secs(2)).send().await else { return false; };
    if !response.status().is_success() { return false; }
    let Ok(body) = response.json::<serde_json::Value>().await else { return false; };
    body.get("workspaceEmbed").and_then(|v| v.as_u64()) == Some(1)
}

/// Return the CloudCLI project/session snapshot for the current APP workspace.
///
/// The optional path is used only for local association. The complete project
/// list is still returned when no exact association exists.
#[tauri::command]
pub async fn cloudcli_workspace_snapshot(
    project_path: Option<String>,
    target: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    let target = target.unwrap_or_else(|| "local".into());
    let config = target_config(&target)?;
    let base_url = config.base_url.clone();
    session_url(&base_url, "probe", true, false)?;
    let client = Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let account_username = config.local_username().to_string();
    let token = super::fetch_token_uncached(&client, &config).await?;
    let projects = read_projects(&client, &base_url, &token).await?;
    let embedded_available = super::embedded::available();
    let embedded_layout_available = embedded_available && embedded_layout_available(&client, &base_url).await;
    require_current(&target, &config)?;
    let matched_project_id = if target == "local" && allows_local_path_match(&base_url) {
        project_path.as_deref().and_then(|path| unique_path_match(&projects, path))
    } else {
        None
    };

    Ok(WorkspaceSnapshot {
        embedded_available,
        embedded_layout_available,
        target,
        base_url,
        account_username,
        projects,
        matched_project_id,
        fetched_at: Utc::now().to_rfc3339(),
    })
}

/// Startup discovery uses the authoritative server synchronizer. The additional
/// maps contain only verified existing local directories, never remote paths.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupDiscovery {
    #[serde(flatten)]
    snapshot: WorkspaceSnapshot,
    canonical_project_paths: std::collections::BTreeMap<String, String>,
    discovered_paths: std::collections::BTreeMap<String, String>,
}

fn existing_directory(path: &str) -> Option<String> {
    let path = std::path::Path::new(path);
    if !path.is_absolute() { return None; }
    let real = std::fs::canonicalize(path).ok()?;
    if real.parent().is_none() || !real.is_dir() { return None; }
    real.to_str().map(str::to_owned)
}

fn verified_project_directory(project: &WorkspaceProject) -> Option<String> {
    let paths = [project.path.as_deref(), Some(project.full_path.as_str())]
        .into_iter().flatten().filter(|p| !p.trim().is_empty()).collect::<Vec<_>>();
    let first = existing_directory(paths.first()?)?;
    if paths.iter().all(|p| existing_directory(p).as_deref() == Some(first.as_str())) { Some(first) }
    else { None }
}

#[tauri::command]
pub async fn cloudcli_startup_scan(synchronize: bool) -> Result<StartupDiscovery, String> {
    super::service::require_native_home()?;
    let target = "local";
    let config = target_config(target)?;
    let base_url = config.base_url.clone();
    session_url(&base_url, "probe", true, false)?;
    if !allows_local_path_match(&base_url) { return Err("cloudcli.startup.localAddressRequired".into()); }
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let token = super::fetch_token_uncached(&client, &config).await?;
    let projects = read_projects_mode(&client, &base_url, &token, synchronize).await?;
    require_current(target, &config)?;
    let canonical_project_paths = crate::storage::load_projects()?.into_iter()
        .filter_map(|p| existing_directory(&p.path).map(|path| (p.id, path))).collect();
    let discovered_paths = projects.iter().filter(|p|
        projects.iter().filter(|other| other.project_id == p.project_id).count() == 1)
        .filter_map(|p| verified_project_directory(p).map(|path| (p.project_id.clone(), path))).collect();
    Ok(StartupDiscovery {
        snapshot: WorkspaceSnapshot {
            target: target.into(), base_url, account_username: config.local_username().to_string(),
            projects, matched_project_id: None, fetched_at: Utc::now().to_rfc3339(),
            embedded_available: super::embedded::available(), embedded_layout_available: false,
        },
        canonical_project_paths, discovered_paths,
    })
}

#[derive(Deserialize)]
struct ApiEnvelope<T> {
    success: bool,
    data: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionDetails {
    session_id: String,
    project: Option<SessionProject>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionProject {
    project_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryPage {
    messages: Vec<HistoryMessage>,
    total: u64,
    has_more: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryMessage {
    id: String,
    session_id: String,
    role: Option<String>,
    kind: String,
    content: Option<String>,
    display_text: Option<String>,
    text: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPreviewRow {
    id: String,
    role: String,
    content: String,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPreview {
    session_id: String,
    rows: Vec<SessionPreviewRow>,
    total: u64,
    has_more: bool,
    omitted: usize,
    native_url: String,
}

pub(super) fn scope_matches(scope: &CloudCliProjectAssociation, base: &str, username: &str) -> bool {
    !scope.target.is_empty() && scope.base_url == base
        && scope.account_username == username && !scope.project_id.is_empty()
}

fn details_match(details: &SessionDetails, scope: &CloudCliProjectAssociation, session_id: &str) -> bool {
    details.session_id == session_id
        && details.project.as_ref().is_some_and(|project| project.project_id == scope.project_id)
}

// Preserve a configured reverse-proxy prefix; never accept a user-supplied route.
fn validated_base_url(base: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(base).map_err(|_| "cloudcli.launch.badAddress".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
    {
        return Err("cloudcli.launch.badAddress".into());
    }
    Ok(url)
}

pub(super) fn session_url(base: &str, session_id: &str, api: bool, messages: bool) -> Result<reqwest::Url, String> {
    validate_session_id(session_id).map_err(|_| "cloudcli.workspace.invalidSession".to_string())?;
    let mut url = validated_base_url(base)?;
    {
        let mut segments = url.path_segments_mut().map_err(|_| "cloudcli.launch.badAddress".to_string())?;
        segments.pop_if_empty();
        if api { segments.extend(["api", "providers", "sessions"]); }
        else { segments.push("session"); }
        segments.push(session_id);
        if messages { segments.push("messages"); }
    }
    Ok(url)
}

async fn read_envelope<T: serde::de::DeserializeOwned>(
    client: &Client, url: reqwest::Url, token: &str,
) -> Result<T, String> {
    let response = client.get(url).bearer_auth(token).send().await
        .map_err(|_| "cloudcli.workspace.unreachable".to_string())?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("cloudcli.workspace.unauthorized".into());
    }
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("cloudcli.workspace.sessionUnavailable".into());
    }
    if !response.status().is_success() { return Err("cloudcli.workspace.failed".into()); }
    let envelope = response.json::<ApiEnvelope<T>>().await
        .map_err(|_| "cloudcli.workspace.invalidResponse".to_string())?;
    if !envelope.success { return Err("cloudcli.workspace.failed".into()); }
    Ok(envelope.data)
}

fn preview_rows(page: HistoryPage, session_id: &str, native_url: String) -> Result<SessionPreview, String> {
    if page.messages.iter().any(|row| row.session_id != session_id) || page.messages.len() > 20 {
        return Err("cloudcli.workspace.invalidResponse".into());
    }
    let row_count = page.messages.len();
    let rows: Vec<_> = page.messages.into_iter().filter_map(|row| {
        let role = row.role.as_deref()?;
        // Preview only user/assistant text, not internal reasoning or raw tool payloads.
        if !matches!(role, "user" | "assistant") || row.kind != "text" { return None; }
        let content = row.display_text.or(row.content).or(row.text)?;
        if content.trim().is_empty() { return None; }
        let mut chars = content.chars();
        let content: String = chars.by_ref().take(4000).collect();
        Some(SessionPreviewRow {
            id: row.id, role: role.to_string(), content, truncated: chars.next().is_some(),
        })
    }).collect();
    let omitted = row_count - rows.len();
    Ok(SessionPreview {
        session_id: session_id.to_string(), rows, total: page.total,
        has_more: page.has_more, omitted, native_url,
    })
}

/// Fresh login and authoritative owner check for native-window launch.
pub(super) async fn verify_native_session(
    association: &CloudCliProjectAssociation,
    session_id: &str,
) -> Result<(tauri::Url, String), String> {
    let config = target_config(&association.target)?;
    let base = config.base_url.clone();
    if !scope_matches(association, &base, config.local_username()) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let details_url = session_url(&base, session_id, true, false)?;
    let native_url = session_url(&base, session_id, false, false)?;
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    // Do not reuse a token issued before a password change.
    let token = super::fetch_token_uncached(&client, &config).await?;
    let details: SessionDetails = read_envelope(&client, details_url, &token).await?;
    if !details_match(&details, association, session_id) {
        return Err("cloudcli.workspace.sessionUnavailable".into());
    }
    require_current(&association.target, &config)?;
    Ok((native_url, token))
}

/// Only the verified URL crosses IPC; the browser uses its own authentication.
#[tauri::command]
pub async fn cloudcli_workspace_session_url(
    association: CloudCliProjectAssociation, session_id: String,
) -> Result<String, String> {
    let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
    let (url, _) = verify_native_session(&association, &session_id).await?;
    Ok(url.to_string())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedWorkspaceSession {
    session_id: String,
}

fn create_project_path(projects: &[WorkspaceProject], id: &str) -> Result<String, String> {
    let mut matches = projects.iter().filter(|project| project.project_id == id);
    let project = matches.next().ok_or_else(|| "cloudcli.workspace.reassociationRequired".to_string())?;
    if matches.next().is_some() {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let path = project.path.as_deref().filter(|path| !path.trim().is_empty()).unwrap_or(&project.full_path);
    if path.trim().is_empty() || unique_path_match(projects, path).as_deref() != Some(id) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    Ok(path.to_string())
}

/// Create a server-owned empty session only; the native CloudCLI composer
/// sends the first message. No APP task, PTY, local path or automatic POST retry.
#[tauri::command]
pub async fn cloudcli_workspace_create_session(
    association: CloudCliProjectAssociation, provider: String,
) -> Result<CreatedWorkspaceSession, String> {
    if !matches!(provider.as_str(), "claude" | "codex") {
        return Err("cloudcli.workspace.invalidProvider".into());
    }
    let _guard = super::webview::LOCAL_WINDOW_GATE.lock().await;
    let config = target_config(&association.target)?;
    let base = config.base_url.clone();
    if !scope_matches(&association, &base, config.local_username()) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    // Validate the configured base with the existing route builder.
    let mut url = session_url(&base, "placeholder", true, false)?;
    url.path_segments_mut().map_err(|_| "cloudcli.launch.badAddress".to_string())?.pop();
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let token = super::fetch_token_uncached(&client, &config).await?;
    let projects = read_projects(&client, &base, &token).await?;
    let path = create_project_path(&projects, &association.project_id)?;
    require_current(&association.target, &config)?;
    // The POST is not idempotent. A lost response may mean success; do not retry.
    let response = client.post(url).bearer_auth(&token).json(&serde_json::json!({
        "provider": provider, "projectPath": path, "initialMessage": "", "autoName": false
    })).send().await.map_err(|_| "cloudcli.workspace.createUncertain".to_string())?;
    if !response.status().is_success() {
        return Err("cloudcli.workspace.createUncertain".into());
    }
    let envelope = response.json::<ApiEnvelope<CreatedWorkspaceSession>>().await
        .map_err(|_| "cloudcli.workspace.createUncertain".to_string())?;
    if !envelope.success || validate_session_id(&envelope.data.session_id).is_err() {
        return Err("cloudcli.workspace.createUncertain".into());
    }
    require_current(&association.target, &config).map_err(|_| "cloudcli.workspace.createUncertain".to_string())?;
    Ok(envelope.data)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSessionsPage {
    project_id: String,
    sessions: Vec<WorkspaceSession>,
    session_meta: ProjectSessionsMeta,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSessionsMeta {
    has_more: bool,
    total: u64,
}

const SESSION_PAGE_SIZE: usize = 20;

fn project_page_url(base: &str, project_id: &str, offset: u64) -> Result<reqwest::Url, String> {
    validate_session_id(project_id).map_err(|_| "cloudcli.workspace.reassociationRequired".to_string())?;
    let mut url = validated_base_url(base)?;
    url.path_segments_mut().map_err(|_| "cloudcli.launch.badAddress".to_string())?
        .pop_if_empty().extend(["api", "projects", project_id, "sessions"]);
    url.query_pairs_mut().append_pair("limit", "20").append_pair("offset", &offset.to_string());
    Ok(url)
}

#[tauri::command]
pub async fn cloudcli_workspace_project_sessions(
    association: CloudCliProjectAssociation, offset: u64,
) -> Result<ProjectSessionsPage, String> {
    let config = target_config(&association.target)?;
    if !scope_matches(&association, &config.base_url, config.local_username()) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let url = project_page_url(&config.base_url, &association.project_id, offset)?;
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let token = super::fetch_token_uncached(&client, &config).await?;
    let response = client.get(url).bearer_auth(token).send().await
        .map_err(|_| "cloudcli.workspace.unreachable".to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("cloudcli.workspace.unauthorized".into());
    }
    if !response.status().is_success() { return Err("cloudcli.workspace.failed".into()); }
    let page = response.json::<ProjectSessionsPage>().await
        .map_err(|_| "cloudcli.workspace.invalidResponse".to_string())?;
    if page.project_id != association.project_id || page.sessions.len() > SESSION_PAGE_SIZE
        || (page.sessions.is_empty() && page.session_meta.has_more)
        || page.sessions.iter().any(|s| validate_session_id(&s.id).is_err())
    {
        return Err("cloudcli.workspace.invalidResponse".into());
    }
    require_current(&association.target, &config)?;
    Ok(page)
}

/// Read a bounded, non-persistent preview only after checking both scope and
/// authoritative session ownership. The browser link contains no credentials.
#[tauri::command]
pub async fn cloudcli_workspace_session_history(
    association: CloudCliProjectAssociation,
    session_id: String,
) -> Result<SessionPreview, String> {
    let config = target_config(&association.target)?;
    let base = config.base_url.clone();
    if !scope_matches(&association, &base, config.local_username()) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let details_url = session_url(&base, &session_id, true, false)?;
    let mut history_url = session_url(&base, &session_id, true, true)?;
    history_url.query_pairs_mut().append_pair("limit", "20").append_pair("offset", "0");
    let native_url = session_url(&base, &session_id, false, false)?.to_string();
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let token = super::fetch_token_uncached(&client, &config).await?;
    let details: SessionDetails = read_envelope(&client, details_url, &token).await?;
    if !details_match(&details, &association, &session_id) {
        return Err("cloudcli.workspace.sessionUnavailable".into());
    }
    let page: HistoryPage = read_envelope(&client, history_url, &token).await?;
    require_current(&association.target, &config)?;
    preview_rows(page, &session_id, native_url)
}

// Running is an observation, not a task lifecycle. Missing rows never mean
// "completed"; failed owner lookups make the observation incomplete.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunningSession {
    session_id: String,
    provider: String,
    started_at: i64,
    #[serde(default)]
    background: bool,
    #[serde(default)]
    can_interrupt: Option<bool>,
    #[serde(default)]
    status_text: Option<String>,
}

#[derive(Deserialize)]
struct RunningSessions {
    sessions: Vec<RunningSession>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverviewSessionDetails {
    session_id: String,
    project: Option<SessionProject>,
    #[serde(default)]
    summary: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedRun {
    session_id: String,
    provider: String,
    started_at: i64,
    background: bool,
    can_interrupt: Option<bool>,
    status_text: Option<String>,
    summary: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedProject {
    project_id: String,
    available: bool,
    running: Vec<ObservedRun>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOverview {
    target: String,
    observed_at: String,
    unresolved: usize,
    projects: Vec<ObservedProject>,
}

fn overview_projects(projects: &[WorkspaceProject], requested: &[String]) -> Vec<ObservedProject> {
    let mut unique = std::collections::HashSet::new();
    requested.iter().filter(|id| unique.insert((*id).clone())).map(|id| ObservedProject {
        project_id: id.clone(),
        available: projects.iter().filter(|p| &p.project_id == id).count() == 1,
        running: Vec::new(),
    }).collect()
}

fn snapshot_owner(projects: &[WorkspaceProject], session_id: &str) -> Option<(String, Option<String>)> {
    let mut found = projects.iter().filter_map(|p| {
        p.sessions.iter().find(|s| s.id == session_id).map(|s| (p.project_id.clone(), s.summary.clone()))
    });
    let owner = found.next()?;
    if found.next().is_some() { return None; }
    Some(owner)
}

fn record_run(projects: &mut [ObservedProject], run: RunningSession, owner: String, summary: Option<String>) -> bool {
    if let Some(project) = projects.iter_mut().find(|p| p.available && p.project_id == owner) {
        project.running.push(ObservedRun {
            session_id: run.session_id, provider: run.provider, started_at: run.started_at,
            background: run.background, can_interrupt: run.can_interrupt,
            status_text: run.status_text, summary,
        });
        true
    } else {
        // The session details may resolve to a project that is not linked in
        // this APP. Keep it unresolved instead of making the overview look
        // complete for an activity it intentionally excludes.
        false
    }
}

fn running_url(base: &str) -> Result<reqwest::Url, String> {
    let mut url = validated_base_url(base)?;
    url.path_segments_mut().map_err(|_| "cloudcli.launch.badAddress".to_string())?
        .pop_if_empty().extend(["api", "providers", "sessions", "running"]);
    Ok(url)
}

/// One read-only observation per exact instance/account group. No mutation,
/// local DB access or WebSocket control. Only linked project rows are returned.
#[tauri::command]
pub async fn cloudcli_workspace_overview(
    associations: Vec<CloudCliProjectAssociation>,
) -> Result<WorkspaceOverview, String> {
    let scope = associations.first().ok_or_else(|| "cloudcli.workspace.reassociationRequired".to_string())?;
    if associations.len() > 500 || associations.iter().any(|a|
        a.target != scope.target || a.base_url != scope.base_url ||
        a.account_username != scope.account_username || validate_session_id(&a.project_id).is_err()
    ) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let config = target_config(&scope.target)?;
    if !scope_matches(scope, &config.base_url, config.local_username()) {
        return Err("cloudcli.workspace.reassociationRequired".into());
    }
    let url = running_url(&config.base_url)?;
    let client = Client::builder().timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    let token = super::fetch_token_uncached(&client, &config).await?;
    let projects = read_projects(&client, &config.base_url, &token).await?;
    let active: RunningSessions = read_envelope(&client, url, &token).await?;
    let observed_at = Utc::now().to_rfc3339();
    let requested: Vec<String> = associations.iter().map(|a| a.project_id.clone()).collect();
    let mut result = overview_projects(&projects, &requested);
    let mut seen = std::collections::HashSet::new();
    let mut pending = Vec::new();
    let mut unresolved: usize = 0;
    for run in active.sessions {
        if validate_session_id(&run.session_id).is_err() {
            unresolved += 1;
            continue;
        }
        if !seen.insert(run.session_id.clone()) { continue; }
        if let Some((owner, summary)) = snapshot_owner(&projects, &run.session_id) {
            record_run(&mut result, run, owner, summary);
        } else {
            pending.push(run);
        }
    }
    // Recent snapshots are only an optimization, not a limit on active
    // sessions. Bound fallback work and keep partial results on timeout.
    unresolved += pending.len();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(12), async {
        for run in pending.into_iter().take(40) {
            let Ok(url) = session_url(&config.base_url, &run.session_id, true, false) else { continue; };
            let Ok(details) = read_envelope::<OverviewSessionDetails>(&client, url, &token).await else { continue; };
            if details.session_id != run.session_id { continue; }
            let Some(project) = details.project else { continue; };
            if record_run(&mut result, run, project.project_id, details.summary) {
                unresolved -= 1;
            }
        }
    }).await;
    require_current(&scope.target, &config)?;
    Ok(WorkspaceOverview { target: scope.target.clone(), observed_at, unresolved, projects: result })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_discovery_accepts_only_existing_unambiguous_directories() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let first_path = first.path().to_str().unwrap().to_string();
        let second_path = second.path().to_str().unwrap().to_string();
        let project = WorkspaceProject { path: Some(first_path.clone()), full_path: first_path.clone(), ..Default::default() };
        assert!(verified_project_directory(&project).is_some());
        let conflicting = WorkspaceProject { full_path: second_path, ..project.clone() };
        assert!(verified_project_directory(&conflicting).is_none());
        let missing = WorkspaceProject { full_path: format!("{first_path}/missing"), ..Default::default() };
        assert!(verified_project_directory(&missing).is_none());
        assert!(existing_directory("relative/path").is_none());
    }

    #[test]
    fn overview_groups_only_linked_projects_and_does_not_guess_missing_owners() {
        let projects = vec![WorkspaceProject {
            project_id: "p1".into(),
            sessions: vec![WorkspaceSession { id: "s1".into(), summary: Some("hello".into()), ..WorkspaceSession::default() }],
            ..WorkspaceProject::default()
        }, WorkspaceProject {
            project_id: "p2".into(),
            sessions: vec![WorkspaceSession { id: "s2".into(), ..WorkspaceSession::default() }],
            ..WorkspaceProject::default()
        }];
        let mut result = overview_projects(&projects, &["p1".into(), "p1".into(), "missing".into()]);
        assert_eq!(result.len(), 2);
        assert!(result[0].available);
        assert!(!result[1].available);
        assert!(snapshot_owner(&projects, "older").is_none());
        let (owner, summary) = snapshot_owner(&projects, "s2").unwrap();
        record_run(&mut result, RunningSession { session_id: "s2".into(), provider: "codex".into(),
            started_at: 1, background: false, can_interrupt: None, status_text: None }, owner, summary);
        assert!(result[0].running.is_empty());
        let (owner, summary) = snapshot_owner(&projects, "s1").unwrap();
        record_run(&mut result, RunningSession { session_id: "s1".into(), provider: "claude".into(),
            started_at: 1, background: true, can_interrupt: Some(false), status_text: None }, owner, summary);
        assert!(result[0].running[0].background);
        assert!(!record_run(
            &mut result,
            RunningSession {
                session_id: "s3".into(),
                provider: "claude".into(),
                started_at: 1,
                background: false,
                can_interrupt: None,
                status_text: None,
            },
            "unlinked".into(),
            None,
        ));
        assert!(result.iter().all(|project| project.running.iter().all(|run| run.session_id != "s3")));
        assert_eq!(running_url("https://box.example/ai/").unwrap().as_str(), "https://box.example/ai/api/providers/sessions/running");
    }

    #[test]
    fn project_paging_uses_fixed_path_and_keeps_deployment_prefix() {
        assert_eq!(project_page_url("https://box.example/ai/", "p1", 40).unwrap().as_str(),
            "https://box.example/ai/api/projects/p1/sessions?limit=20&offset=40");
        assert!(project_page_url("https://box.example", "../p1", 0).is_err());
    }

    #[test]
    fn remote_only_config_never_falls_back_to_local_credentials() {
        let raw = CloudCliConfig {
            base_url: String::new(), username: String::new(), password: String::new(),
            remotes: vec![super::super::CloudCliRemote {
                id: "r1".into(), name: "server".into(), base_url: "https://remote.example/ai/".into(),
                username: "remote-user".into(), password: "remote-password".into(),
            }],
        };
        assert!(config_for_target(raw.clone(), "local").is_err());
        assert!(config_for_target(raw.clone(), "missing").is_err());
        assert!(config_for_target(raw.clone(), "").is_err());
        let remote = config_for_target(raw, "r1").unwrap();
        assert_eq!(remote.base_url, "https://remote.example/ai");
        assert_eq!(remote.local_username(), "remote-user");
        let mut changed = remote.clone();
        changed.password = "new".into();
        assert!(!same_credentials(&remote, &changed));
    }

    #[test]
    fn create_uses_only_unique_server_owned_project_path() {
        let projects = vec![WorkspaceProject { project_id: "p1".into(), full_path: "/server/project".into(), ..WorkspaceProject::default() }];
        assert_eq!(create_project_path(&projects, "p1").unwrap(), "/server/project");
        assert!(create_project_path(&projects, "missing").is_err());
        let mut duplicate = projects.clone();
        duplicate.push(WorkspaceProject { project_id: "p2".into(), full_path: "/server/project".into(), ..WorkspaceProject::default() });
        assert!(create_project_path(&duplicate, "p1").is_err());
    }

    #[test]
    fn session_links_preserve_prefix_and_reject_untrusted_paths() {
        assert_eq!(session_url("https://box.example/ai/", "s_1", false, false).unwrap().as_str(),
            "https://box.example/ai/session/s_1");
        assert_eq!(session_url("http://localhost:3001", "s1", true, true).unwrap().as_str(),
            "http://localhost:3001/api/providers/sessions/s1/messages");
        for bad in ["../s1", "s/1", "s?token=x", "%2f"] {
            assert!(session_url("http://localhost:3001", bad, false, false).is_err());
        }
        for bad in ["file:///tmp", "https://user:pass@box.example", "https://box.example/?token=x", "https://box.example/#x"] {
            assert!(session_url(bad, "s1", false, false).is_err());
        }
    }

    #[test]
    fn scope_and_authoritative_session_owner_must_both_match() {
        let scope = CloudCliProjectAssociation {
            target: "local".into(), base_url: "http://localhost:3001".into(),
            account_username: "alice".into(), project_id: "p1".into(),
        };
        assert!(scope_matches(&scope, &scope.base_url, "alice"));
        assert!(!scope_matches(&scope, &scope.base_url, "Alice"));
        assert!(!scope_matches(&scope, "http://localhost:3002", "alice"));
        let details = SessionDetails { session_id: "s1".into(), project: Some(SessionProject { project_id: "p2".into() }) };
        assert!(!details_match(&details, &scope, "s1"));
        let details = SessionDetails { session_id: "s1".into(), project: Some(SessionProject { project_id: "p1".into() }) };
        assert!(details_match(&details, &scope, "s1"));
        assert!(!details_match(&details, &scope, "s2"));
    }

    #[test]
    fn preview_excludes_tools_and_rejects_cross_session_rows() {
        let json = serde_json::json!({
            "messages": [
                {"id":"m1","sessionId":"s1","role":"user","kind":"text","content":"hello"},
                {"id":"m2","sessionId":"s1","role":"assistant","kind":"text","content":"你".repeat(4001)},
                {"id":"m3","sessionId":"s1","role":"assistant","kind":"tool_result","content":"secret"}
            ],
            "total": 30, "hasMore": true
        });
        let page: HistoryPage = serde_json::from_value(json.clone()).unwrap();
        let preview = preview_rows(page, "s1", "http://localhost/session/s1".into()).unwrap();
        assert_eq!(preview.rows.len(), 2);
        assert_eq!(preview.omitted, 1);
        assert_eq!(preview.rows[1].content.chars().count(), 4000);
        assert!(preview.rows[1].truncated);
        assert!(preview.has_more);
        assert!(preview_rows(serde_json::from_value(json).unwrap(), "s2", String::new()).is_err());
    }

    #[test]
    fn matches_full_path_and_trims_separators() {
        let project = WorkspaceProject {
            project_id: "p1".into(),
            full_path: "/work/app/".into(),
            ..WorkspaceProject::default()
        };
        assert!(project_matches_path(&project, "/work/app"));
        assert!(!project_matches_path(&project, "/work/other"));
    }

    #[test]
    fn ambiguous_path_does_not_auto_associate() {
        let projects = [
            WorkspaceProject {
                project_id: "p1".into(),
                full_path: "/work/app".into(),
                ..WorkspaceProject::default()
            },
            WorkspaceProject {
                project_id: "p2".into(),
                full_path: "/work/app/".into(),
                ..WorkspaceProject::default()
            },
        ];
        assert_eq!(unique_path_match(&projects, "/work/app"), None);
        assert_eq!(unique_path_match(&projects[..1], "/work/app"), Some("p1".into()));
    }

    #[test]
    fn only_loopback_addresses_allow_automatic_path_matching() {
        assert!(allows_local_path_match("http://127.0.0.1:3001"));
        assert!(allows_local_path_match("http://localhost:3001"));
        assert!(allows_local_path_match("http://[::1]:3001"));
        assert!(!allows_local_path_match("https://remote.example"));
        assert!(!allows_local_path_match("http://localhost.example"));
    }

    #[test]
    fn empty_path_does_not_match() {
        let project = WorkspaceProject {
            project_id: "p1".into(),
            full_path: "/work/app".into(),
            ..WorkspaceProject::default()
        };
        assert!(!project_matches_path(&project, ""));
    }
}
