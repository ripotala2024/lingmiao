import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as Popover from "@radix-ui/react-popover";
import { Sparkles, Check, ChevronDown, Search } from "lucide-react";
import type { ClaudeSkillInfo } from "../../types";

const sx = {
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid var(--border)",
    background: "var(--bg-elevated)",
    color: "var(--text)",
    fontSize: 12,
    cursor: "pointer",
  } as React.CSSProperties,
  content: {
    width: 320,
    maxHeight: 360,
    overflowY: "auto",
    padding: 6,
    borderRadius: 8,
    border: "1px solid var(--border)",
    background: "var(--bg-elevated)",
    boxShadow: "var(--shadow-popover)",
    zIndex: 50,
  } as React.CSSProperties,
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "4px 6px",
    marginBottom: 4,
    borderBottom: "1px solid var(--border)",
  } as React.CSSProperties,
  search: {
    flex: 1,
    border: "none",
    outline: "none",
    background: "transparent",
    color: "var(--text)",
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
  itemName: { fontSize: 12, color: "var(--text)", fontWeight: 500 } as React.CSSProperties,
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
    border: "1px solid var(--border)",
    borderRadius: 4,
    padding: "0 4px",
    marginLeft: 6,
  } as React.CSSProperties,
  empty: { padding: 12, fontSize: 12, color: "var(--text-muted)", textAlign: "center" } as React.CSSProperties,
};

export function SkillSelector({
  projectPath,
  selected,
  onChange,
}: {
  projectPath: string;
  selected: string[]; // slashName 列表
  onChange: (next: string[]) => void;
}) {
  const [skills, setSkills] = useState<ClaudeSkillInfo[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!projectPath || loadedFor.current === projectPath) return;
    loadedFor.current = projectPath;
    invoke<ClaudeSkillInfo[]>("list_claude_skills", { projectPath })
      .then(setSkills)
      .catch(() => setSkills([]));
  }, [projectPath]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.slashName.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q),
    );
  }, [skills, query]);

  function toggle(slashName: string) {
    onChange(
      selected.includes(slashName)
        ? selected.filter((x) => x !== slashName)
        : [...selected, slashName],
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" style={sx.trigger} title="预加载技能">
          <Sparkles size={13} />
          <span>技能{selected.length > 0 ? ` (${selected.length})` : ""}</span>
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
            filtered.map((s) => {
              const checked = selected.includes(s.slashName);
              return (
                <div
                  key={s.slashName}
                  style={{
                    ...sx.item,
                    background: checked ? "var(--accent-subtle)" : "transparent",
                  }}
                  onClick={() => toggle(s.slashName)}
                >
                  <span style={{ width: 14, flexShrink: 0, marginTop: 1 }}>
                    {checked && <Check size={13} color="var(--accent)" />}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={sx.itemName}>
                      {s.slashName}
                      <span style={sx.badge}>{s.source}</span>
                    </span>
                    {s.description && <div style={sx.itemDesc}>{s.description}</div>}
                  </span>
                </div>
              );
            })
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
