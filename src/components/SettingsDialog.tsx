import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as RadixSelect from "@radix-ui/react-select";
import { X, FolderOpen, ChevronDown, Check, Plus, Trash2, Sparkles } from "lucide-react";
import { permissionModeLabel, type PermissionMode, type AgentType } from "../types";
import { useI18n } from "../i18n";
import s from "../styles";

interface ScriptConfig {
  name: string;
  mac_command: string;
  win_command: string;
}

interface ProjectConfig {
  agent: {
    default: string;
    default_permission_mode: string;
    prompt_prefix: string;
  };
  git: {
    commit_prompt: string;
    commit_message_timeout_secs?: number;
  };
  scripts?: ScriptConfig[];
}

const PERMISSION_MODES: PermissionMode[] = ["ask", "auto_edit", "full_access"];
const MIN_COMMIT_MESSAGE_TIMEOUT_SECS = 1;
const MAX_COMMIT_MESSAGE_TIMEOUT_SECS = 120;
const DEFAULT_COMMIT_MESSAGE_TIMEOUT_SECS = 15;

type NavKey = "project";

const NAV_ITEMS: Array<{ key: NavKey; label: string }> = [
  { key: "project", label: "settings.projectSettings" },
];

function Select({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);

  return (
    <RadixSelect.Root value={value} onValueChange={onChange} open={open} onOpenChange={setOpen}>
      <RadixSelect.Trigger aria-label={current?.label ?? value} style={s.settingsSelectTrigger}>
        <RadixSelect.Value>{current?.label ?? value}</RadixSelect.Value>
        <RadixSelect.Icon asChild>
          <ChevronDown size={13} style={open ? s.settingsSelectIconOpen : s.settingsSelectIcon} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content position="popper" sideOffset={4} style={s.settingsSelectContent}>
          <RadixSelect.Viewport style={s.settingsSelectViewport}>
            {options.map((opt) => {
              const selected = opt.value === value;

              return (
                <RadixSelect.Item
                  key={opt.value}
                  value={opt.value}
                  className="radix-select-item"
                  style={selected ? s.settingsSelectOptionSelected : s.settingsSelectOption}
                >
                  <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                  <RadixSelect.ItemIndicator style={s.settingsSelectIndicator}>
                    <Check size={13} style={s.settingsSelectCheck} />
                  </RadixSelect.ItemIndicator>
                </RadixSelect.Item>
              );
            })}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}

function ProjectSettings({ projectPath, onClose }: { projectPath: string; onClose: () => void }) {
  const { t } = useI18n();
  const [config, setConfig] = useState<ProjectConfig | null>(null);
  const [agentDefault, setAgentDefault] = useState("claude");
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<PermissionMode>("ask");
  const [promptPrefix, setPromptPrefix] = useState("");
  const [commitPrompt, setCommitPrompt] = useState("");
  const [commitMessageTimeoutSecs, setCommitMessageTimeoutSecs] = useState(
    String(DEFAULT_COMMIT_MESSAGE_TIMEOUT_SECS),
  );
  const [scripts, setScripts] = useState<ScriptConfig[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<ProjectConfig>("read_project_config", { projectPath })
      .then((c) => {
        setConfig(c);
        setAgentDefault(c.agent.default);
        const mode = c.agent.default_permission_mode;
        if (mode === "ask" || mode === "auto_edit" || mode === "full_access") {
          setDefaultPermissionMode(mode);
        }
        setPromptPrefix(c.agent.prompt_prefix ?? "");
        setCommitPrompt(c.git.commit_prompt);
        const timeoutSecs = c.git.commit_message_timeout_secs ?? DEFAULT_COMMIT_MESSAGE_TIMEOUT_SECS;
        setCommitMessageTimeoutSecs(
          String(
            Math.min(
              Math.max(timeoutSecs, MIN_COMMIT_MESSAGE_TIMEOUT_SECS),
              MAX_COMMIT_MESSAGE_TIMEOUT_SECS,
            ),
          ),
        );
        setScripts(Array.isArray(c.scripts) ? c.scripts : []);
      })
      .catch((e) => setError(String(e)));
  }, [projectPath]);

  function handleCommitMessageTimeoutChange(e: React.ChangeEvent<HTMLInputElement>) {
    const nextValue = e.target.value.trim();
    if (!nextValue) {
      setCommitMessageTimeoutSecs("");
      return;
    }
    if (!/^\d+$/.test(nextValue)) return;

    const timeoutSecs = Number(nextValue);
    if (!Number.isSafeInteger(timeoutSecs)) return;

    setCommitMessageTimeoutSecs(
      String(
        Math.min(
          Math.max(timeoutSecs, MIN_COMMIT_MESSAGE_TIMEOUT_SECS),
          MAX_COMMIT_MESSAGE_TIMEOUT_SECS,
        ),
      ),
    );
  }

  function handleCommitMessageTimeoutBlur() {
    if (!commitMessageTimeoutSecs) {
      setCommitMessageTimeoutSecs(String(MIN_COMMIT_MESSAGE_TIMEOUT_SECS));
    }
  }

  function handleAddScript() {
    setScripts((prev) => [...prev, { name: "", mac_command: "", win_command: "" }]);
  }

  function handleRemoveScript(index: number) {
    setScripts((prev) => prev.filter((_, i) => i !== index));
  }

  function handleScriptChange(index: number, field: keyof ScriptConfig, value: string) {
    setScripts((prev) => prev.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  }

  async function handleSuggestScripts() {
    setSuggesting(true);
    setSuggestError(null);
    try {
      const suggested = await invoke<ScriptConfig[]>("suggest_scripts", { projectPath });
      if (Array.isArray(suggested) && suggested.length > 0) {
        // 按 name 去重合并：已存在的名字不覆盖，仅追加新条目
        setScripts((prev) => {
          const existing = new Set(prev.map((s) => s.name.trim().toLowerCase()));
          const additions = suggested.filter(
            (s) => s.name.trim() && !existing.has(s.name.trim().toLowerCase()),
          );
          return [...prev, ...additions];
        });
      } else {
        setSuggestError(t("settings.scriptsSuggestEmpty"));
      }
    } catch (e) {
      setSuggestError(String(e));
    } finally {
      setSuggesting(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const timeoutSecs = Number(commitMessageTimeoutSecs);
      if (
        !Number.isInteger(timeoutSecs) ||
        timeoutSecs < MIN_COMMIT_MESSAGE_TIMEOUT_SECS ||
        timeoutSecs > MAX_COMMIT_MESSAGE_TIMEOUT_SECS
      ) {
        setError(t("settings.commitMessageTimeoutInvalid"));
        return;
      }

      // 过滤掉名字为空的脚本条目；名字去空白
      const cleanScripts = scripts
        .map((sc) => ({
          name: sc.name.trim(),
          mac_command: sc.mac_command,
          win_command: sc.win_command,
        }))
        .filter((sc) => sc.name);

      await invoke("write_project_config", {
        projectPath,
        config: {
          agent: {
            default: agentDefault,
            default_permission_mode: defaultPermissionMode,
            prompt_prefix: promptPrefix,
          },
          git: {
            commit_prompt: commitPrompt,
            commit_message_timeout_secs: timeoutSecs,
          },
          scripts: cleanScripts,
        },
      });
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div style={s.settingsBody}>
        {!config && !error && (
          <div style={{ color: "var(--text-hint)", fontSize: 13 }}>{t("common.loading")}</div>
        )}
        {error && (
          <div style={{ color: "var(--danger)", fontSize: 12.5, marginBottom: 12 }}>{error}</div>
        )}
        {config && (
          <>
            <div style={s.modalSection}>
              <div style={s.modalSectionTitle}>{t("settings.agent")}</div>
              <div style={s.modalField}>
                <label style={s.modalLabel}>
                  {t("settings.defaultAgent")}
                  <span style={s.modalLabelHint}>{t("settings.defaultAgentHint")}</span>
                </label>
                <Select
                  value={agentDefault}
                  onChange={setAgentDefault}
                  options={[
                    { value: "claude", label: "Claude Code" },
                    { value: "codex", label: "Codex" },
                  ]}
                />
              </div>
              <div style={s.modalField}>
                <label style={s.modalLabel}>
                  {t("settings.defaultPermissionMode")}
                  <span style={s.modalLabelHint}>
                    {t("settings.defaultPermissionModeHint")}
                  </span>
                </label>
                <Select
                  value={defaultPermissionMode}
                  onChange={(v) => setDefaultPermissionMode(v as PermissionMode)}
                  options={PERMISSION_MODES.map((mode) => ({
                    value: mode,
                    label: permissionModeLabel(mode, agentDefault as AgentType),
                  }))}
                />
              </div>
              <div style={s.modalField}>
                <label style={s.modalLabel}>
                  {t("settings.promptPrefix")}
                  <span style={s.modalLabelHint}>{t("settings.promptPrefixHint")}</span>
                </label>
                <textarea
                  style={s.modalTextarea}
                  value={promptPrefix}
                  onChange={(e) => setPromptPrefix(e.target.value)}
                  rows={3}
                  spellCheck={false}
                  placeholder={t("settings.promptPrefixPlaceholder")}
                />
              </div>
            </div>

            <div style={s.modalSection}>
              <div style={s.modalSectionTitle}>{t("settings.git")}</div>
              <div style={s.modalField}>
                <label style={s.modalLabel}>
                  {t("settings.commitMessageTimeout")}
                  <span style={s.modalLabelHint}>
                    {t("settings.commitMessageTimeoutHint")}
                  </span>
                </label>
                <div style={s.settingsFlexRow}>
                  <input
                    style={{ ...s.modalInput, ...s.settingsInputWithFlex }}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={commitMessageTimeoutSecs}
                    onChange={handleCommitMessageTimeoutChange}
                    onBlur={handleCommitMessageTimeoutBlur}
                  />
                  <span style={s.settingsUnitText}>{t("settings.secondsUnit")}</span>
                </div>
              </div>
              <div style={s.modalField}>
                <label style={s.modalLabel}>
                  {t("settings.commitPrompt")}
                  <span style={s.modalLabelHint}>
                    {t("settings.commitPromptHint")}
                  </span>
                </label>
                <textarea
                  style={s.modalTextarea}
                  value={commitPrompt}
                  onChange={(e) => setCommitPrompt(e.target.value)}
                  rows={8}
                  spellCheck={false}
                />
              </div>
            </div>

            <div style={s.modalSection}>
              <div style={s.modalSectionTitle}>{t("settings.scripts")}</div>
              <div style={{ fontSize: 12, color: "var(--text-hint)", marginBottom: 10 }}>
                {t("settings.scriptsHint")}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {scripts.map((script, index) => (
                  <div
                    key={index}
                    style={{
                      border: "1px solid var(--border-dim)",
                      borderRadius: 8,
                      padding: 10,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <input
                        style={{ ...s.modalInput, flex: 1 }}
                        type="text"
                        value={script.name}
                        onChange={(e) => handleScriptChange(index, "name", e.target.value)}
                        placeholder={t("settings.scriptNamePlaceholder")}
                        spellCheck={false}
                      />
                      <button
                        style={{
                          ...s.modalCloseBtn,
                          flexShrink: 0,
                          color: "var(--danger)",
                        }}
                        onClick={() => handleRemoveScript(index)}
                        title={t("settings.scriptRemove")}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <input
                      style={{ ...s.modalInput, fontFamily: "var(--font-mono)" }}
                      type="text"
                      value={script.mac_command}
                      onChange={(e) => handleScriptChange(index, "mac_command", e.target.value)}
                      placeholder={t("settings.scriptMacCommandPlaceholder")}
                      spellCheck={false}
                    />
                    <input
                      style={{ ...s.modalInput, fontFamily: "var(--font-mono)" }}
                      type="text"
                      value={script.win_command}
                      onChange={(e) => handleScriptChange(index, "win_command", e.target.value)}
                      placeholder={t("settings.scriptWinCommandPlaceholder")}
                      spellCheck={false}
                    />
                  </div>
                ))}
              </div>
              {suggestError && (
                <div style={{ color: "var(--danger)", fontSize: 12, marginTop: 8 }}>
                  {suggestError}
                </div>
              )}
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button
                  style={{
                    ...s.modalCancelBtn,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                  onClick={handleAddScript}
                >
                  <Plus size={14} />
                  {t("settings.scriptAdd")}
                </button>
                <button
                  style={{
                    ...s.modalCancelBtn,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    opacity: suggesting ? 0.6 : 1,
                  }}
                  onClick={handleSuggestScripts}
                  disabled={suggesting}
                >
                  <Sparkles size={14} />
                  {suggesting ? t("settings.scriptsSuggesting") : t("settings.scriptsSuggest")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      <div style={s.settingsFooter}>
        <button style={s.modalCancelBtn} onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button
          style={{ ...s.modalSaveBtn, opacity: saving ? 0.6 : 1 }}
          onClick={handleSave}
          disabled={saving || !config}
        >
          {saving ? t("common.saving") : t("common.save")}
        </button>
      </div>
    </>
  );
}

export function SettingsDialog({
  projectPath,
  onClose,
}: {
  projectPath: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [activeNav, setActiveNav] = useState<NavKey>("project");

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === e.currentTarget) onClose();
  }

  const activeLabel = t(NAV_ITEMS.find((n) => n.key === activeNav)?.label ?? "");

  return (
    <div style={s.modalOverlay} onClick={handleOverlayClick}>
      <div style={s.modalBox}>
        {/* Left nav */}
        <div style={s.settingsNav}>
          <div style={s.settingsNavTitle}>{t("settings.title")}</div>
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              style={{
                ...s.settingsNavItem,
                background: activeNav === item.key ? "var(--bg-hover)" : "none",
                color: activeNav === item.key ? "var(--text-primary)" : "var(--text-secondary)",
                fontWeight: activeNav === item.key ? 600 : 500,
              }}
              onClick={() => setActiveNav(item.key)}
            >
              <FolderOpen size={14} />
              {t(item.label)}
            </button>
          ))}
        </div>

        {/* Right content */}
        <div style={s.settingsContent}>
          <div style={s.settingsContentHeader}>
            <span style={s.settingsContentTitle}>{activeLabel}</span>
            <button style={s.modalCloseBtn} onClick={onClose} title={t("common.close")}>
              <X size={16} strokeWidth={2} />
            </button>
          </div>

          {activeNav === "project" && (
            <ProjectSettings projectPath={projectPath} onClose={onClose} />
          )}
        </div>
      </div>
    </div>
  );
}
