import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Icons from "lucide-react";
import type { AgentType } from "../../types";
import { QUICK_SKILLS, buildSkillTemplate, type QuickSkill } from "../../config/quickSkills";
import s from "../../styles";

export interface QuickSkillBarProps {
  agent: AgentType;
  /**
   * 把技能名与模板正文写进编辑区（替换原有内容）。
   * 点 chip 是显式选技能，调用方须据此关掉智能路由（否则 `/aib:go` 占着头部，
   * 用户看到的还是路由入口而不是自己挑的技能）。
   */
  onApplyTemplate: (slashName: string, body: string) => void;
}

function skillIcon(name: string): Icons.LucideIcon {
  return (Icons as unknown as Record<string, Icons.LucideIcon>)[name] ?? Icons.Sparkles;
}

/** 填法说明气泡：逐字段列出含义与候选值，省掉一次弹窗表单 */
function SkillHintBubble({ skill }: { skill: QuickSkill }) {
  return (
    <div style={s.quickSkillHint}>
      <div style={s.quickSkillHintTitle}>{skill.slashName}</div>
      <div style={s.quickSkillHintDesc}>按模板逐行补内容，用不上的行直接删掉</div>
      {skill.fields.map((f) => (
        <div key={f.label} style={s.quickSkillHintRow}>
          <span style={s.quickSkillHintLabel}>
            {f.label}
            {f.required && <span style={s.quickSkillHintRequired}> *</span>}
          </span>
          {(f.hint || f.options) && (
            <span style={s.quickSkillHintValue}>
              {f.hint}
              {f.options && `${f.hint ? "；" : ""}可选 ${f.options.join(" / ")}`}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function QuickSkillBar({ agent, onApplyTemplate }: QuickSkillBarProps) {
  // 气泡只跟随鼠标悬停的那一个 chip，避免多个同时展开
  const [hintId, setHintId] = useState<string | null>(null);

  const visible = useMemo(
    () => QUICK_SKILLS.filter((sk) => !sk.agentFilter || sk.agentFilter.includes(agent)),
    [agent],
  );

  if (agent === "codex") return null;

  function pick(sk: QuickSkill) {
    setHintId(null);
    onApplyTemplate(sk.slashName, buildSkillTemplate(sk));
  }

  return (
    <div style={s.quickSkillBar}>
      {visible.map((sk) => {
        const Icon = skillIcon(sk.icon);
        return (
          <Popover.Root key={sk.id} open={hintId === sk.id}>
            <Popover.Anchor asChild>
              <button
                type="button"
                className="quick-skill-chip"
                style={s.quickSkillChip}
                onClick={() => pick(sk)}
                onMouseEnter={() => setHintId(sk.id)}
                onMouseLeave={() => setHintId((prev) => (prev === sk.id ? null : prev))}
                onFocus={() => setHintId(sk.id)}
                onBlur={() => setHintId((prev) => (prev === sk.id ? null : prev))}
              >
                <Icon size={13} />
                {sk.label}
              </button>
            </Popover.Anchor>
            <Popover.Portal>
              <Popover.Content
                style={s.quickSkillHintPanel}
                sideOffset={6}
                align="start"
                side="bottom"
                onOpenAutoFocus={(e) => e.preventDefault()}
              >
                <SkillHintBubble skill={sk} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
    </div>
  );
}
