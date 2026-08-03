import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Icons from "lucide-react";
import type { AgentType } from "../../types";
import { QUICK_SKILLS, type QuickSkill } from "../../config/quickSkills";
import { QuickSkillDialog } from "./QuickSkillDialog";
import { useI18n } from "../../i18n";
import s from "../../styles";

export interface QuickSkillBarProps {
  agent: AgentType;
  projectPath: string;
  /** 智能路由开启时 chip 不再插自身 slashName，只插结构化正文，把头部让给 /aib:go */
  autoRoute: boolean;
  onPickPrompt: (fullPrompt: string) => void;
  optimize?: (raw: string) => Promise<string>;
}

function skillIcon(name: string): Icons.LucideIcon {
  return (Icons as unknown as Record<string, Icons.LucideIcon>)[name] ?? Icons.Sparkles;
}

export function QuickSkillBar({
  agent,
  projectPath,
  autoRoute,
  onPickPrompt,
  optimize,
}: QuickSkillBarProps) {
  const { t } = useI18n();
  const [active, setActive] = useState<QuickSkill | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const { primary, overflow } = useMemo(() => {
    const visible = QUICK_SKILLS.filter(
      (sk) => !sk.agentFilter || sk.agentFilter.includes(agent),
    );
    return {
      primary: visible.filter((sk) => sk.primary),
      overflow: visible.filter((sk) => !sk.primary),
    };
  }, [agent]);

  if (agent === "codex") return null;

  function pick(sk: QuickSkill) {
    setMoreOpen(false);
    setActive(sk);
  }

  return (
    <div style={s.quickSkillBar}>
      {primary.map((sk) => {
        const Icon = skillIcon(sk.icon);
        return (
          <button
            key={sk.id}
            type="button"
            className="quick-skill-chip"
            style={s.quickSkillChip}
            onClick={() => pick(sk)}
          >
            <Icon size={13} />
            {sk.label}
          </button>
        );
      })}

      {overflow.length > 0 && (
        <Popover.Root open={moreOpen} onOpenChange={setMoreOpen}>
          <Popover.Trigger asChild>
            <button type="button" className="quick-skill-chip" style={s.quickSkillChip}>
              {t("newTask.quickSkillMore")}
              <Icons.ChevronDown size={12} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content style={s.quickSkillMorePanel} sideOffset={6} align="start">
              {overflow.map((sk) => {
                const Icon = skillIcon(sk.icon);
                return (
                  <button
                    key={sk.id}
                    type="button"
                    className="quick-skill-more-item"
                    style={s.quickSkillMoreItem}
                    onClick={() => pick(sk)}
                  >
                    <Icon size={13} />
                    {sk.label}
                  </button>
                );
              })}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      {active && (
        <QuickSkillDialog
          skill={active}
          projectPath={projectPath}
          autoRoute={autoRoute}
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
