import { useEffect, useRef, useState, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../i18n";
import type { CloudCliProjectAssociation, CloudCliToolHandler } from "../../types";
import s from "../../styles";

type Bounds = { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number };

// A native child is not a DOM node. Coordinate lifetimes across StrictMode,
// project switches and delayed login so cleanup cannot close a newer owner.
let operations: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = operations.then(work, work);
  operations = next.catch(() => undefined);
  return next;
}

function measure(host: HTMLElement): Bounds | null {
  if (!host.isConnected || document.hidden) return null;
  const r = host.getBoundingClientRect();
  const x = Math.ceil(r.left), y = Math.ceil(r.top);
  const width = Math.floor(r.right) - x, height = Math.floor(r.bottom) - y;
  if (x < 0 || y < 0 || width < 32 || height < 32 ||
      x + width > window.innerWidth || y + height > window.innerHeight) return null;
  // If an APP modal or another DOM layer covers this host, hide the native view
  // rather than allow it to obscure the APP. Real z-order requires host testing.
  if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return null;
  const points = [[x + 1, y + 1], [x + width - 1, y + 1],
    [x + 1, y + height - 1], [x + width - 1, y + height - 1],
    [x + width / 2, y + height / 2]];
  if (points.some(([px, py]) => !host.contains(document.elementFromPoint(px, py)))) return null;
  return { x, y, width, height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
}

export function CloudCliEmbeddedSession({ association, sessionId, compactLayout, toolHandlerRef, onPreview }: {
  association: CloudCliProjectAssociation;
  sessionId: string;
  compactLayout: boolean;
  toolHandlerRef?: RefObject<CloudCliToolHandler | null>;
  onPreview: () => void;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const ownerRef = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    const owner = crypto.randomUUID();
    ownerRef.current = owner;
    let active = true, frame = 0, pending = false;
    let previous: string | undefined;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      void serial(() => invoke("cloudcli_embedded_close", { owner })).catch(() => {
        if (active) setError("cloudcli.workspace.embedCloseFailed");
      });
    };
    const fail = (cause: unknown) => {
      if (!active) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      close();
    };
    setReady(false);
    setError(null);
    const sync = () => {
      if (!active || closed) return;
      frame = requestAnimationFrame(sync);
      if (pending || !host.current) return;
      const bounds = measure(host.current);
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      pending = true;
      void serial(async () => {
        if (!active || closed) return;
        await invoke("cloudcli_embedded_layout", { owner, bounds });
      }).catch(fail).finally(() => { pending = false; });
    };
    void serial(async () => {
      if (!active) return;
      await invoke("cloudcli_embedded_open", { association, sessionId, owner });
      if (!active) return;
      setReady(true);
      sync();
    }).catch(fail);
    // rAF may be paused when hidden. Hide promptly on visibility changes.
    const visibility = () => {
      if (!active || closed || !document.hidden) return;
      previous = undefined;
      void serial(async () => {
        if (active && !closed) await invoke("cloudcli_embedded_layout", { owner, bounds: null });
      }).catch(fail);
    };
    const resize = () => {
      // The native runtime may resize children proportionally before the DOM
      // layout settles. Hide first, then force a fresh measured placement.
      previous = undefined;
      if (!active || closed) return;
      void serial(async () => {
        if (active && !closed) await invoke("cloudcli_embedded_layout", { owner, bounds: null });
      }).catch(fail);
    };
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      active = false;
      if (ownerRef.current === owner) ownerRef.current = null;
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", visibility);
      cancelAnimationFrame(frame);
      close();
    };
  }, [association, sessionId, attempt]);

  useEffect(() => {
    if (!toolHandlerRef) return;
    const handler: CloudCliToolHandler = async (tool) => {
      if (!ready || error || !ownerRef.current) throw new Error("cloudcli.workspace.embedNotReady");
      if (!compactLayout) throw new Error("cloudcli.workspace.embedToolsUnavailable");
      const owner = ownerRef.current;
      await serial(() => invoke("cloudcli_embedded_switch_tab", { owner, tool }));
    };
    toolHandlerRef.current = handler;
    return () => { if (toolHandlerRef.current === handler) toolHandlerRef.current = null; };
  }, [toolHandlerRef, ready, error, compactLayout]);

  const openExternal = async (browser: boolean) => {
    setOpening(true);
    setActionError(null);
    try {
      if (browser) {
        const url = await invoke<string>("cloudcli_workspace_session_url", { association, sessionId });
        await openUrl(url);
      } else {
        await invoke("cloudcli_open_workspace_session", { association, sessionId });
      }
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setOpening(false); }
  };

  return <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg-primary)" }}>
    <header data-cloudcli-top-actions style={{ display: "flex", flexWrap: "wrap", alignItems: "center",
      justifyContent: "flex-end", gap: 6, padding: "5px 10px",
      borderBottom: "1px solid var(--border-dim)", flexShrink: 0 }}>
      <span style={{ ...s.hooksPanelHint, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", margin: 0 }}
        title={association.baseUrl + " · " + association.accountUsername}>{association.target === "local" ?
          t("cloudcli.workspace.localInstance") : association.baseUrl}</span>
      <button type="button" style={s.modalCancelBtn} title={t("cloudcli.workspace.browserAccountHint")}
        disabled={opening} onClick={() => void openExternal(true)}>{t("cloudcli.workspace.openSessionBrowser")}</button>
      <button type="button" style={s.modalCancelBtn} disabled={opening} onClick={() => void openExternal(false)}>
        {t("cloudcli.workspace.openSessionNative")}
      </button>
      {error && <>
        <button type="button" style={s.modalCancelBtn} onClick={() => setAttempt((value) => value + 1)}>{t("cloudcli.workspace.refresh")}</button>
        <button type="button" style={s.modalCancelBtn} onClick={onPreview}>{t("cloudcli.workspace.previewSession")}</button>
      </>}
    </header>
    {!compactLayout && !error && <p style={{ ...s.hooksPanelHint, margin: "6px 12px" }}>{t("cloudcli.workspace.embedCompatibility")}</p>}
    {error && <div role="alert" style={s.hooksPanelHint}>{t(error)}</div>}
    {actionError && <div role="alert" style={s.hooksPanelHint}>{t(actionError)}</div>}
    {!ready && !error && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.loading")}</p>}
    <div ref={host} style={{ flex: 1, minHeight: 0, minWidth: 0 }} data-cloudcli-embedded-host />
  </div>;
}
