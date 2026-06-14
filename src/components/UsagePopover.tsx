import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Activity } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { LingmiaoUsageSnapshot } from "../types";
import { useI18n } from "../i18n";
import { formatUsd, formatLimit } from "../utils/usage-format";
import { OPEN_APP_SETTINGS_EVENT } from "./app-settings/types";
import s from "../styles";

export const OPEN_LINGMIAO_USAGE_PANEL = "lingmiao:open-my-usage-panel";

const CACHE_TTL_SECONDS = 30;

export function UsagePopover() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<LingmiaoUsageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const fetchSnapshot = async () => {
    if (inFlightRef.current) return;
    if (snapshot && Date.now() / 1000 - snapshot.fetchedAt < CACHE_TTL_SECONDS) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const next = await invoke<LingmiaoUsageSnapshot>("read_lingmiao_usage_snapshot");
      setSnapshot(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      inFlightRef.current = false;
    }
  };

  useEffect(() => {
    if (open) void fetchSnapshot();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const openSettings = () => {
    setOpen(false);
    window.dispatchEvent(new Event(OPEN_APP_SETTINGS_EVENT));
  };

  const openFullPage = () => {
    setOpen(false);
    window.dispatchEvent(new Event(OPEN_LINGMIAO_USAGE_PANEL));
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button style={s.sidebarIconBtn} title={t("usage.lingmiaoTitle")}>
          <Activity size={14} strokeWidth={1.8} color="var(--text-hint)" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} style={s.usagePopoverContent}>
          {loading && !snapshot ? (
            <div style={s.usageStatusText}>{t("usage.loading")}</div>
          ) : error ? (
            <div style={s.usageStatusText}>
              <div>{error}</div>
              <button onClick={openSettings} style={s.usageLingmiaoFooterLink}>
                {t("usage.openSettings")}
              </button>
              <button onClick={fetchSnapshot} style={s.usageLingmiaoFooterLink}>
                {t("usage.retry")}
              </button>
            </div>
          ) : snapshot ? (
            <SnapshotView snapshot={snapshot} onOpenFullPage={openFullPage} t={t} />
          ) : (
            <div style={s.usageStatusText}>{t("usage.noDataYet")}</div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SnapshotView({
  snapshot,
  onOpenFullPage,
  t,
}: {
  snapshot: LingmiaoUsageSnapshot;
  onOpenFullPage: () => void;
  t: (k: string, p?: Record<string, string | number>) => string;
}) {
  const { quota, metadata } = snapshot;
  const rows: Array<{ label: string; value: string }> = [
    { label: t("usage.window5h"), value: `${formatUsd(quota.keyCurrent5hUsd)} / ${formatLimit(quota.keyLimit5hUsd)}` },
    { label: t("usage.windowDaily"), value: `${formatUsd(quota.keyCurrentDailyUsd)} / ${formatLimit(quota.keyLimitDailyUsd)}` },
    { label: t("usage.windowWeekly"), value: `${formatUsd(quota.keyCurrentWeeklyUsd)} / ${formatLimit(quota.keyLimitWeeklyUsd)}` },
    { label: t("usage.windowMonthly"), value: `${formatUsd(quota.keyCurrentMonthlyUsd)} / ${formatLimit(quota.keyLimitMonthlyUsd)}` },
    { label: t("usage.windowTotal"), value: formatUsd(quota.keyCurrentTotalUsd) },
    { label: t("usage.concurrent"), value: String(quota.keyCurrentConcurrentSessions) },
  ];

  return (
    <>
      <div style={s.usageLingmiaoTitle}>
        <span>{t("usage.lingmiaoTitle")}</span>
        <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>{metadata.keyName}</span>
      </div>
      {rows.map((r) => (
        <div key={r.label} style={s.usageLingmiaoRow}>
          <span style={s.usageLingmiaoRowLabel}>{r.label}</span>
          <span style={s.usageLingmiaoRowValue}>{r.value}</span>
        </div>
      ))}
      <div style={s.usageLingmiaoFooter}>
        <span>{t("usage.resetAt", { time: metadata.dailyResetTime, mode: metadata.dailyResetMode })}</span>
        <button onClick={onOpenFullPage} style={s.usageLingmiaoFooterLink}>
          {t("usage.viewFullPage")}
        </button>
      </div>
    </>
  );
}
