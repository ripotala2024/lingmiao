import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useI18n } from "../../i18n";
import s from "../../styles";

type Prepared = {
  state: "prepared-only"; unpackedBytes: number; entries: number; preparedAt: string;
  node: { status: string; version?: string | null; abi?: string | null; executable?: string | null };
};
type Smoke = {
  result: "PASS" | "FAIL" | "BLOCKED"; observedAt: string;
  nativeModules: string; health: string; protectedApi: string; cleanup: string;
  node: { status: string; version?: string | null; abi?: string | null };
  reason?: string | null;
};
type CandidateRef = { id: string; sha256: string; sourceCommit: string; version: string; smokeAt: string };
type Selection = { state: "selected-only"; channel: string; operationId: string; action: string;
  current: CandidateRef; previous?: CandidateRef | null; selectedAt: string };
type Staged = {
  id: string; state: string; channel: string; version: string; platform: string; arch: string;
  nodeVersion: string; nodeAbi: string; sourceCommit: string; sha256: string; bytes: number; stagedAt: string;
  prepared?: Prepared | null;
  smoke?: Smoke | null;
};

export function RuntimeStagingPanel() {
  const { t } = useI18n();
  const k = (key: string) => t("runtime.staging." + key);
  const [archive, setArchive] = useState("");
  const [digest, setDigest] = useState("");
  const [version, setVersion] = useState("");
  const [revision, setRevision] = useState("");
  const [channel, setChannel] = useState("stable");
  const [confirmed, setConfirmed] = useState(false);
  const [rows, setRows] = useState<Staged[]>([]);
  const [selections, setSelections] = useState<Selection[]>([]);
  const [selectionReady, setSelectionReady] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [selectionApproval, setSelectionApproval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [smokeAvailable, setSmokeAvailable] = useState(false);
  const [smokeApproval, setSmokeApproval] = useState<string | null>(null);
  const [smoking, setSmoking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const sequence = useRef(0);
  const valid = !!archive && /^[a-fA-F0-9]{64}$/.test(digest.trim()) &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision.trim()) &&
    /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version.trim()) && confirmed;

  const refresh = useCallback(async () => {
    const epoch = ++sequence.current;
    setSelectionReady(false);
    setSelectionApproval(null);
    try {
      const next = await invoke<Staged[]>("list_staged_cloudcli_bundles");
      if (!Array.isArray(next) || next.some((r) => r?.state !== "staged-only" || !r.id)) throw new Error();
      if (sequence.current === epoch) setRows(next);
    } catch {
      if (sequence.current === epoch) { setRows([]); setError("runtime.staging.invalidList"); }
    }
    try {
      const next = await invoke<Selection[]>("cloudcli_candidate_selections");
      if (!Array.isArray(next) || next.some((r) => r?.state !== "selected-only" || !r.operationId ||
        !r.current?.id || !["stable", "preview"].includes(r.channel))) throw new Error();
      if (sequence.current === epoch) { setSelections(next); setSelectionReady(true); setSelectionError(false); }
    } catch {
      if (sequence.current === epoch) { setSelections([]); setSelectionReady(false); setSelectionError(true); }
    }
  }, []);
  useEffect(() => {
    const sequenceRef = sequence;
    void refresh();
    let active = true;
    void invoke<boolean>("cloudcli_candidate_smoke_available")
      .then((available) => { if (active) setSmokeAvailable(available === true); })
      .catch(() => { if (active) setSmokeAvailable(false); });
    return () => { active = false; sequenceRef.current++; };
  }, [refresh]);
  const choose = async () => {
    try {
      const file = await open({ multiple: false, directory: false, filters: [{ name: "CloudCLI bundle", extensions: ["gz"] }] });
      if (typeof file === "string") { setArchive(file); setConfirmed(false); setError(""); }
    } catch { setError("runtime.staging.failed"); }
  };
  const stage = async () => {
    if (!valid || pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try {
      await invoke<Staged>("stage_cloudcli_bundle", { request: {
        archivePath: archive, expectedSha256: digest.trim(), expectedVersion: version.trim(),
        expectedRevision: revision.trim(), channel,
      } });
      setConfirmed(false);
      setArchive("");
      await refresh();
    } catch (cause) {
      const message = String(cause);
      setError(message.startsWith("runtime.") ? message : "runtime.staging.failed");
    } finally { pending.current = false; setBusy(false); }
  };
  const prepare = async (row: Staged) => {
    if (pending.current || row.prepared) return;
    pending.current = true; setPreparing(row.id); setBusy(true); setError("");
    try {
      await invoke<Prepared>("prepare_cloudcli_bundle", { id: row.id, expectedSha256: row.sha256 });
      await refresh();
    } catch (cause) {
      const message = String(cause);
      setError(message.startsWith("runtime.") ? message : "runtime.staging.prepareFailed");
    } finally { pending.current = false; setBusy(false); setPreparing(null); }
  };
  const smoke = async (row: Staged) => {
    if (pending.current || !smokeAvailable || !row.prepared || smokeApproval !== row.id) return;
    pending.current = true; setSmoking(row.id); setBusy(true); setError(""); setSmokeApproval(null);
    try {
      await invoke<Smoke>("smoke_cloudcli_bundle", { id: row.id, expectedSha256: row.sha256, approved: true });
      await refresh();
    } catch (cause) {
      const message = String(cause);
      setError(message.startsWith("runtime.") ? message : "runtime.smoke.failed");
    } finally { pending.current = false; setBusy(false); setSmoking(null); }
  };
  const changeSelection = async (row: Staged, rollback: boolean) => {
    const slot = selections.find((item) => item.channel === row.channel);
    const key = (rollback ? "rollback:" : "select:") + row.id + ":" + row.sha256 + ":" + (slot?.operationId || "none");
    if (pending.current || !smokeAvailable || !selectionReady || !row.prepared || selectionApproval !== key) return;
    if (rollback && (!slot || slot.previous?.id !== row.id || slot.previous.sha256 !== row.sha256)) return;
    pending.current = true; setBusy(true); setError(""); setSelectionApproval(null);
    try {
      if (rollback && slot) {
        await invoke<Selection>("rollback_cloudcli_candidate", { channel: row.channel,
          expectedOperationId: slot.operationId, expectedId: row.id, expectedSha256: row.sha256, approved: true });
      } else {
        await invoke<Selection>("select_cloudcli_candidate", { id: row.id, expectedSha256: row.sha256,
          channel: row.channel, expectedOperationId: slot?.operationId || null, approved: true });
      }
      await refresh();
    } catch (cause) {
      const message = String(cause);
      setError(message.startsWith("runtime.") ? message : "runtime.selection.failed");
      await refresh();
    } finally { pending.current = false; setBusy(false); }
  };
  const selectionKey = (row: Staged, rollback: boolean) => (rollback ? "rollback:" : "select:") + row.id +
    ":" + row.sha256 + ":" + (selections.find((item) => item.channel === row.channel)?.operationId || "none");
  return <section style={{ display: "grid", gap: 8, borderTop: "1px solid var(--border-dim)", paddingTop: 12 }}>
    <h3 style={{ margin: 0 }}>{k("title")}</h3>
    <p style={s.hooksPanelHint}>{k("hint")}</p>
    <button type="button" style={s.modalCancelBtn} disabled={busy} onClick={() => void choose()}>{k("choose")}</button>
    <div style={{ overflowWrap: "anywhere" }}>{archive || k("none")}</div>
    <label>{k("version")}<input style={{ width: "100%" }} value={version} disabled={busy} maxLength={48} onChange={(e) => { setVersion(e.target.value); setConfirmed(false); }} /></label>
    <label>{k("revision")}<input style={{ width: "100%" }} value={revision} disabled={busy} maxLength={64} onChange={(e) => { setRevision(e.target.value); setConfirmed(false); }} /></label>
    <label>{k("digest")}<input style={{ width: "100%" }} value={digest} disabled={busy} maxLength={64} onChange={(e) => { setDigest(e.target.value); setConfirmed(false); }} /></label>
    <label>{k("channel")} <select value={channel} disabled={busy} onChange={(e) => { setChannel(e.target.value); setConfirmed(false); }}>
      <option value="stable">Stable</option><option value="preview">Preview</option>
    </select></label>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked)} /> {k("confirm")}</label>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button type="button" style={s.modalSaveBtn} disabled={busy || !valid} onClick={() => void stage()}>{k(busy ? "busy" : "stage")}</button>
      <button type="button" style={s.modalCancelBtn} disabled={busy} onClick={() => { setError(""); void refresh(); }}>{k("refresh")}</button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    <section style={{ display: "grid", gap: 6 }}>
      <h4 style={{ margin: 0 }}>{t("runtime.selection.title")}</h4>
      <p style={s.hooksPanelHint}>{t("runtime.selection.hint")}</p>
      {selectionError && <p role="alert">{t("runtime.selection.failed")}</p>}
      {["stable", "preview"].map((ch) => {
        const slot = selections.find((item) => item.channel === ch);
        return <div key={ch} style={{ border: "1px solid var(--border-dim)", padding: 8, borderRadius: 6 }}>
          <strong>{ch === "stable" ? "Stable" : "Preview"}</strong>
          <div>{t("runtime.selection.current")}: {slot?.current.version || "—"}</div>
          <div>{t("runtime.selection.previous")}: {slot?.previous?.version || "—"}</div>
          {slot && <div style={s.hooksPanelHint}>{slot.selectedAt} · {slot.operationId}</div>}
        </div>;
      })}
    </section>
    {rows.length === 0 && <p style={s.hooksPanelHint}>{k("empty")}</p>}
    {rows.map((r) => <div key={r.id} style={{ border: "1px solid var(--border-dim)", borderRadius: 6, padding: 10, overflowWrap: "anywhere" }}>
      <strong>{r.version} · {r.channel} · {r.platform}/{r.arch}</strong>
      <p>{k("staged")}</p>
      <div>{k("location")}: {r.id}</div>
      <div>{k("abi")}: {r.nodeAbi} ({r.nodeVersion})</div>
      <div>{k("source")}: {r.sourceCommit}</div>
      <div>{k("sha")}: {r.sha256}</div>
      <div>{k("size")}: {r.bytes.toLocaleString()}</div>
      <div>{k("observed")}: {r.stagedAt}</div>
      {r.prepared ? <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
        <strong>{k("prepared")}</strong>
        <div>{k("unpacked")}: {r.prepared.unpackedBytes.toLocaleString()} bytes / {r.prepared.entries}</div>
        <div>{k("nodeStatus")}: {k("node." + (["abi-match", "missing", "mismatch", "unknown"].includes(r.prepared.node.status) ? r.prepared.node.status : "unknown"))}</div>
        <div>{r.prepared.node.version || "—"} / ABI {r.prepared.node.abi || "—"}</div>
        <div style={s.hooksPanelHint}>{r.prepared.node.executable || "—"}</div>
        <div>{k("observed")}: {r.prepared.preparedAt}</div>
        <p style={s.hooksPanelHint}>{t(smokeAvailable ? "runtime.smoke.warning" : "runtime.smoke.disabled")}</p>
        {smokeAvailable && <>
          <label><input type="checkbox" disabled={busy} checked={smokeApproval === r.id}
            onChange={(e) => setSmokeApproval(e.target.checked ? r.id : null)} /> {t("runtime.smoke.confirm")}</label>
          <button type="button" style={s.modalCancelBtn} disabled={busy || smokeApproval !== r.id}
            onClick={() => void smoke(r)}>{t(smoking === r.id ? "runtime.smoke.running" : "runtime.smoke.run")}</button>
        </>}
        {smokeAvailable && selectionReady && selections.find((slot) => slot.channel === r.channel)?.current.id !== r.id && (() => {
          const slot = selections.find((item) => item.channel === r.channel);
          const rollback = slot?.previous?.id === r.id && slot.previous.sha256 === r.sha256;
          const key = selectionKey(r, rollback);
          return <div style={{ display: "grid", gap: 4 }}>
            <label><input type="checkbox" disabled={busy} checked={selectionApproval === key}
              onChange={(e) => setSelectionApproval(e.target.checked ? key : null)} /> {t("runtime.selection.confirm")}</label>
            <button type="button" style={s.modalCancelBtn} disabled={busy || selectionApproval !== key}
              onClick={() => void changeSelection(r, rollback)}>{t(rollback ? "runtime.selection.rollback" : "runtime.selection.select")}</button>
          </div>;
        })()}
        {r.smoke && <div style={{ display: "grid", gap: 4, borderTop: "1px solid var(--border-dim)", paddingTop: 8 }}>
          <strong>{t("runtime.smoke.receipt")}: {r.smoke.result}</strong>
          <div>{t("runtime.smoke.native")}: {r.smoke.nativeModules}</div>
          <div>{t("runtime.smoke.health")}: {r.smoke.health}</div>
          <div>{t("runtime.smoke.protected")}: {r.smoke.protectedApi}</div>
          <div>{t("runtime.smoke.cleanup")}: {r.smoke.cleanup}</div>
          <div>{k("observed")}: {r.smoke.observedAt}</div>
          {r.smoke.reason && <p role="status">{t(r.smoke.reason)}</p>}
        </div>}
      </div> : <>
        <p style={s.hooksPanelHint}>{k("prepareHint")}</p>
        <button type="button" style={s.modalCancelBtn} disabled={busy}
          onClick={() => void prepare(r)}>{k(preparing === r.id ? "preparing" : "prepare")}</button>
      </>}
    </div>)}
    <p style={s.hooksPanelHint}>{k("notActive")}</p>
  </section>;
}
