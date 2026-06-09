import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface CmdResult { ok: boolean; stdout: string; stderr: string; }
interface StepProgress { label: string; ok: boolean; detail: string; }

export function LingmiaoMarketplacePanel() {
  const [list, setList] = useState<string>("");
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<StepProgress[]>([]);

  const refresh = () => {
    invoke<CmdResult>("lingmiao_marketplace_list")
      .then((r) => setList(r.stdout || r.stderr))
      .catch((e) => setList(String(e)));
  };

  useEffect(() => {
    refresh();
    const un = listen<StepProgress>("lingmiao-market-progress", (e) => {
      setProgress((p) => [...p, e.payload]);
    });
    return () => { un.then((f) => f()); };
  }, []);

  const sync = async () => {
    setSyncing(true);
    setProgress([]);
    try {
      await invoke("lingmiao_sync_marketplaces");
      refresh();
    } catch (e) {
      setProgress((p) => [...p, { label: "错误", ok: false, detail: String(e) }]);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div key="lingmiao-market" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>插件市场</div>
      <button onClick={sync} disabled={syncing} style={{ padding: "6px 14px", alignSelf: "flex-start" }}>
        {syncing ? "同步中…" : "更新全部市场 + 同步插件"}
      </button>

      {progress.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflow: "auto" }}>
          {progress.map((p, i) => (
            <div key={i} style={{ fontSize: 12, color: p.ok ? "var(--text-success, #3fb950)" : "var(--text-error, #f85149)" }}>
              {p.ok ? "✓" : "✗"} {p.label}
              {!p.ok && p.detail ? <span style={{ opacity: 0.8 }}>：{p.detail.slice(0, 200)}</span> : null}
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginTop: 8 }}>已添加市场</div>
      <pre style={{ fontSize: 11, background: "var(--bg-sidebar)", padding: 10, borderRadius: 6, overflow: "auto", maxHeight: 240, color: "var(--text-primary)" }}>
        {list || "（点击上方按钮同步）"}
      </pre>
    </div>
  );
}
