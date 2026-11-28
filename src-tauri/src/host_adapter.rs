//! Read-only parser for the Harness Host Adapter observation contract.
//!
//! This module deliberately does not install, update, reload, or roll back a
//! host. It validates an observation produced by Harness and exposes the
//! fields APP may display. Registration in the Tauri command list is deferred
//! to the integration change that lands alongside the Harness contract.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

pub const HOST_ADAPTER_CONTRACT: &str = "aib/host-adapter/v1";

const VERIFICATION_STATUSES: &[&str] = &["PASS", "FAIL", "SKIPPED", "NOT_RUN", "BLOCKED"];
const CAPABILITY_STATUSES: &[&str] = &["SUPPORTED", "NOT_RUN", "BLOCKED", "UNSUPPORTED"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HostName {
    Claude,
    Codex,
    Cursor,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScopeKind {
    Project,
    Worktree,
    User,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostScope {
    pub kind: ScopeKind,
    pub id: String,
    #[serde(rename = "projectRoot", skip_serializing_if = "Option::is_none")]
    pub project_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Plugin,
    Host,
    Catalog,
    App,
    Cloudcli,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostSource {
    pub kind: SourceKind,
    pub id: String,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseChannel {
    Preview,
    Stable,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostVersion {
    pub current: String,
    pub available: Option<String>,
    pub channel: ReleaseChannel,
    #[serde(rename = "candidateId", skip_serializing_if = "Option::is_none")]
    pub candidate_id: Option<String>,
    #[serde(rename = "packageDigest", skip_serializing_if = "Option::is_none")]
    pub package_digest: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LoadedState {
    Loaded,
    Stale,
    Missing,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CapabilityStatus {
    Supported,
    NotRun,
    Blocked,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostCapabilities {
    pub load: CapabilityStatus,
    pub reload: CapabilityStatus,
    pub update: CapabilityStatus,
    pub events: CapabilityStatus,
    pub mcp: CapabilityStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "PascalCase")]
pub enum HostEvent {
    SessionStart,
    UserPromptSubmit,
    PreToolUse,
    PreCompact,
    Stop,
    SessionEnd,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostEvents {
    pub supported: Vec<HostEvent>,
    pub status: String,
    pub observation: String,
    #[serde(rename = "evidenceId", skip_serializing_if = "Option::is_none")]
    pub evidence_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UpdateOwner {
    App,
    Host,
    Cloudcli,
    Harness,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostUpdate {
    pub owner: UpdateOwner,
    pub status: String,
    pub entrypoint: String,
    #[serde(rename = "restartRequired")]
    pub restart_required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum RollbackStatus {
    Available,
    NotRun,
    Blocked,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostRollback {
    pub supported: bool,
    pub status: RollbackStatus,
    #[serde(rename = "receiptRef", skip_serializing_if = "Option::is_none")]
    pub receipt_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostAdapterObservation {
    pub contract: String,
    pub host: HostName,
    pub scope: HostScope,
    pub source: HostSource,
    #[serde(rename = "observedAt")]
    pub observed_at: String,
    pub version: HostVersion,
    #[serde(rename = "loadedState")]
    pub loaded_state: LoadedState,
    pub capabilities: HostCapabilities,
    pub events: HostEvents,
    pub update: HostUpdate,
    pub rollback: HostRollback,
    #[serde(rename = "verificationStatus")]
    pub verification_status: String,
    #[serde(rename = "evidenceId", skip_serializing_if = "Option::is_none")]
    pub evidence_id: Option<String>,
    #[serde(rename = "acceptanceRefs", skip_serializing_if = "Option::is_none")]
    pub acceptance_refs: Option<Vec<String>>,
    #[serde(rename = "environmentDigest", skip_serializing_if = "Option::is_none")]
    pub environment_digest: Option<String>,
    #[serde(rename = "policyDigest", skip_serializing_if = "Option::is_none")]
    pub policy_digest: Option<String>,
    #[serde(rename = "contractDigest", skip_serializing_if = "Option::is_none")]
    pub contract_digest: Option<String>,
    #[serde(default)]
    pub errors: Vec<String>,
}

impl HostAdapterObservation {
    /// Validate the Harness observation and optionally bind it to a candidate SHA.
    pub fn validate(&self, candidate: Option<&str>) -> Result<(), String> {
        if self.contract != HOST_ADAPTER_CONTRACT {
            return Err("contract must be aib/host-adapter/v1".into());
        }
        validate_non_empty(&self.scope.id, "scope.id")?;
        validate_non_empty(&self.source.id, "source.id")?;
        if !is_revision(&self.source.revision) {
            return Err("source.revision must be a 40- or 64-character lowercase SHA".into());
        }
        if let Some(expected) = candidate {
            if !is_revision(expected) || self.source.revision != expected {
                return Err("source.revision is stale for the candidate".into());
            }
        }

        let observed_at = DateTime::parse_from_rfc3339(&self.observed_at)
            .map_err(|_| "observedAt must be an RFC3339 timestamp".to_string())?;
        if observed_at.with_timezone(&Utc) > Utc::now() {
            return Err("observedAt must not be in the future".into());
        }

        validate_non_empty(&self.version.current, "version.current")?;
        if let Some(digest) = &self.version.package_digest {
            validate_digest(digest, "version.packageDigest")?;
        }
        if !VERIFICATION_STATUSES.contains(&self.verification_status.as_str()) {
            return Err("verificationStatus is invalid".into());
        }
        validate_capability(&self.capabilities.load, "capabilities.load")?;
        validate_capability(&self.capabilities.reload, "capabilities.reload")?;
        validate_capability(&self.capabilities.update, "capabilities.update")?;
        validate_capability(&self.capabilities.events, "capabilities.events")?;
        validate_capability(&self.capabilities.mcp, "capabilities.mcp")?;

        if self.events.supported.is_empty() {
            return Err("events.supported must contain at least one event".into());
        }
        validate_status(&self.events.status, "events.status")?;
        if !["static", "fixture", "host"].contains(&self.events.observation.as_str()) {
            return Err("events.observation is invalid".into());
        }
        validate_status(&self.update.status, "update.status")?;
        validate_non_empty(&self.update.entrypoint, "update.entrypoint")?;
        validate_non_empty(&self.update_owner_name(), "update.owner")?;

        if self.verification_status == "PASS" {
            if self.loaded_state != LoadedState::Loaded {
                return Err("PASS host adapter observation requires loadedState=loaded".into());
            }
            if self.events.status != "PASS" {
                return Err("PASS host adapter observation requires PASS event observation".into());
            }
        }
        if self.rollback.status == RollbackStatus::Available && !self.rollback.supported {
            return Err("available rollback must be marked supported".into());
        }
        if self.rollback.supported && self.rollback.status == RollbackStatus::Unsupported {
            return Err("supported rollback cannot be UNSUPPORTED".into());
        }

        for (name, digest) in [
            ("environmentDigest", self.environment_digest.as_deref()),
            ("policyDigest", self.policy_digest.as_deref()),
            ("contractDigest", self.contract_digest.as_deref()),
        ] {
            if let Some(value) = digest {
                validate_digest(value, name)?;
            }
        }
        if let Some(refs) = &self.acceptance_refs {
            if refs.iter().any(|reference| reference.trim().is_empty()) {
                return Err("acceptanceRefs must contain non-empty references".into());
            }
        }
        Ok(())
    }

    fn update_owner_name(&self) -> String {
        match self.update.owner {
            UpdateOwner::App => "app",
            UpdateOwner::Host => "host",
            UpdateOwner::Cloudcli => "cloudcli",
            UpdateOwner::Harness => "harness",
            UpdateOwner::Unknown => "unknown",
        }
        .to_string()
    }
}

fn validate_non_empty(value: &str, field: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        Err(format!("{field} must be non-empty"))
    } else {
        Ok(())
    }
}

fn validate_digest(value: &str, field: &str) -> Result<(), String> {
    if value.len() != 64 || !value.chars().all(|character| character.is_ascii_hexdigit()) {
        return Err(format!("{field} must be a 64-character SHA-256 digest"));
    }
    Ok(())
}

fn validate_capability(value: &CapabilityStatus, field: &str) -> Result<(), String> {
    let serialized = serde_json::to_string(value).map_err(|error| error.to_string())?;
    let normalized = serialized.trim_matches('"');
    if CAPABILITY_STATUSES.contains(&normalized) {
        Ok(())
    } else {
        Err(format!("{field} is invalid"))
    }
}

fn validate_status(value: &str, field: &str) -> Result<(), String> {
    if VERIFICATION_STATUSES.contains(&value) {
        Ok(())
    } else {
        Err(format!("{field} is invalid"))
    }
}

/// Parse and validate a read-only observation. No filesystem, process, network,
/// or Harness state is touched.
pub fn parse_host_adapter_observation(
    payload: &str,
    candidate: Option<&str>,
) -> Result<HostAdapterObservation, String> {
    let observation: HostAdapterObservation =
        serde_json::from_str(payload).map_err(|error| format!("invalid host adapter JSON: {error}"))?;
    observation.validate(candidate)?;
    Ok(observation)
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &str = r#"{
      "contract":"aib/host-adapter/v1",
      "host":"claude",
      "scope":{"kind":"project","id":"project-1","projectRoot":"/workspace/project"},
      "source":{"kind":"plugin","id":"aib","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
      "observedAt":"2026-11-27T16:00:00Z",
      "version":{"current":"3.0.4","available":null,"channel":"stable","candidateId":null,"packageDigest":null},
      "loadedState":"loaded",
      "capabilities":{"load":"SUPPORTED","reload":"SUPPORTED","update":"NOT_RUN","events":"SUPPORTED","mcp":"NOT_RUN"},
      "events":{"supported":["SessionStart","UserPromptSubmit","PreToolUse","PreCompact","Stop","SessionEnd"],"status":"PASS","observation":"fixture","evidenceId":"ev-host-1"},
      "update":{"owner":"app","status":"NOT_RUN","entrypoint":"app-native-plugin-update","restartRequired":true},
      "rollback":{"supported":false,"status":"UNSUPPORTED","receiptRef":null},
      "verificationStatus":"PASS",
      "evidenceId":"ev-host-1",
      "acceptanceRefs":["core.host-adapter"]
    }"#;

    #[test]
    fn parses_candidate_bound_read_only_observation() {
        let observation = parse_host_adapter_observation(
            VALID,
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
        )
        .expect("valid host adapter observation");
        assert_eq!(observation.host, HostName::Claude);
        assert_eq!(observation.update.owner, UpdateOwner::App);
        assert_eq!(observation.loaded_state, LoadedState::Loaded);
    }

    #[test]
    fn rejects_stale_candidate() {
        let error = parse_host_adapter_observation(
            VALID,
            Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
        )
        .expect_err("stale candidate must fail");
        assert!(error.contains("stale"));
    }

    #[test]
    fn rejects_future_observation() {
        let future = VALID.replace("2026-11-27T16:00:00Z", "2999-01-01T00:00:00Z");
        let error = parse_host_adapter_observation(&future, None)
            .expect_err("future observation must fail");
        assert!(error.contains("future"));
    }

    #[test]
    fn rejects_pass_without_loaded_host() {
        let stale = VALID.replace(""loadedState":"loaded"", ""loadedState":"stale"");
        let error = parse_host_adapter_observation(&stale, None)
            .expect_err("pass without loaded host must fail");
        assert!(error.contains("loadedState"));
    }
}
