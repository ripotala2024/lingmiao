import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpCircle, Check, CheckCircle2, XCircle, RefreshCw } from "lucide-react";
import { useI18n } from "../../i18n";
import s from "../../styles";
import type { AppSettings, HappyAuthStatus, HappyEffectiveUrls } from "./types";
import { dispatchHappyLogin, useShellCommandReceiverAvailable } from "./shellCommandEvent";
import { useAgentLatestVersion } from "./useAgentLatestVersion";

function StatusIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
  ) : (
    <XCircle size={14} color="var(--text-hint)" />
  );
}

export function HappyPanel() {
  const { t } = useI18n();
  const [available, setAvailable] = useState(true);
  const [path, setPath] = useState("");
  const [version, setVersion] = useState("");
  const [auth, setAuth] = useState<HappyAuthStatus | null>(null);
  const [daemonPort, setDaemonPort] = useState<number | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [webappUrl, setWebappUrl] = useState("");
  const [effectiveUrls, setEffectiveUrls] = useState<HappyEffectiveUrls | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const [avail, status, port, settings, urls, ver] = await Promise.allSettled([
      invoke<boolean | string>("happy_available"),
      invoke<HappyAuthStatus>("happy_auth_status"),
      invoke<number | null>("happy_daemon_status"),
      invoke<AppSettings>("load_app_settings"),
      invoke<HappyEffectiveUrls>("happy_effective_urls"),
      invoke<string>("happy_version"),
    ]);
    if (avail.status === "fulfilled") {
      setAvailable(!!avail.value);
      setPath(typeof avail.value === "string" ? avail.value : "");
    }
    setVersion(ver.status === "fulfilled" ? ver.value : "");
    if (status.status === "fulfilled") setAuth(status.value);
    setDaemonPort(port.status === "fulfilled" ? port.value : null);
    if (settings.status === "fulfilled") {
      setServerUrl(settings.value.happy_server_url ?? "");
      setWebappUrl(settings.value.happy_webapp_url ?? "");
    }
    if (urls.status === "fulfilled") setEffectiveUrls(urls.value);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(
    () => () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    },
    [],
  );

  const {
    latest: latestVersion,
    checking: checkingVersion,
    hasUpdate: hasVersionUpdate,
    triggerUpgrade,
  } = useAgentLatestVersion("happy", version);

  const triggerLogin = (force: boolean) => {
    dispatchHappyLogin(force);
  };

  const logout = useCallback(async () => {
    if (!window.confirm(t("appSettings.happy.logoutConfirm"))) return;
    setError("");
    setBusy(true);
    try {
      await invoke("happy_auth_logout");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [refresh, t]);

  const startDaemon = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      const port = await invoke<number>("happy_daemon_ensure");
      setDaemonPort(port);
    } catch (e) {
      setDaemonPort(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const stopDaemon = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      await invoke("happy_daemon_stop");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const restartDaemon = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      await invoke("happy_daemon_restart");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const save = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, happy_server_url: serverUrl.trim(), happy_webapp_url: webappUrl.trim() },
      });
      setSaved(true);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [serverUrl, webappUrl]);

  const loggedIn = !!auth?.logged_in;
  const disabled = busy || !available;
  /**
   * 登录与升级都要在内嵌终端里跑，没有项目在前台时跑不了（见 `shellCommandEvent.ts`）。
   * 登出不在此列——它走 `invoke`，不需要终端。
   */
  const canRunInShell = useShellCommandReceiverAvailable();
  const shellDisabled = disabled || !canRunInShell;
  const shellBlockedHint = canRunInShell ? undefined : t("shellCommand.needsOpenProject");

  return (
    <div style={s.hooksPanelBody}>
      <div>
        <label style={s.hooksPanelLabel}>{t("appSettings.happy")}</label>
        <p style={s.hooksPanelHint}>{t("appSettings.happy.description")}</p>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={available} />
          <span>
            {available
              ? t("appSettings.happy.installed", { path: path || "happy" })
              : t("appSettings.happy.notInstalled")}
          </span>
        </div>
        {available && version && (
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span>{t("appSettings.installedVersions")}: {version}</span>
              {checkingVersion && (
                <span style={{ fontSize: 11, color: "var(--text-hint)" }}>
                  {t("appSettings.checkingLatest")}
                </span>
              )}
              {!checkingVersion && latestVersion && hasVersionUpdate && (
                <button
                  type="button"
                  onClick={triggerUpgrade}
                  disabled={!canRunInShell}
                  title={shellBlockedHint}
                  style={
                    canRunInShell
                      ? s.agentUpgradeBtn
                      : { ...s.agentUpgradeBtn, ...s.agentUpgradeBtnDisabled }
                  }
                >
                  <ArrowUpCircle size={13} />
                  {t("appSettings.upgradeToVersion", { version: latestVersion })}
                </button>
              )}
              {!checkingVersion && latestVersion && !hasVersionUpdate && (
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11,
                    color: "var(--success)",
                  }}
                >
                  <Check size={12} /> {t("appSettings.upToDate")}
                </span>
              )}
            </span>
          </div>
        )}
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={loggedIn} />
          <span>{loggedIn ? t("appSettings.happy.loggedIn") : t("appSettings.happy.loggedOut")}</span>
        </div>
        {loggedIn && auth?.machine_id ? (
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span>{t("appSettings.happy.machineId", { id: auth.machine_id })}</span>
          </div>
        ) : null}
        {loggedIn && auth?.host ? (
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span>{t("appSettings.happy.host", { host: auth.host })}</span>
          </div>
        ) : null}
        <div style={s.hooksPanelActions}>
          <button
            style={
              shellDisabled
                ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
                : s.hooksPanelPrimaryBtn
            }
            disabled={shellDisabled}
            title={shellBlockedHint}
            onClick={() => triggerLogin(false)}
          >
            {loggedIn ? t("appSettings.happy.relogin") : t("appSettings.happy.login")}
          </button>
          <button
            style={
              disabled || !loggedIn
                ? { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled }
                : s.hooksPanelDangerBtn
            }
            disabled={disabled || !loggedIn}
            onClick={logout}
          >
            {t("appSettings.happy.logout")}
          </button>
        </div>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.hooksPanelRow}>
          <StatusIcon ok={daemonPort != null} />
          <span>
            {daemonPort != null
              ? t("appSettings.happy.daemonRunning", { port: daemonPort })
              : t("appSettings.happy.daemonStopped")}
          </span>
        </div>
        <div style={s.hooksPanelActions}>
          {daemonPort == null ? (
            <button
              style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
              disabled={disabled}
              onClick={startDaemon}
            >
              {t("appSettings.happy.startDaemon")}
            </button>
          ) : (
            <>
              <button
                style={disabled ? { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelDangerBtn}
                disabled={disabled}
                onClick={stopDaemon}
              >
                {t("appSettings.happy.stopDaemon")}
              </button>
              <button
                style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
                disabled={disabled}
                onClick={restartDaemon}
              >
                {t("appSettings.happy.restartDaemon")}
              </button>
            </>
          )}
          <button style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={refresh}>
            <RefreshCw size={12} />
            {t("appSettings.happy.refresh")}
          </button>
        </div>
      </div>

      <div style={s.hooksPanelCard}>
        <div style={s.happyEnvRow}>
          <label style={s.happyEnvLabel} htmlFor="happy-server-url">
            {t("appSettings.happy.serverUrl")}
          </label>
          <input
            id="happy-server-url"
            style={s.happyEnvInput}
            value={serverUrl}
            placeholder={effectiveUrls?.server_url || t("appSettings.happy.urlPlaceholder")}
            onChange={(e) => setServerUrl(e.target.value)}
          />
        </div>
        <div style={s.happyEnvRow}>
          <label style={s.happyEnvLabel} htmlFor="happy-webapp-url">
            {t("appSettings.happy.webappUrl")}
          </label>
          <input
            id="happy-webapp-url"
            style={s.happyEnvInput}
            value={webappUrl}
            placeholder={effectiveUrls?.webapp_url || t("appSettings.happy.urlPlaceholder")}
            onChange={(e) => setWebappUrl(e.target.value)}
          />
        </div>
        <div style={s.hooksPanelActions}>
          <button
            style={disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
            disabled={disabled}
            onClick={save}
          >
            {t("appSettings.happy.save")}
          </button>
          {saved ? <span style={s.happySavedHint}>{t("appSettings.happy.saved")}</span> : null}
        </div>
      </div>
      {error ? <div style={s.hooksPanelErrorRow}>{error}</div> : null}
    </div>
  );
}
