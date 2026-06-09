import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface CmdResult { ok: boolean; stdout: string; stderr: string; }
type Status = "idle" | "running" | "ok" | "error";

interface Step {
  key: string;
  label: string;
  command: string;          // tauri 命令名
  emitsProgress?: boolean;  // true=经事件推进度，无单一 CmdResult 返回
}

const STEPS: Step[] = [
  { key: "git", label: "Git 残留清理", command: "lingmiao_init_cleanup_git" },
  { key: "npm", label: "npm 全局包", command: "lingmiao_init_npm_packages", emitsProgress: true },
  { key: "market", label: "插件市场 + 默认插件", command: "lingmiao_sync_marketplaces", emitsProgress: true },
  { key: "browser", label: "agent-browser", command: "lingmiao_init_agent_browser" },
  { key: "rtk", label: "RTK Token 压缩", command: "lingmiao_init_rtk" },
  { key: "lsp", label: "LSP 环境", command: "lingmiao_init_lsp", emitsProgress: true },
];

export function LingmiaoInitPanel() {
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [runningAll, setRunningAll] = useState(false);

  useEffect(() => {
    const handlers = ["lingmiao-init-progress", "lingmiao-market-progress"].map((ev) =>
      listen<{ label: string; ok: boolean; detail: string }>(ev, (e) => {
        setLogs((l) => [...l, `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`]);
      })
    );
    return () => { handlers.forEach((h) => h.then((f) => f())); };
  }, []);

  const runStep = async (step: Step): Promise<boolean> => {
    setStatus((s) => ({ ...s, [step.key]: "running" }));
    try {
      if (step.emitsProgress) {
        await invoke(step.command);
        // 事件流步骤：后端 Result 仅在崩溃时 reject，子步骤失败不影响此处状态；具体成败见下方日志
        setStatus((s) => ({ ...s, [step.key]: "ok" }));
        return true;
      }
      const r = await invoke<CmdResult>(step.command);
      setStatus((s) => ({ ...s, [step.key]: r.ok ? "ok" : "error" }));
      setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${step.label}: ${r.ok ? r.stdout.slice(0, 200) : r.stderr.slice(0, 200)}`]);
      return r.ok;
    } catch (e) {
      setStatus((s) => ({ ...s, [step.key]: "error" }));
      const msg = e instanceof Error ? e.message : String(e);
      setLogs((l) => [...l, `✗ ${step.label}: ${msg}`]);
      return false;
    }
  };

  const runAll = async () => {
    setRunningAll(true);
    setLogs([]);
    for (const step of STEPS) {
      await runStep(step);
    }
    setRunningAll(false);
  };

  const dot = (st: Status) =>
    st === "ok" ? "#3fb950" : st === "error" ? "#f85149" : st === "running" ? "#d29922" : "var(--border-dim)";

  return (
    <div key="lingmiao-init" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>环境初始化</div>
        <button onClick={runAll} disabled={runningAll} style={{ padding: "6px 14px" }}>
          {runningAll ? "执行中…" : "一键全跑"}
        </button>
      </div>

      {STEPS.map((step) => (
        <div key={step.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: dot(status[step.key] ?? "idle") }} />
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{step.label}</span>
          <button onClick={() => runStep(step)} disabled={runningAll || status[step.key] === "running"} style={{ padding: "4px 10px", fontSize: 12 }}>
            执行
          </button>
        </div>
      ))}

      {logs.length > 0 && (
        <pre style={{ fontSize: 11, background: "var(--bg-sidebar)", padding: 10, borderRadius: 6, overflow: "auto", maxHeight: 260, color: "var(--text-primary)" }}>
          {logs.join("\n")}
        </pre>
      )}
    </div>
  );
}
