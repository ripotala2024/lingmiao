import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EnsureSessionResult } from "../types";
import { useI18n } from "../i18n";
import { OPEN_APP_SETTINGS_EVENT } from "./app-settings/types";
import s from "../styles";

export function LingmiaoUsagePanel({ visible = true }: { visible?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<EnsureSessionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const ensure = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await invoke<EnsureSessionResult>("ensure_lingmiao_usage_session");
      setState(r);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void ensure();
  }, []);

  const handleIframeLoad = () => {
    try {
      const url = iframeRef.current?.contentWindow?.location.href;
      if (url && url.includes("/login") && state?.injected) {
        // 注入过 cookie 但仍被踢回 login → 触发刷新
        invoke<EnsureSessionResult>("refresh_lingmiao_usage_session")
          .then((r) => {
            if (r.injected && iframeRef.current) {
              iframeRef.current.src = r.iframeUrl + `?_t=${Date.now()}`;
            } else {
              setState(r);
            }
          })
          .catch((e) => setError(String(e)));
      }
    } catch {
      // 跨源访问 contentWindow.location 抛 SecurityError 是正常的——已在目标域，登录态正常
    }
  };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: visible ? "flex" : "none",
        flexDirection: "column",
        background: "var(--bg-sidebar)",
      }}
    >
      <div
        style={{
          padding: "8px 12px",
          fontSize: 13,
          fontWeight: 600,
          color: "var(--text-primary)",
          borderBottom: "1px solid var(--border-dim)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{t("toolbar.myUsage")}</span>
        <button onClick={ensure} style={s.usageFallbackButton} title={t("usage.retry")}>
          ↻
        </button>
      </div>

      {loading && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-secondary)" }}>
          {t("usage.loading")}
        </div>
      )}
      {error && (
        <div style={{ padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" }}>
          {error}
        </div>
      )}
      {state && !state.injected && state.fallbackReason && (
        <div style={s.usageFallbackBanner}>
          <div>{t("usage.fallbackBanner", { reason: state.fallbackReason })}</div>
          <div>{t("usage.cookieRefreshHint")}</div>
          <button
            onClick={() => window.dispatchEvent(new Event(OPEN_APP_SETTINGS_EVENT))}
            style={s.usageFallbackButton}
          >
            {t("usage.openSettings")}
          </button>
        </div>
      )}
      {state && (
        <iframe
          ref={iframeRef}
          title={t("toolbar.myUsage")}
          src={state.iframeUrl}
          onLoad={handleIframeLoad}
          style={{ flex: 1, border: "none", width: "100%" }}
        />
      )}
    </div>
  );
}
