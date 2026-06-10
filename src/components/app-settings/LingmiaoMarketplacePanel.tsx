import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MarketplaceStatus, LingmiaoCmdResult } from "../../types";
import { PluginRow } from "./lingmiao-market/PluginRow";
import s from "../../styles";

export function LingmiaoMarketplacePanel() {
  const [data, setData] = useState<MarketplaceStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const refresh = useCallback(() => {
    invoke<MarketplaceStatus>("lingmiao_plugin_status")
      .then(setData)
      .catch((e) => setLogs((l) => [...l, `状态读取失败: ${String(e)}`]));
  }, []);

  useEffect(() => {
    refresh();
    const un = listen<{ label: string; ok: boolean; detail: string }>("lingmiao-market-progress", (e) => {
      setLogs((l) => [
        ...l,
        `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`,
      ]);
    });
    return () => {
      un.then((f) => f());
    };
  }, [refresh]);

  const onAction = useCallback(
    async (plugin: string, action: "install" | "enable" | "disable") => {
      setBusy(true);
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_plugin_action", { req: { plugin, action } });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${action} ${plugin}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${action} ${plugin}: ${String(e)}`]);
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const updateMarket = useCallback(
    async (name: string) => {
      // remove+add 会卸载该市场下已装插件，操作前确认
      const ok = window.confirm(
        `重新添加市场「${name}」会先移除再添加，期间该市场下已安装的插件会被卸载，需重新安装。确定继续？`,
      );
      if (!ok) return;
      setBusy(true);
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_marketplace_update", { name });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} 重新添加市场 ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ 重新添加市场 ${name}: ${String(e)}`]);
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const syncAll = useCallback(async () => {
    setBusy(true);
    setLogs([]);
    try {
      await invoke("lingmiao_sync_marketplaces");
      refresh();
    } catch (e) {
      setLogs((l) => [...l, `✗ 同步失败: ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  return (
    <div style={s.lingmiaoPanelBody}>
      <div style={s.lingmiaoInputRow}>
        <div style={{ flex: 1 }}>
          <div style={s.lingmiaoSectionTitle}>插件市场</div>
        </div>
        <button style={s.lingmiaoBtn} disabled={busy} onClick={syncAll}>
          {busy ? "处理中…" : "更新全部 + 同步"}
        </button>
      </div>

      <div style={s.lingmiaoSectionTitle}>市场</div>
      {data?.marketplaces.map((m) => (
        <div key={m.name} style={s.pluginRow}>
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{m.name}</span>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => updateMarket(m.name)}>
            重新添加
          </button>
        </div>
      ))}

      <div style={s.lingmiaoSectionTitle}>插件</div>
      {data?.plugins.map((p) => (
        <PluginRow key={p.name} plugin={p} busy={busy} onAction={onAction} />
      ))}

      {logs.length > 0 ? <pre style={s.initLogBox}>{logs.join("\n")}</pre> : null}
    </div>
  );
}
