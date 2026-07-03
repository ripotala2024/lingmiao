import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Sparkles, ChevronDown, Search } from "lucide-react";
import type { ClaudeSkillInfo } from "../../types";
import { interleaveSkillsBySource } from "../../utils";

const sx = {
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid var(--border-medium)",
    background: "var(--bg-card)",
    color: "var(--text-primary)",
    fontSize: 12,
    cursor: "pointer",
  } as React.CSSProperties,
  content: {
    width: 320,
    maxHeight: 360,
    overflowY: "auto",
    padding: 6,
    borderRadius: 8,
    border: "1px solid var(--border-medium)",
    background: "var(--bg-card)",
    boxShadow: "var(--shadow-popover)",
    zIndex: 2000,
  } as React.CSSProperties,
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "4px 6px",
    marginBottom: 4,
    borderBottom: "1px solid var(--border-dim)",
  } as React.CSSProperties,
  search: {
    flex: 1,
    border: "none",
    outline: "none",
    background: "transparent",
    color: "var(--text-primary)",
    fontSize: 12,
  } as React.CSSProperties,
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    padding: "6px 8px",
    borderRadius: 6,
    cursor: "pointer",
  } as React.CSSProperties,
  itemName: { fontSize: 12, color: "var(--text-primary)", fontWeight: 500 } as React.CSSProperties,
  itemDesc: {
    fontSize: 11,
    color: "var(--text-muted)",
    marginTop: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical" as const,
  } as React.CSSProperties,
  badge: {
    fontSize: 10,
    color: "var(--text-muted)",
    border: "1px solid var(--border-dim)",
    borderRadius: 4,
    padding: "0 4px",
    marginLeft: 6,
  } as React.CSSProperties,
  empty: { padding: 12, fontSize: 12, color: "var(--text-muted)", textAlign: "center" } as React.CSSProperties,
};

export function SkillSelector({
  skills,
  onPick,
}: {
  skills: ClaudeSkillInfo[];
  onPick: (slashName: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    // 剥掉用户习惯性键入的前导 `/`：plugin 技能 slashName 形如 `/owner:name`，
    // 若按字面 `/xxx` 子串匹配，命名空间技能（前导 `/` 后是 owner 而非技能名）永远命中不了
    const q = query.trim().toLowerCase().replace(/^\/+/, "");
    const base = !q
      ? skills
      : skills.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.slashName.toLowerCase().includes(q) ||
            (s.description ?? "").toLowerCase().includes(q),
        );
    // 按来源交错，避免数量庞大的 aib 插件独占列表顶部把其他来源顶到看不见
    return interleaveSkillsBySource(base);
  }, [skills, query]);

  function pick(slashName: string) {
    onPick(slashName);
    setOpen(false);
    setQuery("");
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" style={sx.trigger} title="插入技能引用">
          <Sparkles size={13} />
          <span>技能</span>
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content style={sx.content} sideOffset={6} align="start">
          <div style={sx.searchRow}>
            <Search size={13} color="var(--text-muted)" />
            <input
              style={sx.search}
              placeholder="搜索技能..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          {filtered.length === 0 ? (
            <div style={sx.empty}>
              {skills.length === 0 ? "未发现可用技能" : "无匹配技能"}
            </div>
          ) : (
            filtered.map((s) => (
              <div
                key={s.slashName}
                style={sx.item}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                onClick={() => pick(s.slashName)}
              >
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={sx.itemName}>
                    {s.slashName}
                    <span style={sx.badge}>{s.source}</span>
                  </span>
                  {s.description && <div style={sx.itemDesc}>{s.description}</div>}
                </span>
              </div>
            ))
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
