import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, RotateCcw } from "lucide-react";
import type { Task } from "../../types";
import { useI18n } from "../../i18n";
import { SessionView } from "../SessionView";
import { buildCloudCliSessionUrl, cloudCliSessionIdFor } from "./handoffActions";
import s from "../../styles";

/**
 * 「已转 CloudCLI」占位：转走后灵妙这边的会话视图。
 *
 * 只读是结构性保证而非约定——`SessionView` 只接收 `sessionPath`，没有任何输入通路
 * （不像 `RunningView` 持有 PTY 写入器），所以这个面板下不可能发生双写。
 *
 * 不做内嵌 webview：那依赖 Spec A（`2026-10-24-cloudcli-settings-design.md`）的
 * token 获取与存储，Spec A 尚未落地。等它落地后把这里换成 webview 即可。
 */
export function HandedOffPane({
  task,
  baseUrl,
  handBackBlockedReason,
  onHandBack,
  visible = true,
}: {
  task: Task;
  baseUrl: string | undefined;
  /** 非空 = 「接管回来」不可用，值是 i18n key（如对方正在跑一轮）。 */
  handBackBlockedReason: string | null;
  onHandBack: () => void;
  visible?: boolean;
}) {
  const { t, language } = useI18n();
  const [opening, setOpening] = useState(false);
  const sessionPath = task.claudeSessionPath ?? task.codexSessionPath;
  const webUrl = buildCloudCliSessionUrl(baseUrl, cloudCliSessionIdFor(task));
  const handBackDisabled = Boolean(handBackBlockedReason);

  const handedOffLabel = task.handedOffAt
    ? new Date(task.handedOffAt).toLocaleString(language === "zh" ? "zh-CN" : "en-US")
    : null;

  return (
    <div style={s.handedOffPane}>
      <div style={s.handedOffPaneBanner}>
        <div style={s.handedOffPaneIcon}>
          <ExternalLink size={14} strokeWidth={2.1} />
        </div>
        <div style={s.handedOffPaneBody}>
          <div style={s.handedOffPaneTitle}>{t("handoff.paneTitle")}</div>
          {handedOffLabel && (
            <div style={s.handedOffPaneMeta}>
              {t("handoff.handedOffAt", { time: handedOffLabel })}
            </div>
          )}
        </div>
        <div style={s.handedOffPaneActions}>
          <button
            type="button"
            style={s.handedOffPanePrimaryBtn}
            disabled={handBackDisabled}
            title={handBackBlockedReason ? t(handBackBlockedReason) : undefined}
            onClick={onHandBack}
          >
            <RotateCcw size={12} strokeWidth={2.1} />
            <span>{t("handoff.handBack")}</span>
          </button>
          <button
            type="button"
            style={s.handedOffPaneGhostBtn}
            disabled={!webUrl || opening}
            title={!webUrl ? t("handoff.openInBrowserUnavailable") : undefined}
            onClick={async () => {
              if (!webUrl || opening) return;
              setOpening(true);
              try {
                await openUrl(webUrl);
              } finally {
                setOpening(false);
              }
            }}
          >
            <ExternalLink size={12} strokeWidth={2.1} />
            <span>{t("handoff.openInBrowser")}</span>
          </button>
        </div>
      </div>
      {sessionPath && visible ? (
        <SessionView sessionPath={sessionPath} />
      ) : (
        <div style={s.handedOffPaneEmpty}>{sessionPath ? null : t("handoff.paneNoSession")}</div>
      )}
    </div>
  );
}
