//! Read-only CloudCLI workspace adapter used by the desktop workbench.
//!
//! The APP keeps its project rail and desktop preferences, while CloudCLI remains
//! authoritative for real projects and sessions. This adapter only reads the
//! authenticated CloudCLI API. It never reads CloudCLI's database directly and
//! never starts an agent process.

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};

use super::{launch_token_for, load_config, resolve_base_url, REQUEST_TIMEOUT};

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
    pub base_url: String,
    pub account_username: String,
    pub projects: Vec<WorkspaceProject>,
    pub matched_project_id: Option<String>,
    pub fetched_at: String,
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
        matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    })
}

async fn read_projects(
    client: &Client,
    base_url: &str,
    token: &str,
) -> Result<Vec<WorkspaceProject>, String> {
    let url = format!(
        "{}/api/projects?skipSynchronization=1&sessionsLimit=20",
        base_url.trim_end_matches('/')
    );
    let response = client
        .get(url)
        .bearer_auth(token)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|_| "cloudcli.workspace.unreachable".to_string())?;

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

/// Return the CloudCLI project/session snapshot for the current APP workspace.
///
/// The optional path is used only for local association. The complete project
/// list is still returned when no exact association exists.
#[tauri::command]
pub async fn cloudcli_workspace_snapshot(
    project_path: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    let config = load_config().ok_or_else(|| "cloudcli.credentials.missing".to_string())?;
    let client = Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "cloudcli.workspace.failed".to_string())?;
    // Capture the address once: the token and snapshot must refer to the same target.
    let base_url = resolve_base_url(Some(&config)).trim_end_matches('/').to_string();
    let account_username = config.local_username().to_string();
    let token = launch_token_for(&base_url, &account_username, config.local_password()).await?;
    let projects = read_projects(&client, &base_url, &token).await?;
    let matched_project_id = if allows_local_path_match(&base_url) {
        project_path.as_deref().and_then(|path| unique_path_match(&projects, path))
    } else {
        None
    };

    Ok(WorkspaceSnapshot {
        base_url,
        account_username,
        projects,
        matched_project_id,
        fetched_at: Utc::now().to_rfc3339(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
