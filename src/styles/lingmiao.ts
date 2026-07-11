import type React from "react";

export const lingmiao = {
  // ── 通用面板 ─────────────────────────────────────────────────────────────────
  lingmiaoPanelBody: {
    padding: 20,
    display: "flex",
    flexDirection: "column" as const,
    gap: 20,
    overflow: "auto" as const,
  },
  lingmiaoSection: { display: "flex", flexDirection: "column" as const, gap: 10 },
  lingmiaoSectionTitle: { fontSize: 14, fontWeight: 600, color: "var(--text-primary)" },
  lingmiaoLabel: { fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" },
  lingmiaoInput: {
    flex: 1,
    padding: "6px 10px",
    background: "var(--bg-input)",
    border: "1px solid var(--border-dim)",
    borderRadius: 6,
    color: "var(--text-primary)",
  },
  lingmiaoInputRow: { display: "flex", gap: 8, alignItems: "center" },
  lingmiaoBtn: { padding: "6px 14px", alignSelf: "flex-start" as const },
  lingmiaoHint: { fontSize: 11, color: "var(--text-secondary)", opacity: 0.8 },
  lingmiaoStatus: { fontSize: 12 },

  // ── 环境初始化 master-detail ─────────────────────────────────────────────────
  initStepRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    background: "var(--bg-input)",
    border: "1px solid var(--border-dim)",
    borderRadius: 6,
    cursor: "pointer",
    width: "100%",
  },
  initItemList: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 6,
    maxHeight: 240,
    overflow: "auto" as const,
  },
  initItemRow: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 2,
    padding: "6px 8px",
    background: "var(--bg-sidebar)",
    borderRadius: 4,
  },
  initItemCmd: {
    fontSize: 11,
    fontFamily: "var(--font-mono)",
    color: "var(--text-secondary)",
    wordBreak: "break-all" as const,
  },
  initLogBox: {
    fontSize: 11,
    background: "var(--bg-sidebar)",
    padding: 10,
    borderRadius: 6,
    overflow: "auto" as const,
    maxHeight: 260,
    color: "var(--text-primary)",
  },

  // ── 插件市场 ─────────────────────────────────────────────────────────────────
  pluginRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    background: "var(--bg-input)",
    border: "1px solid var(--border-dim)",
    borderRadius: 6,
  },

  // ── 记忆管理面板（claude-mem worker）────────────────────────────────────────
  memPanel: {
    width: "100%",
    height: "100%",
    flexDirection: "column" as const,
    background: "var(--bg-sidebar)",
  },
  memHeader: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "8px 12px",
    borderBottom: "1px solid var(--border-dim)",
  },
  memTitle: { fontSize: 13, fontWeight: 600, color: "var(--text-primary)" },
  memVersionBadge: {
    fontSize: 11,
    fontFamily: "var(--font-mono)",
    color: "var(--text-secondary)",
    padding: "2px 6px",
    background: "var(--bg-input)",
    border: "1px solid var(--border-dim)",
    borderRadius: 4,
  },
  memVersionStale: {
    fontSize: 11,
    fontFamily: "var(--font-mono)",
    color: "var(--text-error, #f85149)",
    padding: "2px 6px",
    border: "1px solid var(--text-error, #f85149)",
    borderRadius: 4,
  },
  memHeaderSpacer: { flex: 1 },
  memRestartBtn: { padding: "4px 12px", fontSize: 12 },
  memInfoText: { padding: 16, fontSize: 12, color: "var(--text-secondary)" },
  memErrorText: { padding: 16, fontSize: 12, color: "var(--text-error, #f85149)" },
  memFrame: { flex: 1, border: "none", width: "100%" },
} satisfies Record<string, React.CSSProperties>;
