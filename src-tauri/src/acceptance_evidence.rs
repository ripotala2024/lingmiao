//! Read-only adapter for Contract-0 desktop acceptance evidence.
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const CONTRACT_SCHEMA_VERSION: &str = "desktop.contracts.v1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EvidenceChannel { Preview, Stable }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EvidenceResult { Pass, Fail, Blocked, NotRun, Skipped, Waived }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RollbackResult { Pass, Fail, Blocked }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EvidenceEnvironment {
    pub platform: String,
    pub architecture: String,
    #[serde(rename = "nodeAbi", skip_serializing_if = "Option::is_none")]
    pub node_abi: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RollbackReceipt {
    #[serde(rename = "schemaVersion")]
    pub schema_version: String,
    #[serde(rename = "receiptId")]
    pub receipt_id: String,
    #[serde(rename = "candidateId")]
    pub candidate_id: String,
    pub component: String,
    #[serde(rename = "fromVersion")]
    pub from_version: String,
    #[serde(rename = "toVersion")]
    pub to_version: String,
    pub reason: String,
    pub result: RollbackResult,
    #[serde(rename = "startedAt")]
    pub started_at: String,
    #[serde(rename = "completedAt")]
    pub completed_at: String,
    #[serde(rename = "activeGeneration", skip_serializing_if = "Option::is_none")]
    pub active_generation: Option<String>,
    #[serde(rename = "previousGeneration", skip_serializing_if = "Option::is_none")]
    pub previous_generation: Option<String>,
    #[serde(rename = "preservedPaths", default)]
    pub preserved_paths: Vec<String>,
    #[serde(rename = "evidenceRefs", default)]
    pub evidence_refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcceptanceEvidence {
    #[serde(rename = "schemaVersion")]
    pub schema_version: String,
    #[serde(rename = "evidenceId")]
    pub evidence_id: String,
    #[serde(rename = "candidateId")]
    pub candidate_id: String,
    pub component: String,
    /// Derived from the matching candidate manifest. Contract-0 evidence
    /// intentionally omits these manifest fields.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<EvidenceChannel>,
    pub environment: EvidenceEnvironment,
    #[serde(rename = "baseSha", skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
    #[serde(rename = "targetSha", skip_serializing_if = "Option::is_none")]
    pub target_sha: Option<String>,
    #[serde(rename = "observedAt")]
    pub observed_at: String,
    pub action: String,
    pub result: EvidenceResult,
    #[serde(rename = "healthReceipt", skip_serializing_if = "Option::is_none")]
    pub health_receipt: Option<String>,
    /// The Contract-0 reference carried by the evidence record.
    #[serde(rename = "rollbackReceipt", skip_serializing_if = "Option::is_none")]
    pub rollback_receipt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rollback: Option<RollbackReceipt>,
    pub references: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authorization: Option<String>,
    pub redacted: bool,
}

#[derive(Debug, Deserialize)]
struct EvidenceRecord {
    #[serde(rename = "schemaVersion")]
    schema_version: String,
    #[serde(rename = "evidenceId")]
    evidence_id: String,
    #[serde(rename = "candidateId")]
    candidate_id: String,
    component: String,
    environment: EvidenceEnvironment,
    #[serde(rename = "baseSha")]
    base_sha: Option<String>,
    #[serde(rename = "targetSha")]
    target_sha: Option<String>,
    #[serde(rename = "observedAt")]
    observed_at: String,
    action: String,
    result: EvidenceResult,
    #[serde(rename = "healthReceipt")]
    health_receipt: Option<String>,
    #[serde(rename = "rollbackReceipt")]
    rollback_receipt: Option<String>,
    references: Vec<String>,
    authorization: Option<String>,
    redacted: bool,
}

#[derive(Debug, Deserialize)]
struct ProducerShas {
    app: String,
    cloudcli: String,
    harness: String,
}

#[derive(Debug, Deserialize)]
struct ComponentManifest {
    #[serde(rename = "schemaVersion")]
    schema_version: String,
    component: String,
    version: String,
    channel: EvidenceChannel,
    platform: String,
    architecture: String,
    source: String,
    sha256: String,
    capabilities: Vec<String>,
    #[serde(rename = "rollbackSlot")]
    rollback_slot: Value,
}

#[derive(Debug, Deserialize)]
struct CandidateRecord {
    #[serde(rename = "schemaVersion")]
    schema_version: String,
    #[serde(rename = "candidateId")]
    candidate_id: String,
    channel: EvidenceChannel,
    #[serde(rename = "createdAt")]
    created_at: String,
    #[serde(rename = "producerShas")]
    producer_shas: ProducerShas,
    components: Vec<ComponentManifest>,
}

#[derive(Debug, Deserialize)]
struct EvidenceEnvelope {
    evidence: EvidenceRecord,
    candidate: Option<CandidateRecord>,
    #[serde(rename = "rollbackReceipt")]
    rollback: Option<RollbackReceipt>,
}

fn non_empty(value: &str, field: &str) -> Result<(), String> {
    if value.trim().is_empty() { Err(format!("{field} must not be empty")) } else { Ok(()) }
}

fn timestamp(value: &str, field: &str) -> Result<(), String> {
    DateTime::parse_from_rfc3339(value)
        .map(|_| ())
        .map_err(|_| format!("{field} must be an RFC3339 timestamp"))
}

fn validate_environment(environment: &EvidenceEnvironment) -> Result<(), String> {
    non_empty(&environment.platform, "environment.platform")?;
    non_empty(&environment.architecture, "environment.architecture")
}

fn validate_rollback(receipt: &RollbackReceipt, candidate_id: &str, component: &str) -> Result<(), String> {
    if receipt.schema_version != CONTRACT_SCHEMA_VERSION {
        return Err("rollbackReceipt.schemaVersion must be desktop.contracts.v1".into());
    }
    non_empty(&receipt.receipt_id, "rollbackReceipt.receiptId")?;
    non_empty(&receipt.candidate_id, "rollbackReceipt.candidateId")?;
    non_empty(&receipt.component, "rollbackReceipt.component")?;
    non_empty(&receipt.from_version, "rollbackReceipt.fromVersion")?;
    non_empty(&receipt.to_version, "rollbackReceipt.toVersion")?;
    non_empty(&receipt.reason, "rollbackReceipt.reason")?;
    timestamp(&receipt.started_at, "rollbackReceipt.startedAt")?;
    timestamp(&receipt.completed_at, "rollbackReceipt.completedAt")?;
    if receipt.candidate_id != candidate_id {
        return Err("rollbackReceipt.candidateId does not match evidence.candidateId".into());
    }
    if receipt.component != component {
        return Err("rollbackReceipt.component does not match evidence.component".into());
    }
    Ok(())
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|character| character.is_ascii_hexdigit())
}

fn valid_candidate_id(value: &str) -> bool {
    value.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-'))
}

fn valid_component(value: &str) -> bool {
    matches!(value, "app" | "cloudcli" | "claude-code" | "codex" | "harness" | "node" | "python" | "git")
}

fn valid_platform(value: &str) -> bool {
    matches!(value, "macos" | "windows" | "linux")
}

fn valid_architecture(value: &str) -> bool {
    matches!(value, "arm64" | "x86_64" | "aarch64")
}

fn validate_candidate(candidate: &CandidateRecord, evidence: &EvidenceRecord) -> Result<(Option<String>, Option<EvidenceChannel>), String> {
    if candidate.schema_version != CONTRACT_SCHEMA_VERSION {
        return Err("candidate.schemaVersion must be desktop.contracts.v1".into());
    }
    non_empty(&candidate.candidate_id, "candidate.candidateId")?;
    if !valid_candidate_id(&candidate.candidate_id) {
        return Err("candidate.candidateId contains unsupported characters".into());
    }
    if candidate.candidate_id != evidence.candidate_id {
        return Err("candidate.candidateId does not match evidence.candidateId".into());
    }
    timestamp(&candidate.created_at, "candidate.createdAt")?;
    for (name, sha) in [
        ("candidate.producerShas.app", &candidate.producer_shas.app),
        ("candidate.producerShas.cloudcli", &candidate.producer_shas.cloudcli),
        ("candidate.producerShas.harness", &candidate.producer_shas.harness),
    ] {
        if sha.len() < 7 {
            return Err(format!("{name} must contain at least 7 characters"));
        }
    }
    if candidate.components.is_empty() {
        return Err("candidate.components must contain at least one manifest".into());
    }
    let mut version = None;
    let mut channel = Some(candidate.channel.clone());
    let mut matched_component = false;
    for manifest in &candidate.components {
        if manifest.schema_version != CONTRACT_SCHEMA_VERSION {
            return Err("candidate.components[].schemaVersion must be desktop.contracts.v1".into());
        }
        non_empty(&manifest.component, "candidate.components[].component")?;
        if !valid_component(&manifest.component) {
            return Err("candidate.components[].component is not a Contract-0 component".into());
        }
        non_empty(&manifest.version, "candidate.components[].version")?;
        non_empty(&manifest.platform, "candidate.components[].platform")?;
        if !valid_platform(&manifest.platform) {
            return Err("candidate.components[].platform is not a Contract-0 platform".into());
        }
        non_empty(&manifest.architecture, "candidate.components[].architecture")?;
        if !valid_architecture(&manifest.architecture) {
            return Err("candidate.components[].architecture is not a Contract-0 architecture".into());
        }
        non_empty(&manifest.source, "candidate.components[].source")?;
        match &manifest.rollback_slot {
            Value::Null => {}
            Value::String(rollback_slot) => {
                non_empty(rollback_slot, "candidate.components[].rollbackSlot")?;
            }
            _ => return Err("candidate.components[].rollbackSlot must be a string or null".into()),
        }
        if !valid_sha256(&manifest.sha256) {
            return Err("candidate.components[].sha256 must be a 64-character hexadecimal digest".into());
        }
        if manifest.component == evidence.component {
            matched_component = true;
            if manifest.channel != candidate.channel {
                return Err("candidate component channel does not match candidate.channel".into());
            }
            if manifest.platform != evidence.environment.platform {
                return Err("candidate component platform does not match evidence.environment.platform".into());
            }
            if manifest.architecture != evidence.environment.architecture {
                return Err("candidate component architecture does not match evidence.environment.architecture".into());
            }
            version = Some(manifest.version.clone());
            channel = Some(manifest.channel.clone());
        }
    }
    if !matched_component {
        return Err("candidate.components does not contain evidence.component".into());
    }
    Ok((version, channel))
}

/// Parse and validate a Contract-0 evidence record or an envelope containing
/// candidate, evidence, and an optional rollback receipt.
pub fn parse_acceptance_evidence(payload: &str) -> Result<AcceptanceEvidence, String> {
    let value: Value = serde_json::from_str(payload).map_err(|error| format!("invalid evidence JSON: {error}"))?;
    let (evidence, candidate, rollback) = if value.get("evidence").is_some() {
        let envelope: EvidenceEnvelope = serde_json::from_value(value)
            .map_err(|error| format!("invalid evidence envelope: {error}"))?;
        (envelope.evidence, envelope.candidate, envelope.rollback)
    } else {
        let evidence: EvidenceRecord = serde_json::from_value(value)
            .map_err(|error| format!("invalid evidence record: {error}"))?;
        (evidence, None, None)
    };

    if evidence.schema_version != CONTRACT_SCHEMA_VERSION {
        return Err("schemaVersion must be desktop.contracts.v1".into());
    }
    non_empty(&evidence.evidence_id, "evidenceId")?;
    non_empty(&evidence.candidate_id, "candidateId")?;
    non_empty(&evidence.component, "component")?;
    validate_environment(&evidence.environment)?;
    timestamp(&evidence.observed_at, "observedAt")?;
    non_empty(&evidence.action, "action")?;
    if evidence.references.is_empty() {
        return Err("references must contain at least one reference".into());
    }
    for reference in &evidence.references {
        non_empty(reference, "references[]")?;
    }
    if let Some(health_receipt) = &evidence.health_receipt {
        non_empty(health_receipt, "healthReceipt")?;
    }
    if let Some(rollback_receipt) = &evidence.rollback_receipt {
        non_empty(rollback_receipt, "rollbackReceipt")?;
    }
    if !evidence.redacted {
        return Err("redacted must be true for desktop acceptance evidence".into());
    }

    let (version, channel) = match candidate.as_ref() {
        Some(candidate) => validate_candidate(candidate, &evidence)?,
        None => (None, None),
    };
    if let Some(receipt) = rollback.as_ref() {
        validate_rollback(receipt, &evidence.candidate_id, &evidence.component)?;
    }

    Ok(AcceptanceEvidence {
        schema_version: evidence.schema_version,
        evidence_id: evidence.evidence_id,
        candidate_id: evidence.candidate_id,
        component: evidence.component,
        version,
        channel,
        environment: evidence.environment,
        base_sha: evidence.base_sha,
        target_sha: evidence.target_sha,
        observed_at: evidence.observed_at,
        action: evidence.action,
        result: evidence.result,
        health_receipt: evidence.health_receipt,
        rollback_receipt: evidence.rollback_receipt,
        rollback,
        references: evidence.references,
        authorization: evidence.authorization,
        redacted: evidence.redacted,
    })
}

/// Tauri read-only entry point. It accepts Contract-0 JSON and never writes or
/// mutates installation, service, or delivery state.
#[tauri::command]
pub fn read_acceptance_evidence(payload: String) -> Result<AcceptanceEvidence, String> {
    parse_acceptance_evidence(&payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_envelope() -> &'static str {
        r#"{
          "candidate":{"schemaVersion":"desktop.contracts.v1","candidateId":"preview-001","channel":"preview","createdAt":"2026-11-27T15:00:00Z","producerShas":{"app":"472e074","cloudcli":"829dbee","harness":"3ba7cdf"},"components":[{"schemaVersion":"desktop.contracts.v1","component":"cloudcli","version":"1.37.8.2","channel":"preview","platform":"macos","architecture":"arm64","source":"https://example.invalid/cloudcli","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","capabilities":["health"],"rollbackSlot":"cloudcli.previous"}]},
          "evidence":{"schemaVersion":"desktop.contracts.v1","evidenceId":"ev-001","candidateId":"preview-001","component":"cloudcli","environment":{"platform":"macos","architecture":"arm64"},"observedAt":"2026-11-27T15:05:00Z","action":"manifest-structural-validation","result":"PASS","healthReceipt":"artifact://health/ev-001","rollbackReceipt":null,"references":["artifact://logs/ev-001"],"redacted":true},
          "rollbackReceipt":null
        }"#
    }

    #[test]
    fn parses_contract_evidence_and_derives_manifest_fields() {
        let evidence = parse_acceptance_evidence(valid_envelope()).expect("valid evidence");
        assert_eq!(evidence.candidate_id, "preview-001");
        assert_eq!(evidence.component, "cloudcli");
        assert_eq!(evidence.version.as_deref(), Some("1.37.8.2"));
        assert_eq!(evidence.channel, Some(EvidenceChannel::Preview));
        assert_eq!(evidence.result, EvidenceResult::Pass);
        assert!(evidence.redacted);
    }

    #[test]
    fn accepts_a_null_rollback_slot() {
        let payload = valid_envelope().replace("\"rollbackSlot\":\"cloudcli.previous\"", "\"rollbackSlot\":null");
        parse_acceptance_evidence(&payload).expect("null rollback slot is valid");
    }

    #[test]
    fn accepts_standalone_evidence_without_manifest_fields() {
        let payload = r#"{"schemaVersion":"desktop.contracts.v1","evidenceId":"ev-002","candidateId":"stable-001","component":"app","environment":{"platform":"linux","architecture":"x86_64"},"observedAt":"2026-11-27T15:05:00Z","action":"core-acceptance","result":"NOT_RUN","references":["artifact://logs/ev-002"],"redacted":true}"#;
        let evidence = parse_acceptance_evidence(payload).expect("valid record");
        assert_eq!(evidence.version, None);
        assert_eq!(evidence.channel, None);
    }

    #[test]
    fn rejects_unredacted_evidence() {
        let error = parse_acceptance_evidence(&valid_envelope().replace("\"redacted\":true", "\"redacted\":false"))
            .expect_err("unredacted evidence must fail");
        assert!(error.contains("redacted must be true"));
    }

    #[test]
    fn rejects_candidate_mismatch() {
        let payload = valid_envelope().replace("\"candidateId\":\"preview-001\"", "\"candidateId\":\"other-001\"");
        let error = parse_acceptance_evidence(&payload).expect_err("candidate mismatch must fail");
        assert!(error.contains("candidateId"));
    }

    #[test]
    fn rejects_rollback_candidate_mismatch() {
        let payload = r#"{
          "candidate":{"schemaVersion":"desktop.contracts.v1","candidateId":"preview-001","channel":"preview","createdAt":"2026-11-27T15:00:00Z","producerShas":{"app":"472e074","cloudcli":"829dbee","harness":"3ba7cdf"},"components":[{"schemaVersion":"desktop.contracts.v1","component":"cloudcli","version":"1.37.8.2","channel":"preview","platform":"macos","architecture":"arm64","source":"https://example.invalid/cloudcli","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","capabilities":["health"],"rollbackSlot":"cloudcli.previous"}]},
          "evidence":{"schemaVersion":"desktop.contracts.v1","evidenceId":"ev-001","candidateId":"preview-001","component":"cloudcli","environment":{"platform":"macos","architecture":"arm64"},"observedAt":"2026-11-27T15:05:00Z","action":"manifest-structural-validation","result":"PASS","rollbackReceipt":"artifact://rollback/rb-1","references":["artifact://logs/ev-001"],"redacted":true},
          "rollbackReceipt":{"schemaVersion":"desktop.contracts.v1","receiptId":"rb-1","candidateId":"other-001","component":"cloudcli","fromVersion":"1","toVersion":"2","reason":"health-check-failed","result":"PASS","startedAt":"2026-11-27T15:10:00Z","completedAt":"2026-11-27T15:10:04Z"}
        }"#;
        let error = parse_acceptance_evidence(payload).expect_err("rollback mismatch must fail");
        assert!(error.contains("rollbackReceipt.candidateId"));
    }
}