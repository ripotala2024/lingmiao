import { useState } from "react";
import * as Icons from "lucide-react";
import type { AgentType } from "../../types";
import { QUICK_SKILLS, type QuickSkill } from "../../config/quickSkills";
import { QuickSkillDialog } from "./QuickSkillDialog";
import s from "../../styles";

export interface QuickSkillBarProps {
  agent: AgentType;
  projectPath: string;
  onPickPrompt: (fullPrompt: string) => void;
  optimize?: (raw: string) => Promise<string>;
}

export function QuickSkillBar({ agent, projectPath, onPickPrompt, optimize }: QuickSkillBarProps) {
  const [active, setActive] = useState<QuickSkill | null>(null);

  if (agent === "codex") return null;

  const visible = QUICK_SKILLS.filter((sk) => !sk.agentFilter || sk.agentFilter.includes(agent));

  return (
    <div style={s.quickSkillBar}>
      {visible.map((sk) => {
        const Icon = (Icons as unknown as Record<string, Icons.LucideIcon>)[sk.icon] ?? Icons.Sparkles;
        return (
          <button
            key={sk.id}
            type="button"
            style={s.quickSkillChip}
            onClick={() => setActive(sk)}
          >
            <Icon size={13} />
            {sk.label}
          </button>
        );
      })}
      {active && (
        <QuickSkillDialog
          skill={active}
          projectPath={projectPath}
          optimize={optimize}
          onSubmit={(p) => {
            onPickPrompt(p);
            setActive(null);
          }}
          onClose={() => setActive(null)}
        />
      )}
    </div>
  );
}
