import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../i18n";
import type { CloudCliProjectAssociation, CloudCliWorkspaceTool } from "../../types";
import s from "../../styles";

type Bounds = { x: number; y: number; width: number; height: number };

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
  return { x, y, width, height };
}

export function CloudCliEmbeddedSession({ association, sessionId, tool, onBack }: {
  association: CloudCliProjectAssociation;
  sessionId: string;
  tool?: CloudCliWorkspaceTool;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    const owner = crypto.randomUUID();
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
      await invoke("cloudcli_embedded_open", { association, sessionId, owner, ...(tool ? { tool } : {}) });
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
    document.addEventListener("visibilitychange", visibility);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", visibility);
      cancelAnimationFrame(frame);
      close();
    };
  }, [association, sessionId, tool]);

  const openSeparate = async () => {
    setOpening(true);
    try {
      if (tool) await invoke("cloudcli_open_workspace_tool", { association, sessionId, tool });
      else await invoke("cloudcli_open_workspace_session", { association, sessionId });
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setOpening(false); }
  };

  return <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg-primary)" }}>
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: 10 }}>
      <button type="button" style={s.modalCancelBtn} onClick={onBack}>{t("cloudcli.workspace.embedBack")}</button>
      <strong>{t("cloudcli.workspace.embedTitle")}</strong>
      <button type="button" style={s.modalCancelBtn} disabled={opening} onClick={() => void openSeparate()}>
        {t("cloudcli.workspace.openSessionNative")}
      </button>
    </div>
    {error && <div role="alert" style={s.hooksPanelHint}>{t(error)}</div>}
    {!ready && !error && <p style={s.hooksPanelHint}>{t("cloudcli.workspace.loading")}</p>}
    <div ref={host} style={{ flex: 1, minHeight: 0, minWidth: 0 }} data-cloudcli-embedded-host />
  </div>;
}
