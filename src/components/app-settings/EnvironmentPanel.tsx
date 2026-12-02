import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "../../i18n";
import { CLOUDCLI_ENABLED } from "../../featureFlags";
import type { NavKey } from "./types";
import type { StartupContext } from "../../cloudcliStartup";
import { CLOUDCLI_RESCAN_EVENT } from "../../cloudcliStartup";
import { ReleaseEvidencePanel } from "./ReleaseEvidencePanel";
import { RuntimeStagingPanel } from "./RuntimeStagingPanel";
import s from "../../styles";

type ComponentProbe = {
  id: string; displayName: string; state: "detected" | "missing" | "unknown";
  source: string; version: string | null; executablePath: string | null;
  compatibility: "unknown" | "unverified" | "compatible" | "incompatible";
};
type Registry = {
  schemaVersion: number; platform: string; architecture: string;
  generatedAt: string; components: ComponentProbe[];
};

const HOST_DOC = "https://github.com/ripotala2024/lingmiao-marketplace/blob/main/plugins/lingmiao-ai-bridge/protocols/host-adapters.md";
const SETUP_DOC = "https://github.com/ripotala2024/lingmiao-marketplace";
const CLOUDCLI_DOC = "https://github.com/ripotala2024/cloud-cli";

function validRegistry(value: Registry): boolean {
  return !!value && value.schemaVersion === 1 && typeof value.platform === "string"
    && typeof value.architecture === "string" && Number.isFinite(Date.parse(value.generatedAt))
    && Array.isArray(value.components) && value.components.every((component) =>
      !!component && typeof component.id === "string" && typeof component.displayName === "string"
      && ["detected", "missing", "unknown"].includes(component.state)
      && ["unknown", "unverified", "compatible", "incompatible"].includes(component.compatibility));
}

function CommandGuide({ command }: { command: string }) {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setMessage(t("environment.copied"));
    } catch { setMessage(t("environment.copyFailed")); }
  };
  return <div style={{ display: "grid", gap: 6 }}>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text",
      padding: 9, margin: 0, background: "var(--bg-hover)", fontFamily: "var(--font-mono)", fontSize: 12 }}>{command}</pre>
    <div>
      <button type="button" style={s.modalCancelBtn} onClick={() => void copy()}>{t("environment.copy")}</button>
      {message && <span role="status" style={s.hooksPanelHint}> {message}</span>}
    </div>
  </div>;
}

export function EnvironmentPanel({ onNavigate, onContinue }: {
  onNavigate?: (nav: NavKey) => void; onContinue?: () => void;
}) {
  const { t } = useI18n();
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [startupContext, setStartupContext] = useState<StartupContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [linkError, setLinkError] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    setLoading(true); setError(false); setRegistry(null);
    try {
      const data = await invoke<Registry>("probe_component_registry");
      if (sequence.current !== id) return;
      if (!validRegistry(data)) throw new Error("Unsupported registry");
      setRegistry(data);
    } catch {
      if (sequence.current === id) setError(true);
    } finally {
      if (sequence.current === id) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const sequenceRef = sequence;
    void refresh();
    return () => { sequenceRef.current++; };
  }, [refresh]);
  useEffect(() => {
    // The welcome environment view already receives live startup diagnostics.
    if (!CLOUDCLI_ENABLED || onContinue) return;
    let active = true;
    void invoke<StartupContext>("cloudcli_startup_context").then((context) => {
      if (active && context && typeof context.dataDir === "string" && typeof context.nativeHome === "boolean") setStartupContext(context);
    }).catch(() => {});
    return () => { active = false; };
  }, [onContinue]);
  const docs = async (url: string) => {
    setLinkError(false);
    try { await openUrl(url); } catch { setLinkError(true); }
  };
  return <div style={{ display: "grid", gap: 16, padding: 12 }}>
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
      <h2 style={{ margin: 0, flex: 1 }}>{t("environment.title")}</h2>
      {onContinue && <button type="button" style={s.modalCancelBtn} onClick={onContinue}>{t("environment.continue")}</button>}
      <button type="button" style={s.modalSaveBtn} disabled={loading} onClick={() => void refresh()}>{t("environment.refresh")}</button>
    </div>
    <p style={s.hooksPanelHint}>{t("environment.hint")}</p>
    {startupContext && <section style={{ borderBottom: "1px solid var(--border-dim)", paddingBottom: 8 }}>
      <strong>{t("cloudcli.startup.dataDir")}</strong>
      <div style={{ overflowWrap: "anywhere" }}>{startupContext.dataDir}</div>
      {!startupContext.nativeHome && <p role="alert">{t("cloudcli.startup.isolatedHome")}</p>}
      <button type="button" style={s.modalCancelBtn} disabled={!startupContext.nativeHome} onClick={() => window.dispatchEvent(new Event(CLOUDCLI_RESCAN_EVENT))}>{t("cloudcli.startup.rescan")}</button>
    </section>}
    {loading && <p role="status">{t("environment.loading")}</p>}
    {error && <p role="alert">{t("environment.failed")}</p>}
    {registry && <section style={{ display: "grid", gap: 8 }}>
      <p style={s.hooksPanelHint}>{registry.platform} / {registry.architecture} · {t("environment.observed")}: {new Date(registry.generatedAt).toLocaleString()}</p>
      {registry.components.map((component) => <div key={component.id} style={{ borderBottom: "1px solid var(--border-dim)", paddingBottom: 8 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
          <strong>{component.displayName}</strong>
          <span>{t("environment." + component.state)}{component.version ? " · " + component.version : ""}</span>
        </div>
        <div style={{ ...s.hooksPanelHint, overflowWrap: "anywhere" }}>
          {component.executablePath || "—"} · {t("environment.source." + (["system", "lingmiaoManaged"].includes(component.source) ? component.source : "unknown"))}
        </div>
        <div style={s.hooksPanelHint}>{t("environment." + component.compatibility)}</div>
      </div>)}
    </section>}
    <h3 style={{ margin: 0 }}>{t("environment.setup")}</h3>
    <p style={s.hooksPanelHint}>{t("environment.inventoryOnly")}</p>
    <section>
      <strong>{t("environment.step1")}</strong>
      <p style={s.hooksPanelHint}>{t("environment.step1Hint")}</p>
    </section>
    <section>
      <strong>{t("environment.step2")}</strong>
      <p style={s.hooksPanelHint}>{t("environment.step2Hint")}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {onNavigate && <>
          <button type="button" style={s.modalCancelBtn} onClick={() => onNavigate("claude")}>{t("environment.openClaude")}</button>
          <button type="button" style={s.modalCancelBtn} onClick={() => onNavigate("codex")}>{t("environment.openCodex")}</button>
          {CLOUDCLI_ENABLED && <button type="button" style={s.modalCancelBtn} onClick={() => onNavigate("cloudcli")}>{t("environment.openCloud")}</button>}
        </>}
        <button type="button" style={s.modalCancelBtn} onClick={() => void docs(CLOUDCLI_DOC)}>CloudCLI · {t("environment.docs")}</button>
      </div>
    </section>
    <section style={{ display: "grid", gap: 6 }}>
      <strong>{t("environment.step3")}</strong>
      <p style={s.hooksPanelHint}>{t("environment.step3Hint")}</p>
      <span>{t("environment.claudeGuide")}</span>
      <CommandGuide command="/plugin marketplace add https://cnb.cool/lingmiaoai/lingmiao-marketplace.git" />
      <CommandGuide command="/plugin install aib@lingmiaoai" />
      <span>{t("environment.codexGuide")}</span>
      <CommandGuide command="codex plugin marketplace add ripotala2024/lingmiao-marketplace --ref main" />
      <button type="button" style={s.modalCancelBtn} onClick={() => void docs(SETUP_DOC)}>{t("environment.docs")}</button>
    </section>
    <section style={{ display: "grid", gap: 6 }}>
      <strong>{t("environment.step4")}</strong>
      <p style={s.hooksPanelHint}>{t("environment.step4Hint")}</p>
      <CommandGuide command="/aib:doctor --read-only" />
      <p style={s.hooksPanelHint}>{t("environment.codexDoctor")}</p>
      <CommandGuide command={'node "<installed-plugin-root>/scripts/doctor.mjs" --host=codex --diagnose --read-only --json'} />
      <p style={s.hooksPanelHint}>{t("environment.doctorNotRun")}</p>
      <button type="button" style={s.modalCancelBtn} onClick={() => void docs(HOST_DOC)}>{t("environment.docs")}</button>
      {linkError && <p role="alert">{t("environment.failed")}</p>}
    </section>
    <ReleaseEvidencePanel />
    <RuntimeStagingPanel />
  </div>;
}
