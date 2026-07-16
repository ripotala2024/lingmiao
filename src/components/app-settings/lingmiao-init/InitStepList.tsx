import s from "../../../styles";

export interface InitStep {
  key: string;
  label: string;
  command: string;
  emitsProgress?: boolean;
}

export const INIT_STEPS: InitStep[] = [
  { key: "git", label: "Git 残留清理", command: "lingmiao_init_cleanup_git" },
  { key: "claude", label: "Claude Code（原生安装）", command: "lingmiao_init_claude" },
  { key: "npm", label: "npm 全局包", command: "lingmiao_init_npm_packages", emitsProgress: true },
  { key: "bun", label: "Bun 运行时（记忆服务依赖）", command: "lingmiao_init_bun" },
  { key: "market", label: "插件市场 + 默认插件", command: "lingmiao_sync_marketplaces", emitsProgress: true },
  { key: "browser", label: "agent-browser", command: "lingmiao_init_agent_browser" },
  { key: "rtk", label: "RTK Token 压缩", command: "lingmiao_init_rtk" },
  { key: "rg", label: "ripgrep (rg)", command: "lingmiao_init_rg" },
  { key: "lsp", label: "LSP 环境", command: "lingmiao_init_lsp", emitsProgress: true },
];

type Status = "idle" | "running" | "ok" | "error";

const dot = (st: Status) =>
  st === "ok" ? "#3fb950" : st === "error" ? "#f85149" : st === "running" ? "#d29922" : "var(--border-dim)";

export function InitStepList({
  status,
  onOpen,
}: {
  status: Record<string, Status>;
  onOpen: (step: InitStep) => void;
}) {
  return (
    <div style={s.lingmiaoPanelBody}>
      <div style={s.lingmiaoSectionTitle}>环境初始化</div>
      <div style={s.lingmiaoHint}>点击步骤查看将执行的细节，确认后再执行。</div>
      {INIT_STEPS.map((step) => (
        <button key={step.key} style={s.initStepRow} onClick={() => onOpen(step)}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: dot(status[step.key] ?? "idle") }} />
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)", textAlign: "left" }}>{step.label}</span>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>查看详情 ›</span>
        </button>
      ))}
    </div>
  );
}
