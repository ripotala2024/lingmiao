//! Read-only consumer of CloudCLI's current CLI dry-run output.
//! Unknown or older installed CLIs are never invoked by this adapter.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Action { Update, UpToDate, NoCandidate }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    channel: String,
    component: String,
    version: String,
    installable: bool,
    artifact_url: Option<String>,
    sha256: Option<String>,
    manifest_url: Option<String>,
    runtime: Option<String>,
    platform: Option<String>,
    arch: Option<String>,
    requires: Option<std::collections::BTreeMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    action: Action,
    channel: String,
    component: String,
    current_version: Option<String>,
    candidate: Option<Candidate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleasePlanView {
    action: Action,
    channel: String,
    component: String,
    current_version: Option<String>,
    candidate_version: Option<String>,
    metadata_present: bool,
    runtime: Option<String>,
    platform: Option<String>,
    arch: Option<String>,
    node_abi: Option<String>,
}

fn version(s: &str) -> Option<[u64; 4]> {
    let parts: Vec<_> = s.split('.').collect();
    if !matches!(parts.len(), 3 | 4) { return None; }
    let mut out = [0; 4];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) { return None; }
        out[i] = part.parse().ok()?;
    }
    Some(out)
}

fn artifact_url(value: Option<&str>) -> bool {
    value.and_then(|v| tauri::Url::parse(v).ok()).is_some_and(|u|
        u.scheme() == "https" && u.host_str().is_some()
        && u.username().is_empty() && u.password().is_none() && u.fragment().is_none())
}

fn inspect(payload: &str, channel: &str, component: &str) -> Option<ReleasePlanView> {
    if payload.len() > 128 * 1024 || !matches!(channel, "stable" | "preview")
        || !matches!(component, "cloudcli-package" | "cloudcli-server") { return None; }
    let plan: Plan = serde_json::from_str(payload).ok()?;
    if plan.channel != channel || plan.component != component { return None; }
    let current = match &plan.current_version {
        Some(v) => Some(version(v)?),
        None => None,
    };
    if (plan.action == Action::Update) != plan.candidate.is_some() { return None; }
    if plan.action == Action::UpToDate && current.is_none() { return None; }
    let mut view = ReleasePlanView {
        action: plan.action, channel: plan.channel, component: plan.component,
        current_version: plan.current_version, candidate_version: None, metadata_present: false,
        runtime: None, platform: None, arch: None, node_abi: None,
    };
    if let Some(candidate) = plan.candidate {
        if candidate.channel != channel || candidate.component != component { return None; }
        let next = version(&candidate.version)?;
        if current.is_some_and(|v| next <= v) { return None; }
        let digest_present = candidate.sha256.as_deref().is_some_and(|s|
            s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) && s.bytes().any(|b| b != b'0'));
        let abi = candidate.requires.as_ref().and_then(|r| r.get("nodeAbi")).cloned();
        // This is structural metadata presence only, not a compatibility,
        // trusted source, artifact integrity, or activation decision.
        view.metadata_present = candidate.installable && digest_present && artifact_url(candidate.artifact_url.as_deref())
            && (component != "cloudcli-server" || (artifact_url(candidate.manifest_url.as_deref())
                && candidate.runtime.as_deref() == Some("node")
                && candidate.platform.as_deref().is_some_and(|s| matches!(s, "mac" | "win" | "linux"))
                && candidate.arch.as_deref().is_some_and(|s| matches!(s, "arm64" | "x64"))
                && abi.as_deref().is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))));
        view.candidate_version = Some(candidate.version);
        view.runtime = candidate.runtime;
        view.platform = candidate.platform;
        view.arch = candidate.arch;
        view.node_abi = abi;
    }
    Some(view)
}

#[tauri::command]
pub fn inspect_cloudcli_release_plan(payload: String, channel: String, component: String) -> Result<ReleasePlanView, String> {
    inspect(&payload, &channel, &component).ok_or_else(|| "environment.evidence.invalidPlan".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> serde_json::Value {
        serde_json::json!({
            "action":"update", "channel":"preview", "component":"cloudcli-server",
            "currentVersion":"1.37.8.2", "candidate":{
                "channel":"preview", "component":"cloudcli-server", "version":"1.37.8.10",
                "installable":true, "artifactUrl":"https://example.invalid/a.tar.gz",
                "manifestUrl":"https://example.invalid/manifest.json",
                "sha256":"a".repeat(64), "runtime":"node", "platform":"mac", "arch":"arm64",
                "requires":{"nodeAbi":"127"}
            }
        })
    }
    #[test]
    fn reads_four_segment_version_without_claiming_verified_installability() {
        let p = plan();
        let view = inspect(&p.to_string(), "preview", "cloudcli-server").unwrap();
        assert_eq!(view.candidate_version.as_deref(), Some("1.37.8.10"));
        assert!(view.metadata_present);
        assert_eq!(view.node_abi.as_deref(), Some("127"));
    }
    #[test]
    fn rejects_wrong_channel_and_downgrade() {
        let mut p = plan();
        assert!(inspect(&p.to_string(), "stable", "cloudcli-server").is_none());
        p["candidate"]["version"] = serde_json::json!("1.37.8.1");
        assert!(inspect(&p.to_string(), "preview", "cloudcli-server").is_none());
    }
    #[test]
    fn incomplete_metadata_cannot_be_reported_as_present() {
        let mut p = plan();
        p["candidate"]["sha256"] = serde_json::json!("0".repeat(64));
        assert!(!inspect(&p.to_string(), "preview", "cloudcli-server").unwrap().metadata_present);
        p["candidate"]["sha256"] = serde_json::json!("a".repeat(64));
        p["candidate"]["artifactUrl"] = serde_json::json!("https://user:secret@example.invalid/a");
        assert!(!inspect(&p.to_string(), "preview", "cloudcli-server").unwrap().metadata_present);
    }
}
