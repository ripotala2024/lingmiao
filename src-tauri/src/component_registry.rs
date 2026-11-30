//! Standard component inventory and capability probing for the desktop environment.
//!
//! This module deliberately reports observed facts only. It does not install, update,
//! mutate PATH, or modify host configuration. Installation and remediation remain
//! separate responsibilities owned by the APP updater and Harness Doctor.

use chrono::Utc;
use serde::Serialize;
use tokio::process::Command;

const SCHEMA_VERSION: u32 = 1;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CompatibilityStatus {
    Unknown,
    Unverified,
    Compatible,
    Incompatible,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComponentProbe {
    pub id: String,
    pub display_name: String,
    pub kind: String,
    pub state: String,
    pub source: String,
    pub version: Option<String>,
    pub executable_path: Option<String>,
    pub compatibility: CompatibilityStatus,
    pub capabilities: Vec<String>,
    pub checked_at: String,
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComponentRegistry {
    pub schema_version: u32,
    pub platform: String,
    pub architecture: String,
    pub generated_at: String,
    pub components: Vec<ComponentProbe>,
}

struct ComponentDefinition {
    id: &'static str,
    display_name: &'static str,
    kind: &'static str,
    binaries: &'static [&'static str],
}

const COMPONENTS: &[ComponentDefinition] = &[
    ComponentDefinition {
        id: "node",
        display_name: "Node.js",
        kind: "runtime",
        binaries: &["node"],
    },
    ComponentDefinition {
        id: "npm",
        display_name: "npm",
        kind: "packageManager",
        binaries: &["npm"],
    },
    ComponentDefinition {
        id: "python",
        display_name: "Python",
        kind: "runtime",
        binaries: &["python3", "python"],
    },
    ComponentDefinition {
        id: "git",
        display_name: "Git",
        kind: "tool",
        binaries: &["git"],
    },
    ComponentDefinition {
        id: "claude-code",
        display_name: "Claude Code",
        kind: "agentCli",
        binaries: &["claude"],
    },
    ComponentDefinition {
        id: "codex",
        display_name: "Codex",
        kind: "agentCli",
        binaries: &["codex"],
    },
    ComponentDefinition {
        id: "cloudcli",
        display_name: "CloudCLI",
        kind: "service",
        binaries: &["cloudcli"],
    },
];

async fn probe_components() -> ComponentRegistry {
    let checked_at = Utc::now().to_rfc3339();
    let mut components = Vec::with_capacity(COMPONENTS.len());
    for definition in COMPONENTS {
        components.push(probe_component(definition, &checked_at).await);
    }

    ComponentRegistry {
        schema_version: SCHEMA_VERSION,
        platform: std::env::consts::OS.to_string(),
        architecture: std::env::consts::ARCH.to_string(),
        generated_at: checked_at,
        components,
    }
}

async fn probe_component(definition: &ComponentDefinition, checked_at: &str) -> ComponentProbe {
    let binaries = definition.binaries;
    let path = tokio::task::spawn_blocking(move || {
        binaries.iter().map(|binary| crate::platform::detect_path(binary))
            .find(|path| !path.is_empty())
    }).await;
    let path = match path {
        Ok(path) => path,
        Err(_) => return ComponentProbe {
            id: definition.id.into(), display_name: definition.display_name.into(),
            kind: definition.kind.into(), state: "unknown".into(), source: "unknown".into(),
            version: None, executable_path: None, compatibility: CompatibilityStatus::Unknown,
            capabilities: Vec::new(), checked_at: checked_at.into(), detail: Some("pathProbeFailed".into()),
        },
    };

    let Some(executable_path) = path else {
        return ComponentProbe {
            id: definition.id.to_string(),
            display_name: definition.display_name.to_string(),
            kind: definition.kind.to_string(),
            state: "missing".to_string(),
            source: "unknown".to_string(),
            version: None,
            executable_path: None,
            compatibility: CompatibilityStatus::Unknown,
            capabilities: Vec::new(),
            checked_at: checked_at.to_string(),
            detail: Some("executableNotFound".to_string()),
        };
    };

    let Some(version_output) = run_version(&executable_path).await else {
        return ComponentProbe {
            id: definition.id.to_string(),
            display_name: definition.display_name.to_string(),
            kind: definition.kind.to_string(),
            state: "unknown".to_string(),
            source: classify_source(&executable_path),
            version: None,
            executable_path: Some(executable_path),
            compatibility: CompatibilityStatus::Unknown,
            capabilities: vec!["executable".to_string()],
            checked_at: checked_at.to_string(),
            detail: Some("versionCommandFailed".to_string()),
        };
    };

    let source = classify_source(&executable_path);
    let mut capabilities = vec!["executable".to_string(), "version".to_string()];
    if definition.id == "cloudcli" {
        capabilities.push("service".to_string());
    }
    if matches!(definition.id, "claude-code" | "codex") {
        capabilities.push("hostAuthentication".to_string());
    }

    ComponentProbe {
        id: definition.id.to_string(),
        display_name: definition.display_name.to_string(),
        kind: definition.kind.to_string(),
        state: "detected".to_string(),
        source,
        version: Some(version_output),
        executable_path: Some(executable_path),
        // Compatibility is intentionally unknown until a manifest-backed check
        // is available. A detected executable must not be presented as ready.
        compatibility: CompatibilityStatus::Unverified,
        capabilities,
        checked_at: checked_at.to_string(),
        detail: Some("manifestNotLoaded".to_string()),
    }
}

async fn run_version(executable_path: &str) -> Option<String> {
    let mut command = Command::new(executable_path);
    command.arg("--version")
        .env("PATH", crate::platform::login_shell_path())
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    crate::subprocess::configure_background_tokio_command(&mut command);
    let output = tokio::time::timeout(std::time::Duration::from_secs(8), command.output())
        .await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }

    let raw = if output.stdout.is_empty() {
        &output.stderr
    } else {
        &output.stdout
    };
    parse_version_output(raw)
}

fn parse_version_output(output: &[u8]) -> Option<String> {
    let value = String::from_utf8_lossy(output)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .to_string();
    (!value.is_empty()).then_some(value)
}

fn classify_source(executable_path: &str) -> String {
    let path = std::path::Path::new(executable_path);
    let managed_root = crate::platform::home_dir().map(|home| home.join(".lingmiao"));
    if managed_root
        .as_ref()
        .is_some_and(|root| path.starts_with(root))
    {
        "lingmiaoManaged".to_string()
    } else {
        "system".to_string()
    }
}

#[tauri::command]
pub async fn probe_component_registry() -> Result<ComponentRegistry, String> {
    // Bound each version invocation; do not leave an endless background probe.
    Ok(probe_components().await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_first_non_empty_version_line() {
        assert_eq!(
            parse_version_output(b"\n  v22.12.0\nextra"),
            Some("v22.12.0".to_string())
        );
    }

    #[test]
    fn empty_version_output_is_missing() {
        assert_eq!(parse_version_output(b""), None);
    }

    #[test]
    fn classifies_missing_version_output() {
        assert_eq!(parse_version_output(b"\n\n"), None);
    }

    #[test]
    fn compatibility_statuses_serialize_as_stable_values() {
        assert_eq!(
            serde_json::to_value(CompatibilityStatus::Unknown).unwrap(),
            "unknown"
        );
        assert_eq!(
            serde_json::to_value(CompatibilityStatus::Unverified).unwrap(),
            "unverified"
        );
        assert_eq!(
            serde_json::to_value(CompatibilityStatus::Compatible).unwrap(),
            "compatible"
        );
        assert_eq!(
            serde_json::to_value(CompatibilityStatus::Incompatible).unwrap(),
            "incompatible"
        );
    }

    #[test]
    fn registry_has_stable_component_ids() {
        let ids: Vec<_> = COMPONENTS.iter().map(|component| component.id).collect();
        assert_eq!(
            ids,
            vec![
                "node",
                "npm",
                "python",
                "git",
                "claude-code",
                "codex",
                "cloudcli"
            ]
        );
    }
}
