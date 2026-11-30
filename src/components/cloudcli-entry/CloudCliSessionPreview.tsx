import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { CloudCliProjectAssociation } from "../../types";
import { useI18n } from "../../i18n";
import s from "../../styles";

type Preview = {
  sessionId: string;
  rows: Array<{ id: string; role: "user" | "assistant"; content: string; truncated: boolean }>;
  total: number;
  hasMore: boolean;
  omitted: number;
  nativeUrl: string;
};

export function CloudCliSessionPreview({ association, sessionId, onClose }: {
  association: CloudCliProjectAssociation;
  sessionId: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setError(null);
    void invoke<Preview>("cloudcli_workspace_session_history", { association, sessionId })
      .then((result) => {
        if (!active) return;
        if (!result || result.sessionId !== sessionId || !Array.isArray(result.rows) || !result.nativeUrl) {
          setError("cloudcli.workspace.invalidResponse");
          return;
        }
        setPreview(result);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { active = false; };
  }, [association, sessionId, attempt]);

  const openNativeSession = async () => {
    setOpening(true);
    setError(null);
    try { await invoke("cloudcli_open_workspace_session", { association, sessionId }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setOpening(false); }
  };

  const openSession = async () => {
    if (!preview) return;
    setOpening(true);
    try { await openUrl(preview.nativeUrl); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setOpening(false); }
  };

  return (
    <section aria-label={t("cloudcli.workspace.previewTitle")} style={{
      marginTop: 16, padding: 14, border: "1px solid var(--border-dim)", borderRadius: 8,
      background: "var(--bg-secondary)",
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>{t("cloudcli.workspace.previewTitle")}</h3>
        <button type="button" style={s.modalCancelBtn} onClick={onClose}>{t("cloudcli.workspace.previewClose")}</button>
      </div>
      <p style={s.hooksPanelHint}>{t("cloudcli.workspace.previewHint")}</p>
      <button type="button" disabled={opening} style={s.modalSaveBtn} onClick={() => void openNativeSession()}>
        {t("cloudcli.workspace.openSessionNative")}
      </button>
      <p style={s.hooksPanelHint}>{t("cloudcli.workspace.nativeSessionHint")}</p>
      {!preview && !error && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.loading")}</p>}
      {error && <div role="alert">{t(error)}</div>}
      {error && !preview && (
        <button type="button" style={s.modalCancelBtn} onClick={() => {
          setError(null); setAttempt((previous) => previous + 1);
        }}>{t("cloudcli.workspace.refresh")}</button>
      )}
      {preview && <>
        {preview.rows.length === 0 && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.previewEmpty")}</p>}
        {preview.rows.map((row, index) => (
          <div key={row.id + ":" + index} style={{ borderTop: "1px solid var(--border-dim)", padding: "10px 0" }}>
            <strong>{t(row.role === "user" ? "cloudcli.workspace.previewUser" : "cloudcli.workspace.previewAssistant")}</strong>
            <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13, marginTop: 4 }}>{row.content}</div>
            {row.truncated && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.previewTruncated")}</p>}
          </div>
        ))}
        {(preview.hasMore || preview.omitted > 0) && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.previewMore")}</p>}
        <button type="button" disabled={opening} style={s.modalSaveBtn} onClick={() => void openSession()}>
          {t("cloudcli.workspace.openSessionBrowser")}
        </button>
        <p style={s.hooksPanelHint}>{t("cloudcli.workspace.browserAccountHint")}</p>
      </>}
    </section>
  );
}
