import { AlertTriangle, CheckCircle2, Copy, RefreshCw, XCircle } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import {
  bindsAllInterfaces,
  canStopService,
  serviceStateLabelKey,
  type CloudCliServiceStatus,
} from "./types";

function StatusIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
  ) : (
    <XCircle size={14} color="var(--text-hint)" />
  );
}

/**
 * 卡片三 · 服务状态与启停。
 *
 * 两处不显眼但要紧的行为：
 * - 外部启动的服务停止按钮**禁用**而非隐藏，并用 title 说明原因。隐藏会让用户以为
 *   功能缺失，禁用加说明才能把「这不是灵妙的进程」传达出去（Spec A §3.8/§5.4）。
 * - 局域网地址只在绑 `0.0.0.0` 时呈现，且必须带安全警示。警示目的是让用户知情，
 *   不是劝其绑回环（Spec A §3.7）。
 */
export function ServiceCard({
  status,
  busy,
  error,
  onStart,
  onStop,
  onRefresh,
}: {
  status: CloudCliServiceStatus;
  busy: boolean;
  /**
   * 启停失败的 i18n key，无错误时为空串。
   *
   * **由面板传入而不是卡片自持**：启停动作在 `CloudCliPanel` 里（`run()` 统一管
   * busy 与刷新），卡片只是呈现方。但错误**必须显示在这张卡片里**——面板底部那个
   * 错误行排在六张卡片之后，启动失败时它出现在远程服务器卡片下面，要滚动才看得到。
   * 用户点的是第三张卡片上的按钮、眼睛盯着第三张卡片，那里毫无变化，于是「点了
   * 没反应」与成功无法区分。
   */
  error: string;
  onStart: () => void;
  onStop: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const stoppable = canStopService(status);
  const exposed = status.running && bindsAllInterfaces(status.host);

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
  };

  return (
    <div style={s.hooksPanelCard}>
      <div style={s.hooksPanelRow}>
        <StatusIcon ok={status.running} />
        <span>{t(serviceStateLabelKey(status))}</span>
      </div>

      {status.running && status.url ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>
            {t("cloudcli.service.address", {
              url: status.url,
              host: status.host ?? "",
              port: status.port ?? "",
            })}
          </span>
        </div>
      ) : null}

      {status.running && status.version ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.service.version", { version: status.version })}</span>
        </div>
      ) : null}

      {exposed ? (
        <>
          <div style={s.cloudcliWarnRow}>
            <AlertTriangle size={14} color="var(--warning)" />
            <span>{t("cloudcli.service.lanWarning")}</span>
          </div>
          {status.lanUrls.map((url) => (
            <div key={url} style={s.hooksPanelSubRow}>
              <span style={s.hooksPanelRowSpacer} />
              <span style={s.cloudcliMonoText}>{url}</span>
              <button
                type="button"
                style={s.cloudcliInlineIconBtn}
                title={t("cloudcli.common.copy")}
                onClick={() => copy(url)}
              >
                <Copy size={12} />
              </button>
            </div>
          ))}
        </>
      ) : null}

      <div style={s.hooksPanelActions}>
        {status.running || status.supervised ? (
          <button
            type="button"
            style={
              stoppable && !busy
                ? s.hooksPanelDangerBtn
                : { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled }
            }
            disabled={!stoppable || busy}
            title={stoppable ? undefined : t("cloudcli.service.notOursHint")}
            onClick={onStop}
          >
            {t("cloudcli.service.stop")}
          </button>
        ) : (
          <button
            type="button"
            style={busy ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
            disabled={busy}
            onClick={onStart}
          >
            {t("cloudcli.service.start")}
          </button>
        )}
        <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onRefresh}>
          <RefreshCw size={12} />
          {t("cloudcli.service.refresh")}
        </button>
      </div>

      {/* 后端错误串是纯 i18n key（`cloudcli.service.*`），直接 t() 即可。 */}
      {error ? <div style={s.hooksPanelErrorRow}>{t(error)}</div> : null}
    </div>
  );
}
