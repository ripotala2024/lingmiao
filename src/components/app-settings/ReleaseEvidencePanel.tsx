import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../i18n";
import s from "../../styles";

type Host = {
  host: string; scopeKind: string; scopeId: string; revision: string; observedAt: string;
  currentVersion: string; availableVersion: string | null; channel: string; loadedState: string;
  verificationStatus: string; eventStatus: string; eventObservation: string;
  capabilities: Record<string, string>; updateOwner: string; updateStatus: string;
  restartRequired: boolean; rollbackStatus: string; digestMatched: boolean; candidateMatched: boolean;
};
type Plan = {
  action: string; channel: string; component: string; currentVersion: string | null;
  candidateVersion: string | null; metadataPresent: boolean; runtime: string | null;
  platform: string | null; arch: string | null; nodeAbi: string | null;
};

export function ReleaseEvidencePanel() {
  const { t } = useI18n();
  const k = (key: string) => t("environment.evidence." + key);
  const [kind, setKind] = useState<"host" | "plan">("host");
  const [payload, setPayload] = useState("");
  const [candidate, setCandidate] = useState("");
  const [channel, setChannel] = useState("stable");
  const [component, setComponent] = useState("cloudcli-package");
  const [result, setResult] = useState<{ host: Host } | { plan: Plan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const seq = useRef(0);
  const invalidate = () => {
    seq.current++;
    setResult(null); setBusy(false); setError(false);
  };
  const inspect = async () => {
    const id = ++seq.current;
    setBusy(true); setError(false); setResult(null);
    try {
      const next = kind === "host"
        ? { host: await invoke<Host>("inspect_harness_observation", { payload, candidate: candidate.trim() || null }) }
        : { plan: await invoke<Plan>("inspect_cloudcli_release_plan", { payload, channel, component }) };
      if (id !== seq.current) return;
      setResult(next);
      setPayload("");
    } catch {
      if (id === seq.current) setError(true);
    } finally {
      if (id === seq.current) setBusy(false);
    }
  };
  const row = (label: string, value: string | null) =>
    <div key={label} style={{ overflowWrap: "anywhere" }}><strong>{k(label)}: </strong>{value || "—"}</div>;
  return <section style={{ display: "grid", gap: 8, borderTop: "1px solid var(--border-dim)", paddingTop: 12 }}>
    <h3 style={{ margin: 0 }}>{k("title")}</h3>
    <p style={s.hooksPanelHint}>{k("hint")}</p>
    <label>{k("kind")}
      <select value={kind} onChange={(e) => { invalidate(); setPayload(""); setKind(e.target.value === "plan" ? "plan" : "host"); }}>
        <option value="host">{k("host")}</option><option value="plan">{k("plan")}</option>
      </select>
    </label>
    {kind === "host" ? <label>{k("candidate")}
      <input value={candidate} maxLength={64} onChange={(e) => { invalidate(); setCandidate(e.target.value); }} style={{ width: "100%" }} />
    </label> : <>
      <label>{k("channel")} <select value={channel} onChange={(e) => { invalidate(); setChannel(e.target.value); }}>
        <option value="stable">Stable</option><option value="preview">Preview</option>
      </select></label>
      <label>{k("component")} <select value={component} onChange={(e) => { invalidate(); setComponent(e.target.value); }}>
        <option value="cloudcli-package">cloudcli-package</option><option value="cloudcli-server">cloudcli-server</option>
      </select></label>
      <p style={s.hooksPanelHint}>{k("dryRunHint")}</p>
      <code style={{ userSelect: "text", whiteSpace: "pre-wrap" }}>cloudcli update --dry-run --channel {channel} --component {component}</code>
    </>}
    <label>{k("payload")}<textarea rows={6} value={payload} maxLength={256 * 1024}
      style={{ width: "100%", fontFamily: "var(--font-mono)" }}
      onChange={(e) => { invalidate(); setPayload(e.target.value); }} /></label>
    <div style={{ display: "flex", gap: 6 }}>
      <button type="button" style={s.modalSaveBtn} disabled={busy || !payload.trim()} onClick={() => void inspect()}>{k("inspect")}</button>
      <button type="button" style={s.modalCancelBtn} onClick={() => { invalidate(); setPayload(""); }}>{k("clear")}</button>
    </div>
    {error && <p role="alert">{k(kind === "host" ? "invalidObservation" : "invalidPlan")}</p>}
    {result && <div style={{ display: "grid", gap: 6, padding: 10, border: "1px solid var(--border-dim)", borderRadius: 6 }}>
      <strong>{k("result")}</strong>
      {"host" in result ? <>
        {row("host", result.host.host)}
        {row("scope", result.host.scopeKind + " / " + result.host.scopeId)}
        {row("revision", result.host.revision)}
        {row("observed", result.host.observedAt)}
        {row("current", result.host.currentVersion)}
        {row("available", result.host.availableVersion)}
        {row("channel", result.host.channel)}
        {row("loaded", result.host.loadedState)}
        {row("verification", result.host.verificationStatus)}
        {row("event", result.host.eventObservation + " / " + result.host.eventStatus)}
        {row("capabilities", Object.entries(result.host.capabilities).map(([key, value]) => key + ": " + value).join(" · "))}
        {row("update", result.host.updateOwner + " / " + result.host.updateStatus)}
        {row("restart", String(result.host.restartRequired))}
        {row("rollback", result.host.rollbackStatus)}
        {row("digest", k(result.host.digestMatched ? "digestMatch" : "digestAbsent"))}
        <span>{k(result.host.candidateMatched ? "candidateMatch" : "candidateAbsent")}</span>
      </> : <>
        {row("channel", result.plan.channel)}
        {row("component", result.plan.component)}
        {row("action", result.plan.action)}
        {row("current", result.plan.currentVersion)}
        {row("available", result.plan.candidateVersion)}
        {row("platform", [result.plan.platform, result.plan.arch, result.plan.runtime, result.plan.nodeAbi].filter(Boolean).join(" / "))}
        {row("metadata", k(result.plan.metadataPresent ? "metadataPresent" : "metadataMissing"))}
      </>}
      <p style={s.hooksPanelHint}>{k("liveUnverified")}</p>
    </div>}
    <p style={s.hooksPanelHint}>{k("blocked")}</p>
  </section>;
}
