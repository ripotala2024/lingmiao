//! Read-only consumer for Harness dev-ship/v2 delivery receipts.
//!
//! The APP displays candidate/evidence/rollback facts supplied by Harness. It
//! does not create, approve, mutate, or persist delivery state.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

const CONTRACT_VERSION: &str = "dev-ship/v2";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryReceipt {
    contract_version: String,
    candidate: DeliveryCandidate,
    #[serde(default)]
    evidence_refs: Vec<String>,
    rollback: Option<RollbackReceipt>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryCandidate {
    candidate_id: String,
    candidate_sha: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RollbackReceipt {
    pub status: String,
    pub evidence_ref: Option<String>,
    pub candidate_sha: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryReceiptSummary {
    pub contract_version: String,
    pub candidate_id: String,
    pub candidate_sha: String,
    pub evidence_refs: Vec<String>,
    pub rollback: Option<RollbackReceipt>,
}

fn is_sha(value: &str) -> bool {
    (value.len() == 40 || value.len() == 64)
        && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_receipt(receipt: DeliveryReceipt) -> Result<DeliveryReceiptSummary, String> {
    if receipt.contract_version != CONTRACT_VERSION {
        return Err("unsupportedContractVersion".to_string());
    }
    if !is_digest(&receipt.candidate.candidate_id) {
        return Err("invalidCandidateId".to_string());
    }
    if !is_sha(&receipt.candidate.candidate_sha) {
        return Err("invalidCandidateSha".to_string());
    }
    let mut evidence_refs = Vec::with_capacity(receipt.evidence_refs.len());
    let mut unique_refs = HashSet::new();
    for evidence_ref in receipt.evidence_refs {
        let evidence_ref = evidence_ref.trim();
        if evidence_ref.is_empty() || !unique_refs.insert(evidence_ref.to_string()) {
            return Err("invalidEvidenceRefs".to_string());
        }
        evidence_refs.push(evidence_ref.to_string());
    }

    let rollback = receipt.rollback.map(|rollback| {
        if ![
            "NOT_REQUESTED",
            "REQUESTED",
            "PENDING",
            "APPLIED",
            "VERIFIED",
            "FAILED",
        ]
        .contains(&rollback.status.as_str())
        {
            return Err("invalidRollbackStatus".to_string());
        }
        if matches!(rollback.status.as_str(), "APPLIED" | "VERIFIED")
            && rollback
                .evidence_ref
                .as_deref()
                .map_or(true, str::is_empty)
        {
            return Err("rollbackEvidenceRequired".to_string());
        }
        if let Some(candidate_sha) = rollback.candidate_sha.as_deref() {
            if candidate_sha != receipt.candidate.candidate_sha {
                return Err("rollbackCandidateMismatch".to_string());
            }
        }
        Ok(rollback)
    }).transpose()?;

    Ok(DeliveryReceiptSummary {
        contract_version: receipt.contract_version,
        candidate_id: receipt.candidate.candidate_id,
        candidate_sha: receipt.candidate.candidate_sha,
        evidence_refs,
        rollback,
    })
}

#[tauri::command]
pub fn summarize_delivery_receipt(receipt: Value) -> Result<DeliveryReceiptSummary, String> {
    let receipt: DeliveryReceipt =
        serde_json::from_value(receipt).map_err(|_| "invalidDeliveryReceipt".to_string())?;
    validate_receipt(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn candidate() -> Value {
        json!({
            "candidateId": "a".repeat(64),
            "candidateSha": "b".repeat(40)
        })
    }

    #[test]
    fn consumes_candidate_evidence_and_rollback_fields() {
        let receipt = json!({
            "contractVersion": CONTRACT_VERSION,
            "candidate": candidate(),
            "evidenceRefs": ["evidence://component-registry"],
            "rollback": {
                "status": "VERIFIED",
                "evidenceRef": "evidence://rollback",
                "candidateSha": "b".repeat(40)
            }
        });
        let summary = summarize_delivery_receipt(receipt).unwrap();
        assert_eq!(summary.candidate_id, "a".repeat(64));
        assert_eq!(summary.evidence_refs, vec!["evidence://component-registry"]);
        assert_eq!(summary.rollback.unwrap().status, "VERIFIED");
    }

    #[test]
    fn rejects_mismatched_rollback_candidate() {
        let receipt = json!({
            "contractVersion": CONTRACT_VERSION,
            "candidate": candidate(),
            "rollback": {
                "status": "VERIFIED",
                "evidenceRef": "evidence://rollback",
                "candidateSha": "c".repeat(40)
            }
        });
        assert_eq!(
            summarize_delivery_receipt(receipt),
            Err("rollbackCandidateMismatch".to_string())
        );
    }

    #[test]
    fn rejects_missing_rollback_evidence() {
        let receipt = json!({
            "contractVersion": CONTRACT_VERSION,
            "candidate": candidate(),
            "rollback": {"status": "APPLIED"}
        });
        assert_eq!(
            summarize_delivery_receipt(receipt),
            Err("rollbackEvidenceRequired".to_string())
        );
    }
}
