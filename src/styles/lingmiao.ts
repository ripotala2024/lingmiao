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

} satisfies Record<string, React.CSSProperties>;
