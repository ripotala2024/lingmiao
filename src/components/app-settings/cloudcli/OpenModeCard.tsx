import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { APP_SETTINGS_CHANGED_EVENT, type AppSettings } from "../types";

/**
 * 卡片五：右栏入口的打开方式 + §5.8 的「这个页面是可写的」说明。
 *
 * 两件事放一起是因为它们对着同一个动作（打开那个页面）：一个决定怎么打开，
 * 一个说明打开之后能干什么。
 *
 * **插在 `AccountCard` 之后**，顺序仍是依赖顺序——没凭据就打不开
 * （`cloudCliLaunchState` 的 `noCredentials`），所以它在凭据卡片下游。
 */
export function OpenModeCard({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  // null = 还没读到设置。乐观更新 + 失败回滚（与 GeneralPanel 的 toggle 同形状）。
  const [openInWebview, setOpenInWebview] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    invoke<AppSettings>("load_app_settings")
      .then((next) => {
        if (alive) setOpenInWebview(next.cloudcli_open_in_webview !== false);
      })
      .catch(() => {
        // 读不到设置时按后端默认值呈现，而不是把开关卡在不可用。
        if (alive) setOpenInWebview(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleToggle = useCallback(async () => {
    if (saving || busy || openInWebview === null) return;
    const enabled = !openInWebview;
    setOpenInWebview(enabled);
    setSaving(true);
    try {
      const next = await invoke<AppSettings>("save_cloudcli_open_in_webview", { enabled });
      setOpenInWebview(next.cloudcli_open_in_webview);
      // 右栏入口按钮监听这个事件来跟上开关变化（CloudCliLaunchButton）。
      window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
    } catch {
      // 回滚：留下一个「看起来已生效」的开关比报错更糟——用户下次点入口会得到
      // 与界面不符的行为。
      setOpenInWebview(!enabled);
    } finally {
      setSaving(false);
    }
  }, [saving, busy, openInWebview]);

  const on = openInWebview === true;
  const disabled = busy || saving || openInWebview === null;

  return (
    <div style={s.hooksPanelCard}>
      <label style={s.hooksPanelLabel}>{t("cloudcli.openMode.title")}</label>

      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={t("cloudcli.openMode.title")}
        disabled={disabled}
        data-checked={on}
        data-disabled={disabled}
        onClick={() => void handleToggle()}
        className="app-settings-toggle"
      >
        <span className="app-settings-toggle-label">{t("cloudcli.openMode.toggle")}</span>
        <span className="app-settings-toggle-track">
          <span className="app-settings-toggle-knob" />
        </span>
      </button>

      <span style={s.hooksPanelHint}>
        {on ? t("cloudcli.openMode.webviewHint") : t("cloudcli.openMode.externalHint")}
      </span>

      {/* 与开关状态无关：两种打开方式下页面的能力完全一样（Spec A §5.8）。 */}
      <div style={s.cloudcliWarnRow}>
        <AlertTriangle size={13} strokeWidth={2} />
        <span>{t("cloudcli.openMode.writableWarning")}</span>
      </div>
    </div>
  );
}
