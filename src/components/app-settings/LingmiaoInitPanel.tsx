import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LingmiaoCmdResult } from "../../types";
import { InitStepList, type InitStep } from "./lingmiao-init/InitStepList";
import { InitStepDetail } from "./lingmiao-init/InitStepDetail";

type Status = "idle" | "running" | "ok" | "error";

export function LingmiaoInitPanel() {
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [selected, setSelected] = useState<InitStep | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const handlers = ["lingmiao-init-progress", "lingmiao-market-progress"].map((ev) =>
      listen<{ label: string; ok: boolean; detail: string }>(ev, (e) => {
        setLogs((l) => [
          ...l,
          `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`,
        ]);
      }),
    );
    return () => {
      handlers.forEach((h) => h.then((f) => f()));
    };
  }, []);

  const runStep = async (step: InitStep) => {
    setRunning(true);
    setLogs([]);
    setStatus((s) => ({ ...s, [step.key]: "running" }));
    try {
      if (step.emitsProgress) {
        await invoke(step.command);
        setStatus((s) => ({ ...s, [step.key]: "ok" }));
      } else {
        const r = await invoke<LingmiaoCmdResult>(step.command);
        setStatus((s) => ({ ...s, [step.key]: r.ok ? "ok" : "error" }));
        setLogs((l) => [
          ...l,
          `${r.ok ? "✓" : "✗"} ${step.label}: ${r.ok ? r.stdout.slice(0, 200) : r.stderr.slice(0, 200)}`,
        ]);
      }
    } catch (e) {
      setStatus((s) => ({ ...s, [step.key]: "error" }));
      setLogs((l) => [...l, `✗ ${step.label}: ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      setRunning(false);
    }
  };

  if (selected) {
    return (
      <InitStepDetail
        step={selected}
        running={running}
        logs={logs}
        onRun={runStep}
        onBack={() => {
          setSelected(null);
          setLogs([]);
        }}
      />
    );
  }
  return (
    <InitStepList
      status={status}
      onOpen={(step) => {
        setSelected(step);
        setLogs([]);
      }}
    />
  );
}
