import { Sparkles } from "lucide-react";
import type { ClaudeSkillInfo } from "../../types";
import s from "../../styles";

export function SkillMentionPopover({
  skills,
  index,
  onSelect,
  onSetIndex,
}: {
  skills: ClaudeSkillInfo[];
  index: number;
  onSelect: (slashName: string) => void;
  onSetIndex: (index: number) => void;
}) {
  return (
    <div style={s.mentionDropdown}>
      {skills.map((skill, i) => (
        <div
          key={skill.slashName}
          style={{
            ...s.mentionOption,
            background: i === index ? "var(--accent-subtle)" : "transparent",
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(skill.slashName);
          }}
          onMouseEnter={() => onSetIndex(i)}
        >
          <span style={{ color: "var(--text-hint)", flexShrink: 0, display: "flex" }}>
            <Sparkles size={12} />
          </span>
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={s.mentionOptionName}>{skill.slashName}</span>
              <span
                style={{
                  fontSize: 10,
                  color: "var(--text-muted)",
                  border: "1px solid var(--border-dim)",
                  borderRadius: 4,
                  padding: "0 4px",
                  flexShrink: 0,
                }}
              >
                {skill.source}
              </span>
            </span>
            {skill.description && (
              <span
                style={{
                  display: "block",
                  fontSize: 11.5,
                  color: "var(--text-hint)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginTop: 1,
                }}
              >
                {skill.description}
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
