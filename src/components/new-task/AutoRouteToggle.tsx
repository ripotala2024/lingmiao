import { Compass, Check } from "lucide-react";
import { AUTO_ROUTE_SLASH } from "../../config/quickSkills";
import { useI18n } from "../../i18n";
import s from "../../styles";

export interface AutoRouteToggleProps {
  checked: boolean;
  onToggle: (next: boolean) => void;
}

/**
 * 智能路由开关：勾选后提交时把 `/aib:go` 作为 prompt 头部，
 * 由 aib 的 go 技能语义判定该走哪个技能、判定 Tier，用户不必自己挑技能。
 */
export function AutoRouteToggle({ checked, onToggle }: AutoRouteToggleProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={t("newTask.autoRoute")}
      title={t("newTask.autoRouteHint", { slash: AUTO_ROUTE_SLASH })}
      className="auto-route-toggle"
      data-checked={checked ? "true" : "false"}
      style={checked ? s.autoRouteToggleChecked : s.autoRouteToggle}
      onClick={() => onToggle(!checked)}
    >
      {checked ? <Check size={13} strokeWidth={2.5} /> : <Compass size={13} />}
      <span>{t("newTask.autoRoute")}</span>
    </button>
  );
}
