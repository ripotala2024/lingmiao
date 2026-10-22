import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Zap } from "lucide-react";
import { useI18n } from "../../i18n";
import s from "../../styles";
import type { AgentModelCatalog, AgentModelOption } from "../app-settings/types";

type PickerView = "settings" | "models" | "efforts";

/**
 * Claude 把 1M 上下文编码成模型名后缀（`claude-opus-5-5[1m]`），没有独立 CLI flag。
 * 所以 1M 态直接活在 `task.model` 字符串里：不新增 Task 字段，`--model` 原样带过去，
 * 也就不会像设置面板那套三档模型一样写进全局 `~/.claude/settings.json`。
 */
const LONG_CONTEXT_SUFFIX = "[1m]";

export function stripLongContext(model: string): string {
  return model.endsWith(LONG_CONTEXT_SUFFIX)
    ? model.slice(0, -LONG_CONTEXT_SUFFIX.length)
    : model;
}

export function withLongContext(model: string, enabled: boolean): string {
  const base = stripLongContext(model);
  return enabled ? `${base}${LONG_CONTEXT_SUFFIX}` : base;
}

function optionLabel(option: AgentModelOption): string {
  return option.label || option.model;
}

export function TaskModelSelector({
  catalog,
  model,
  reasoningEffort,
  defaultModel,
  onSetModel,
  onSetReasoningEffort,
}: {
  catalog: AgentModelCatalog;
  model?: string;
  reasoningEffort?: string;
  /** 传入时取消「智能体默认」档：未选模型即视为选中该值 */
  defaultModel?: string;
  onSetModel: (model: string | undefined) => void;
  onSetReasoningEffort: (effort: string | undefined) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PickerView>("settings");
  // 列表与选中态都按去掉 [1m] 的基名比较；1M 只是同一个模型的一种开关态。
  // defaultModel 存在时没有「智能体默认」这一档：未选等于选它。
  const effectiveModel = model ?? defaultModel;
  const baseModel = effectiveModel ? stripLongContext(effectiveModel) : undefined;
  const use1m = !!effectiveModel && effectiveModel !== baseModel;
  const options = useMemo(() => {
    if (!baseModel || catalog.models.some((option) => option.model === baseModel)) {
      return catalog.models;
    }
    return [...catalog.models, { model: baseModel, reasoningEfforts: [] }];
  }, [catalog.models, baseModel]);
  const selectedOption = options.find((option) => option.model === baseModel);
  const efforts = useMemo(() => {
    const configured = selectedOption?.reasoningEfforts ?? [];
    if (!reasoningEffort || configured.includes(reasoningEffort)) return configured;
    return [...configured, reasoningEffort];
  }, [reasoningEffort, selectedOption]);

  if (options.length === 0 && !effectiveModel) return null;

  const modelLabel = selectedOption ? optionLabel(selectedOption) : t("newTask.modelDefault");
  const effortLabel = reasoningEffort || t("newTask.reasoningEffortAuto");
  const triggerLabel = [modelLabel, use1m ? "1M" : null, reasoningEffort]
    .filter(Boolean)
    .join(" ");

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setView("settings");
  }

  function selectModel(nextModel: string | undefined) {
    const nextOption = options.find((option) => option.model === nextModel);
    // 换到不支持 1M 的模型时必须丢掉 [1m]，否则会发出 claude 不认的模型名
    const keep1m = use1m && !!nextOption?.supports1m;
    onSetModel(nextModel ? withLongContext(nextModel, keep1m) : undefined);
    if (
      reasoningEffort &&
      (!nextOption || !nextOption.reasoningEfforts.includes(reasoningEffort))
    ) {
      onSetReasoningEffort(undefined);
    }
    setView("settings");
  }

  function toggle1m() {
    if (!baseModel) return;
    onSetModel(withLongContext(baseModel, !use1m));
  }

  /** 有 defaultModel 时不渲染「智能体默认」项——未选即为默认，列表里再给一档是冗余的 */
  const showAgentDefaultRow = !defaultModel;

  function selectEffort(nextEffort: string | undefined) {
    onSetReasoningEffort(nextEffort);
    setView("settings");
  }

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          style={
            open ? s.taskModelCompactTriggerOpen : s.taskModelCompactTrigger
          }
          aria-label={`${t("newTask.model")}: ${triggerLabel}`}
          /* 带 [1m] 时 title 显示实际发给 --model 的完整字符串 */
          title={selectedOption ? model : undefined}
        >
          <Zap size={15} strokeWidth={2.2} fill="currentColor" style={s.taskModelCompactIcon} />
          <span style={s.taskModelCompactName}>{modelLabel}</span>
          {use1m && <span style={s.taskModelCompact1m}>1M</span>}
          {reasoningEffort && (
            <span style={s.taskModelCompactEffort}>{reasoningEffort}</span>
          )}
          <ChevronDown size={14} strokeWidth={2.2} style={s.taskModelCompactChevron} />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          style={s.taskModelPopoverContent}
        >
          {view === "settings" && (
            <div style={s.taskModelSettingsList}>
              <button
                type="button"
                className="branch-popover-item"
                style={s.taskModelSettingsRow}
                onClick={() => setView("models")}
              >
                <span style={s.taskModelSettingsLabel}>{t("newTask.model")}</span>
                <span style={s.taskModelSettingsTrailing}>
                  <span style={s.taskModelSettingsValue}>{modelLabel}</span>
                  <ChevronRight size={14} strokeWidth={2} />
                </span>
              </button>

              <button
                type="button"
                className="branch-popover-item"
                style={
                  efforts.length > 0
                    ? s.taskModelSettingsRow
                    : s.taskModelSettingsRowDisabled
                }
                disabled={efforts.length === 0}
                onClick={() => setView("efforts")}
              >
                <span style={s.taskModelSettingsLabel}>
                  {t("newTask.reasoningEffort")}
                </span>
                <span style={s.taskModelSettingsTrailing}>
                  <span style={s.taskModelSettingsValue}>{effortLabel}</span>
                  <ChevronRight size={14} strokeWidth={2} />
                </span>
              </button>

              {selectedOption?.supports1m && (
                <button
                  type="button"
                  className="branch-popover-item"
                  style={s.taskModelSettingsRow}
                  role="switch"
                  aria-checked={use1m}
                  onClick={toggle1m}
                >
                  <span style={s.taskModelSettingsLabel}>
                    {t("newTask.longContext")}
                  </span>
                  <span style={s.taskModelSettingsTrailing}>
                    <span style={s.taskModelSettingsValue}>
                      {use1m ? t("common.on") : t("common.off")}
                    </span>
                    {use1m && <Check size={14} strokeWidth={2.2} />}
                  </span>
                </button>
              )}
            </div>
          )}

          {view === "models" && (
            <>
              <button
                type="button"
                className="branch-popover-item"
                style={s.taskModelSubmenuHeader}
                onClick={() => setView("settings")}
              >
                <ChevronLeft size={14} strokeWidth={2} />
                <span>{t("newTask.model")}</span>
              </button>
              <div style={s.taskModelPopoverSeparator} />
              <div style={s.taskModelPopoverList}>
                {showAgentDefaultRow && (
                  <button
                    type="button"
                    className="branch-popover-item"
                    style={!baseModel ? s.taskModelPopoverItemSelected : s.taskModelPopoverItem}
                    aria-pressed={!baseModel}
                    onClick={() => selectModel(undefined)}
                  >
                    <span style={s.taskModelPopoverItemBody}>
                      <span style={s.taskModelPopoverItemName}>
                        {t("newTask.modelDefault")}
                      </span>
                    </span>
                    {!baseModel && <Check size={14} strokeWidth={2.2} />}
                  </button>
                )}

                {options.map((option) => {
                  const selected = option.model === baseModel;
                  return (
                    <button
                      key={option.model}
                      type="button"
                      className="branch-popover-item"
                      style={
                        selected ? s.taskModelPopoverItemSelected : s.taskModelPopoverItem
                      }
                      aria-pressed={selected}
                      onClick={() => selectModel(option.model)}
                    >
                      <span style={s.taskModelPopoverItemBody}>
                        <span style={s.taskModelPopoverItemName}>{optionLabel(option)}</span>
                        {option.label && option.label !== option.model && (
                          <span style={s.taskModelPopoverItemMeta}>{option.model}</span>
                        )}
                      </span>
                      {selected && <Check size={14} strokeWidth={2.2} />}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {view === "efforts" && (
            <>
              <button
                type="button"
                className="branch-popover-item"
                style={s.taskModelSubmenuHeader}
                onClick={() => setView("settings")}
              >
                <ChevronLeft size={14} strokeWidth={2} />
                <span>{t("newTask.reasoningEffort")}</span>
              </button>
              <div style={s.taskModelPopoverSeparator} />
              <div style={s.taskModelPopoverList}>
                <button
                  type="button"
                  className="branch-popover-item"
                  style={
                    !reasoningEffort
                      ? s.taskModelPopoverItemSelected
                      : s.taskModelPopoverItem
                  }
                  aria-pressed={!reasoningEffort}
                  onClick={() => selectEffort(undefined)}
                >
                  <span>{t("newTask.reasoningEffortAuto")}</span>
                  {!reasoningEffort && <Check size={14} strokeWidth={2.2} />}
                </button>
                {efforts.map((effort) => {
                  const selected = effort === reasoningEffort;
                  return (
                    <button
                      key={effort}
                      type="button"
                      className="branch-popover-item"
                      style={
                        selected ? s.taskModelPopoverItemSelected : s.taskModelPopoverItem
                      }
                      aria-pressed={selected}
                      onClick={() => selectEffort(effort)}
                    >
                      <span>{effort}</span>
                      {selected && <Check size={14} strokeWidth={2.2} />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
