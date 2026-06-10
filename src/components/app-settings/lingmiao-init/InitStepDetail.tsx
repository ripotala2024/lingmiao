import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { StepDetail } from "../../../types";
import s from "../../../styles";
import type { InitStep } from "./InitStepList";

export function InitStepDetail({
  step,
  running,
  logs,
  onRun,
  onBack,
}: {
  step: InitStep;
  running: boolean;
  logs: string[];
  onRun: (step: InitStep) => void;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<StepDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    invoke<StepDetail>("lingmiao_init_step_detail", { step: step.key })
      .then(setDetail)
      .catch((e) => setErr(String(e)));
  }, [step.key]);

  return (
    <div style={s.lingmiaoPanelBody}>
      <button style={s.lingmiaoBtn} onClick={onBack}>‹ 返回</button>
      <div style={s.lingmiaoSectionTitle}>{detail?.label ?? step.label}</div>
      {detail ? <div style={s.lingmiaoHint}>{detail.description}</div> : null}
      {err ? <div style={s.skillsPanelError}>{err}</div> : null}

      <div style={s.lingmiaoSectionTitle}>将执行的子项</div>
      <div style={s.initItemList}>
        {detail?.items.map((it, i) => (
          <div key={i} style={s.initItemRow}>
            <span style={{ fontSize: 12, color: "var(--text-primary)" }}>{it.name}</span>
            <code style={s.initItemCmd}>{it.command}</code>
          </div>
        ))}
      </div>

      <button style={s.lingmiaoBtn} onClick={() => onRun(step)} disabled={running}>
        {running ? "执行中…" : "执行"}
      </button>

      {logs.length > 0 ? <pre style={s.initLogBox}>{logs.join("\n")}</pre> : null}
    </div>
  );
}
