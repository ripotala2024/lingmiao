import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ServiceStatus { running: boolean; port: number; url: string; message: string; }

export function DevToolPanel({
  command,
  title,
  width,
  visible = true,
}: {
  command: "ensure_acemcp_running" | "ensure_claude_mem_running";
  title: string;
  /** 右侧窄面板模式给定固定宽度；主编辑区模式留空，自适应填满 */
  width?: number;
  /** 主区保活模式：隐藏时不卸载 iframe，仅 display:none */
  visible?: boolean;
}) {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    invoke<ServiceStatus>(command)
      .then((s) => { if (!cancelled) setStatus(s); })
      .catch((e) => { if (!cancelled) setError(String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [command]);

  return (
    <div style={{ width: width ?? "100%", height: "100%", display: visible ? "flex" : "none", flexDirection: "column", background: "var(--bg-sidebar)" }}>
      <div style={{ padding: "8px 12px", fontSize: 13, fontWeight: 600, color: "var(--text-primary)", borderBottom: "1px solid var(--border-dim)" }}>
        {title}
      </div>
      {loading && <div style={{ padding: 16, fontSize: 12, color: "var(--text-secondary)" }}>正在启动服务…</div>}
      {error && <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>{error}</div>}
      {status && status.running && (
        <iframe
          title={title}
          src={status.url}
          style={{ flex: 1, border: "none", width: "100%" }}
        />
      )}
      {status && !status.running && !loading && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>{status.message}</div>
      )}
    </div>
  );
}
