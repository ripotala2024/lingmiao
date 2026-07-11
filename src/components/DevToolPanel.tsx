import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import s from "../styles";

interface ServiceStatus {
  running: boolean;
  port: number;
  url: string;
  message: string;
  version: string | null;
  latestVersion: string | null;
  stale: boolean;
}

export function DevToolPanel({
  command,
  title,
  width,
  visible = true,
}: {
  command: "ensure_claude_mem_running";
  title: string;
  /** 右侧窄面板模式给定固定宽度；主编辑区模式留空，自适应填满 */
  width?: number;
  /** 主区保活模式：隐藏时不卸载 iframe，仅 display:none */
  visible?: boolean;
}) {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  // 重启后给 iframe 换 key 强制重载，避免旧版页面缓存
  const [frameKey, setFrameKey] = useState(0);

  const run = useCallback((cmd: "ensure_claude_mem_running" | "restart_claude_mem") => {
    let cancelled = false;
    setError(null);
    invoke<ServiceStatus>(cmd)
      .then((res) => {
        if (cancelled) return;
        setStatus(res);
        setFrameKey((k) => k + 1);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setRestarting(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setLoading(true);
    return run(command);
  }, [command, run]);

  const onRestart = () => {
    setRestarting(true);
    run("restart_claude_mem");
  };

  return (
    <div style={{ ...s.memPanel, display: visible ? "flex" : "none", width: width ?? "100%" }}>
      <div style={s.memHeader}>
        <span style={s.memTitle}>{title}</span>
        {status?.version && (
          <span
            style={status.stale ? s.memVersionStale : s.memVersionBadge}
            title={
              status.stale
                ? `当前 ${status.version}，缓存最新 ${status.latestVersion}`
                : `当前版本 ${status.version}`
            }
          >
            v{status.version}
            {status.stale && status.latestVersion ? ` → v${status.latestVersion}` : ""}
          </span>
        )}
        <span style={s.memHeaderSpacer} />
        <button style={s.memRestartBtn} disabled={loading || restarting} onClick={onRestart}>
          {restarting ? "重启中…" : "重启服务"}
        </button>
      </div>

      {loading && <div style={s.memInfoText}>正在启动服务…</div>}
      {error && <div style={s.memErrorText}>{error}</div>}
      {status && status.stale && !restarting && (
        <div style={s.memErrorText}>
          检测到记忆服务运行的是旧版 v{status.version}，缓存最新为 v{status.latestVersion}
          。已尝试自动重启；若页面异常，请点右上角“重启服务”。
        </div>
      )}
      {status && status.running && (
        <iframe key={frameKey} title={title} src={status.url} style={s.memFrame} />
      )}
      {status && !status.running && !loading && !restarting && (
        <div style={s.memErrorText}>{status.message}</div>
      )}
    </div>
  );
}
