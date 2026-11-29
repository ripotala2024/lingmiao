//! Read-only CloudCLI workspace adapter used by the desktop workbench.
//!
//! The APP keeps its project rail and desktop preferences, while CloudCLI remains
//! authoritative for real projects and sessions. This adapter only reads the
//! authenticated CloudCLI API. It never reads CloudCLI's database directly and
//! never starts an agent process.

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};

use super::{cached_or_fresh_token, load_config, resolve_base_url, REQUEST_TIMEOUT};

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
    let token = cached_or_fresh_token(&client, &config).await?;
    let base_url = resolve_base_url(Some(&config));
    let projects = read_projects(&client, &base_url, &token).await?;
    let matched_project_id = project_path.as_deref().and_then(|path| {
        projects
            .iter()
            .find(|project| project_matches_path(project, path))
            .map(|project| project.project_id.clone())
    });

    Ok(WorkspaceSnapshot {
        base_url,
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
    fn empty_path_does_not_match() {
        let project = WorkspaceProject {
            project_id: "p1".into(),
            full_path: "/work/app".into(),
            ..WorkspaceProject::default()
        };
        assert!(!project_matches_path(&project, ""));
    }
}
