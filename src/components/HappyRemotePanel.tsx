import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, Square, Smartphone } from "lucide-react";
import { useI18n } from "../i18n";

interface RemoteSession {
  startedBy: string;
  happySessionId: string;
  pid: number;
}

export function HappyRemotePanel() {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<RemoteSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await invoke("happy_daemon_ensure");
      const list = await invoke<RemoteSession[]>("happy_list_remote_sessions");
      setSessions(list);
    } catch (e) {
      setError(String(e));
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const stop = useCallback(
    async (id: string) => {
      try {
        await invoke("happy_stop_remote_session", { sessionId: id });
        await refresh();
      } catch (e) {
        setError(String(e));
      }
    },
    [refresh],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderBottom: "1px solid var(--border-dim)",
        }}
      >
        <Smartphone size={15} />
        <span style={{ flex: 1, fontWeight: 600 }}>{t("toolbar.happyRemote")}</span>
        <button
          onClick={refresh}
          disabled={loading}
          title={t("common.refresh")}
          style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-dim)" }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: 8 }}>
        {loading && <div style={{ color: "var(--text-dim)", padding: 12 }}>{t("common.loading")}</div>}
        {!loading && error && <div style={{ color: "var(--danger)", padding: 12 }}>{error}</div>}
        {!loading && !error && sessions?.length === 0 && (
          <div style={{ color: "var(--text-dim)", padding: 12 }}>{t("happyRemote.empty")}</div>
        )}
        {!loading &&
          sessions?.map((s) => (
            <div
              key={s.happySessionId}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "8px 10px",
                borderBottom: "1px solid var(--border-dim)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontFamily: "monospace",
                    fontSize: 12,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {s.happySessionId}
                </div>
                <div style={{ color: "var(--text-dim)", fontSize: 11 }}>
                  {s.startedBy} · pid {s.pid}
                </div>
              </div>
              <button
                onClick={() => stop(s.happySessionId)}
                title={t("happyRemote.stop")}
                style={{
                  background: "none",
                  border: "1px solid var(--border-dim)",
                  borderRadius: 4,
                  cursor: "pointer",
                  color: "var(--text-dim)",
                  padding: 4,
                }}
              >
                <Square size={12} />
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}
