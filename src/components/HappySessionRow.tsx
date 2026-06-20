import { memo } from "react";
import { Square } from "lucide-react";
import { panels } from "../styles/panels";

export interface HappySession {
  id: string;
  title: string | null;
  project_path: string;
  machine_id: string;
  host: string;
  active: boolean;
  flavor: string | null;
  lifecycle_state: string;
}

interface HappySessionRowProps {
  session: HappySession;
  // 「全部」模式下副标题需前缀项目名
  showProject: boolean;
  stopLabel: string;
  // 派生状态文案：运行中 / 已归档 / 已停止
  statusText: string;
  onStop: (id: string) => void;
}

// 取路径 basename 作为项目名展示
function basename(p: string): string {
  const trimmed = p.replace(/[/\\]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function HappySessionRowImpl({
  session,
  showProject,
  stopLabel,
  statusText,
  onStop,
}: HappySessionRowProps) {
  const projectName = basename(session.project_path);
  // 主标题：真标题优先，缺失回退「项目名 · 短id」
  const title = session.title ?? `${projectName} · ${session.id.slice(0, 6)}`;
  const flavorPart = session.flavor ? `${session.flavor} · ` : "";
  // 状态用派生文案（基于 active），不直接信 lifecycle_state——进程异常退出时它会卡在 running
  const sub = showProject
    ? `${projectName} · ${flavorPart}${statusText}`
    : `${flavorPart}${statusText}`;

  return (
    <div style={panels.happyRow}>
      {session.active && <span style={panels.happyDot} aria-hidden />}
      <div style={panels.happyRowMain}>
        <div style={panels.happyRowTitle}>{title}</div>
        <div style={panels.happyRowSub}>{sub}</div>
      </div>
      {session.active && (
        <button onClick={() => onStop(session.id)} title={stopLabel} style={panels.happyStopButton}>
          <Square size={12} />
        </button>
      )}
    </div>
  );
}

export const HappySessionRow = memo(HappySessionRowImpl);
