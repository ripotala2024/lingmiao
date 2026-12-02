import { useI18n } from "../../i18n";
import type { StartupRecovery } from "../../cloudcliStartup";
import s from "../../styles";

const steps = ["read", "service", "auth", "scan", "associate", "done"] as const;
export function StartupRecoveryPanel({ recovery, onRescan }: { recovery: StartupRecovery; onRescan?: () => void }) {
  const { t } = useI18n();
  const { context, service, error } = recovery;
  const done = recovery.stage === "done";
  return <section style={{ padding: 12, borderBottom: "1px solid var(--border-dim)", display: "grid", gap: 6 }}>
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      <strong style={{ flex: 1 }}>{t("cloudcli.startup.title")}</strong>
      {onRescan && <button type="button" style={s.modalCancelBtn} onClick={onRescan} disabled={!done || context?.nativeHome === false}>
        {t("cloudcli.startup.rescan")}
      </button>}
    </div>
    {context && <div style={{ ...s.hooksPanelHint, overflowWrap: "anywhere" }}>
      {t("cloudcli.startup.dataDir")}: {context.dataDir}
      {!context.nativeHome && context.loginHome && <div>{t("cloudcli.startup.loginHome")}: {context.loginHome}</div>}
    </div>}
    {service && <div style={s.hooksPanelHint}>
      {t(service.running ? "cloudcli.startup.detected" : "cloudcli.startup.notDetected")}
      {service.url ? " · " + service.url : ""}{service.version ? " · " + service.version : ""}
      {service.running && !service.ownedByUs ? " · " + t("cloudcli.service.runningExternal") : ""}
    </div>}
    {context && <div style={s.hooksPanelHint}>{t("cloudcli.startup.savedAddress")}: {context.baseUrl} ·
      {" "}{t(context.credentialsSaved ? "cloudcli.startup.hasCredentials" : "cloudcli.credentials.missing")}</div>}
    {!done && <ol style={{ margin: "4px 0", paddingLeft: 22 }}>
      {steps.map((step, i) => <li key={step} style={{ color: "var(--text-secondary)", margin: "4px 0" }}>
        {t("cloudcli.startup.step." + step)} · {t(i < steps.indexOf(recovery.stage) ? "cloudcli.startup.finished" :
          i === steps.indexOf(recovery.stage) ? "cloudcli.startup.inProgress" : "cloudcli.startup.pending")}
      </li>)}
    </ol>}
    {error && <div role="alert">{t(error)}</div>}
    {recovery.serviceError && <div style={s.hooksPanelHint}>{t(recovery.serviceError)}</div>}
    {done && <div style={s.hooksPanelHint}>{t("cloudcli.startup.summary", {
      linked: recovery.linked ?? 0, unlinked: recovery.unlinked ?? 0, added: recovery.added ?? 0,
    })}</div>}
    {done && !error && !!recovery.unlinked && <div style={s.hooksPanelHint}>{t("cloudcli.startup.unlinkedHint")}</div>}
    {onRescan && <div style={s.hooksPanelHint}>{t("cloudcli.startup.rescanHint")}</div>}
  </section>;
}
