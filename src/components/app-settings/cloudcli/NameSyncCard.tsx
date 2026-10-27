import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { describeNameSyncReport, nameSyncFailed, type NameSyncReport } from "./nameSync";

/**
 * 把灵妙的任务名一次性写到 CloudCLI 的会话上。
 *
 * 为什么需要：两边索引的是同一批 claude 会话，灵妙按任务名显示，CloudCLI 自己从
 * transcript 的 `last-prompt` 提标题——同一个会话在两处叫不同名字，接管时得靠
 * 时间戳和项目路径猜。
 *
 * **依赖账号卡片**（改名端点走 `authenticateToken`），所以排在它之后。
 *
 * **不自己探测状态**：这张卡片没有「当前是否一致」这个可显示的状态——要知道
 * 答案就得把 805 条全查一遍，而那和直接同步一样贵。所以它只有一个动作和一行结果。
 */
export function NameSyncCard({ busy, canSync }: { busy: boolean; canSync: boolean }) {
  const { t } = useI18n();
  const [syncing, setSyncing] = useState(false);
  // null = 还没点过。结果一直留着——用户点完会去 CloudCLI 上看，回来还想知道刚才同步了几条。
  const [report, setReport] = useState<NameSyncReport | null>(null);
  const [error, setError] = useState("");

  const sync = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    setError("");
    setReport(null);
    try {
      // items 不传 → 后端扫 `~/.lingmiao/projects/*/tasks.json` 自己收集。
      setReport(await invoke<NameSyncReport>("cloudcli_sync_session_names", { items: null }));
    } catch (e: unknown) {
      // 后端的错误串可能是纯 i18n key（`cloudcli.names.notConfigured` 经
      // `cached_or_fresh_token` 到 `fetch_token` 那一路），过一道 `t()`——
      // 它查不到 key 时原样返回，对中文散文那条是恒等变换。
      setError(t(String(e)));
    } finally {
      setSyncing(false);
    }
  }, [syncing, t]);

  const disabled = busy || syncing || !canSync;
  const result = report ? describeNameSyncReport(report) : null;

  return (
    <div style={s.hooksPanelCard}>
      <label style={s.hooksPanelLabel}>{t("cloudcli.names.title")}</label>
      <p style={s.hooksPanelHint}>{t("cloudcli.names.subtitle")}</p>

      <div style={s.hooksPanelActions}>
        <button
          type="button"
          style={
            disabled ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn
          }
          disabled={disabled}
          onClick={() => void sync()}
        >
          <RefreshCw size={12} />
          {syncing ? t("cloudcli.names.syncing") : t("cloudcli.names.sync")}
        </button>
      </div>

      {/* 禁用按钮的 title 多数浏览器不触发（鼠标事件被吞），所以原因必须另给一行
          可见文案——否则用户看到一个灰按钮而不知道该先去配账号。 */}
      {!canSync ? <div style={s.hooksPanelHint}>{t("cloudcli.names.needsAccount")}</div> : null}

      {result ? (
        <div style={nameSyncFailed(report!) ? s.hooksPanelErrorRow : s.hooksPanelSubRow}>
          {t(result.key, result.params)}
        </div>
      ) : null}

      {/* 每张卡片都要有自己的错误行：后端为失败路径专门产出了 i18n key，
          吞掉它用户看到的是「点了什么都没发生」，与成功无法区分。 */}
      {error ? <div style={s.hooksPanelErrorRow}>{error}</div> : null}
    </div>
  );
}
