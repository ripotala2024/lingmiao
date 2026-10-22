import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Pencil } from "lucide-react";
import { useI18n } from "../../i18n";
import { useToast } from "../Toast";
import s from "../../styles";
import { AgentModelCatalogSection } from "./AgentModelCatalogSection";
import { AgentPathSection } from "./AgentPathSection";
import type { AgentKey, AppSettings } from "./types";
import type { ThemeVariant } from "../../types";

import type { Highlighter } from "shiki";

/**
 * Fable5 系统提示词注入已下线：UI 整块隐藏。
 * 后端 `pty.rs::apply_fable5` 同步加了下线短路，否则历史上开过开关的用户
 * （settings.json 里 `claude_fable5_enabled: true`）会在失去开关后永久注入、无法关闭。
 * 恢复功能时这里和后端的常量要一起打开。
 */
const FABLE5_UI_ENABLED = false;

let _highlighterPromise: Promise<Highlighter> | null = null;
function getHighlighter(): Promise<Highlighter> {
  if (!_highlighterPromise) {
    _highlighterPromise = import("shiki").then(({ createHighlighter }) =>
      createHighlighter({
        themes: ["github-dark", "github-light", "solarized-light"],
        langs: ["json", "toml"],
      }),
    );
  }
  return _highlighterPromise!;
}

type FileState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "loaded"; content: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function AgentConfigPanel({
  agentKey,
  filePath,
  lang,
  themeVariant,
}: {
  agentKey: AgentKey;
  filePath: string;
  lang: string;
  themeVariant: ThemeVariant;
}) {
  const shikiTheme =
    themeVariant === "dark" || themeVariant === "midnight"
      ? "github-dark"
      : themeVariant === "eyecare"
        ? "solarized-light"
        : "github-light";
  const { t } = useI18n();
  const { showToast } = useToast();
  const [resolvedFilePath, setResolvedFilePath] = useState(filePath);
  const [fileState, setFileState] = useState<FileState>({ status: "loading" });
  const [original, setOriginal] = useState("");
  const [editing, setEditing] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [highlightError, setHighlightError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [applying, setApplying] = useState(false);
  const [longContext1m, setLongContext1m] = useState(false);
  // 三档模型配置 state
  const [opusModel, setOpusModel] = useState("opus");
  const [opusCustom, setOpusCustom] = useState("");
  const [opusCustomStatus, setOpusCustomStatus] = useState<"idle" | "checking" | "ok" | "error">("idle");
  const [sonnetModel, setSonnetModel] = useState("sonnet");
  const [sonnetCustom, setSonnetCustom] = useState("");
  const [sonnetCustomStatus, setSonnetCustomStatus] = useState<"idle" | "checking" | "ok" | "error">("idle");
  const [sonnet1m, setSonnet1m] = useState(false);
  const [haikuModel, setHaikuModel] = useState("claude-haiku-4-5");
  const [haikuCustom, setHaikuCustom] = useState("");
  const [haikuCustomStatus, setHaikuCustomStatus] = useState<"idle" | "checking" | "ok" | "error">("idle");
  const [fable5Enabled, setFable5Enabled] = useState(false);
  const [fable5Mode, setFable5Mode] = useState("append");

  // Load file
  useEffect(() => {
    setResolvedFilePath(filePath);
    invoke<string>("get_agent_config_file_path", { agent: agentKey })
      .then((resolvedPath) => setResolvedFilePath(resolvedPath))
      .catch(() => setResolvedFilePath(filePath));
  }, [agentKey, filePath]);

  // 仅 ClaudeCode 面板：加载三档模型配置 + Fable5 提示词开关初值
  useEffect(() => {
    if (agentKey !== "claude") return;
    invoke<AppSettings>("load_app_settings")
      .then((settings) => {
        // Opus 档：支持完整 ID 反向映射
        const opusPresets = ["opus", "gpt-6.1-sol", "grok-4.7"];
        const opusValue = settings.claude_default_model;
        if (opusPresets.includes(opusValue)) {
          setOpusModel(opusValue);
          setOpusCustom("");
        } else if (opusValue === "claude-opus-5-5" || opusValue === "claude-opus-5") {
          // 完整 ID / 旧错误 ID 映射回简写
          setOpusModel("opus");
          setOpusCustom("");
        } else {
          setOpusModel("");
          setOpusCustom(opusValue);
        }
        setLongContext1m(settings.claude_long_context_1m);

        // Sonnet 档：支持完整 ID 反向映射
        const sonnetPresets = ["sonnet", "gpt-6.1-sol", "grok-4.7"];
        const sonnetValue = settings.claude_sonnet_model;
        if (sonnetPresets.includes(sonnetValue)) {
          setSonnetModel(sonnetValue);
          setSonnetCustom("");
        } else if (sonnetValue === "claude-sonnet-5-5" || sonnetValue === "claude-sonnet-5") {
          // 完整 ID / 旧错误 ID 映射回简写
          setSonnetModel("sonnet");
          setSonnetCustom("");
        } else {
          setSonnetModel("");
          setSonnetCustom(sonnetValue);
        }
        setSonnet1m(settings.claude_sonnet_1m);

        // Haiku 档：支持完整 ID 反向映射
        const haikuPresets = ["claude-haiku-4-5", "gpt-6.1-luna", "grok-4.6"];
        const haikuValue = settings.claude_haiku_model;
        if (haikuPresets.includes(haikuValue)) {
          setHaikuModel(haikuValue);
          setHaikuCustom("");
        } else if (haikuValue === "claude-haiku-4-5-20251001" || haikuValue === "haiku") {
          // 完整 ID / 旧别名映射回预设项
          setHaikuModel("claude-haiku-4-5");
          setHaikuCustom("");
        } else {
          setHaikuModel("");
          setHaikuCustom(haikuValue);
        }
        setFable5Enabled(settings.claude_fable5_enabled);
        setFable5Mode(settings.claude_fable5_mode === "replace" ? "replace" : "append");
      })
      .catch(() => {});
  }, [agentKey]);

  useEffect(() => {
    setFileState({ status: "loading" });
    setEditing(false);
    setHighlighted(null);
    setHighlightError(null);
    setError(null);
    setSaved(false);
    invoke<string | null>("read_agent_config_file", { agent: agentKey })
      .then((c) => {
        if (c === null) {
          setFileState({ status: "missing" });
        } else {
          setFileState({ status: "loaded", content: c });
          setOriginal(c);
        }
      })
      .catch((e) => setError(String(e)));
  }, [agentKey]);

  // Re-highlight when content or theme changes
  useEffect(() => {
    if (fileState.status !== "loaded") return;
    let cancelled = false;
    setHighlighted(null);
    setHighlightError(null);
    getHighlighter()
      .then((hl) => {
        const html = hl.codeToHtml(fileState.content, {
          lang,
          theme: shikiTheme,
        });
        if (!cancelled) {
          setHighlighted(html);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setHighlightError(String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fileState, lang, shikiTheme]);

  async function handleSave() {
    if (fileState.status !== "loaded") return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await invoke("write_agent_config_file", { agent: agentKey, content: fileState.content });
      setOriginal(fileState.content);
      setSaved(true);
      setEditing(false);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  function handleCancel() {
    setFileState({ status: "loaded", content: original });
    setEditing(false);
  }

  async function applyLingmiao() {
    setApplying(true);
    try {
      const creds = await invoke<{ api_key: string; serial: string }>("load_lingmiao_credentials");
      if (!creds.api_key) {
        showToast("请先在「灵妙账号」页填写 API Key", "warning");
        return;
      }
      if (agentKey === "claude") {
        if (!creds.serial) {
          showToast("请先填写序列号", "warning");
          return;
        }
        const apiConfigs = await invoke("fetch_api_configs", { serial: creds.serial });
        await invoke("apply_lingmiao_claude_config", { apiConfigs, apiKey: creds.api_key });
      } else {
        await invoke("apply_lingmiao_codex_config", { apiKey: creds.api_key });
      }
      showToast("已应用灵妙配置", "success");
      // 重新加载编辑器内容
      const content = await invoke<string | null>("read_agent_config_file", { agent: agentKey });
      if (content != null) {
        setFileState({ status: "loaded", content });
        setOriginal(content);
      }
    } catch (e) {
      showToast(`应用失败: ${e}`, "error");
    } finally {
      setApplying(false);
    }
  }

  const isDirty = fileState.status === "loaded" && fileState.content !== original;

  // 通用：检查自定义模型可用性（失焦时调用）
  async function checkCustomModel(
    modelId: string,
    setStatus: (s: "idle" | "checking" | "ok" | "error") => void,
  ) {
    if (!modelId.trim()) return;
    setStatus("checking");
    try {
      const ok = await invoke<boolean>("check_model_available", { modelId: modelId.trim() });
      setStatus(ok ? "ok" : "error");
    } catch {
      setStatus("error");
    }
  }

  // Opus 档
  async function changeOpusModel(model: string) {
    setOpusModel(model);
    setOpusCustom("");
    setOpusCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      // 简写映射到完整模型 ID
      const fullModelId = model === "opus" ? "claude-opus-5-5" : model;
      await invoke("save_app_settings", { settings: { ...current, claude_default_model: fullModelId } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }
  async function changeOpusCustom(val: string) {
    setOpusCustom(val);
    setOpusModel("");
    setOpusCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", { settings: { ...current, claude_default_model: val } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }
  async function toggleOpus1m() {
    const next = !longContext1m;
    setLongContext1m(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", { settings: { ...current, claude_long_context_1m: next } });
    } catch (e) {
      setLongContext1m(!next);
      showToast(`保存失败: ${e}`, "error");
    }
  }

  // Sonnet 档
  async function changeSonnetModel(model: string) {
    setSonnetModel(model);
    setSonnetCustom("");
    setSonnetCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      // 简写映射到完整模型 ID
      const fullModelId = model === "sonnet" ? "claude-sonnet-5-5" : model;
      await invoke("save_app_settings", { settings: { ...current, claude_sonnet_model: fullModelId } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }
  async function changeSonnetCustom(val: string) {
    setSonnetCustom(val);
    setSonnetModel("");
    setSonnetCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", { settings: { ...current, claude_sonnet_model: val } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }
  async function toggleSonnet1m() {
    const next = !sonnet1m;
    setSonnet1m(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", { settings: { ...current, claude_sonnet_1m: next } });
    } catch (e) {
      setSonnet1m(!next);
      showToast(`保存失败: ${e}`, "error");
    }
  }

  // Haiku 档
  async function changeHaikuModel(model: string) {
    setHaikuModel(model);
    setHaikuCustom("");
    setHaikuCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      // 简写映射到完整模型 ID
      // 简写会被灵妙网关判 model_not_allowed，统一落盘完整 ID
      const fullModelId = model === "claude-haiku-4-5" ? "claude-haiku-4-5-20251001" : model;
      await invoke("save_app_settings", { settings: { ...current, claude_haiku_model: fullModelId } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }
  async function changeHaikuCustom(val: string) {
    setHaikuCustom(val);
    setHaikuModel("");
    setHaikuCustomStatus("idle");
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", { settings: { ...current, claude_haiku_model: val } });
    } catch (e) { showToast(`保存失败: ${e}`, "error"); }
  }

  async function toggleFable5Enabled() {
    const next = !fable5Enabled;
    setFable5Enabled(next);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, claude_fable5_enabled: next },
      });
    } catch (e) {
      setFable5Enabled(!next); // 回滚
      showToast(`保存失败: ${e}`, "error");
    }
  }

  async function changeFable5Mode(mode: string) {
    const prev = fable5Mode;
    setFable5Mode(mode);
    try {
      const current = await invoke<AppSettings>("load_app_settings");
      await invoke("save_app_settings", {
        settings: { ...current, claude_fable5_mode: mode },
      });
    } catch (e) {
      setFable5Mode(prev); // 回滚
      showToast(`保存失败: ${e}`, "error");
    }
  }

  return (
    <>
      <div style={s.agentConfigBody}>
        {!editing && (
          <>
            <AgentPathSection agentKey={agentKey} />
            {/* Claude 的任务模型是固定表（见 config/claudeModels.ts），无需配置 */}
            {agentKey !== "claude" && <AgentModelCatalogSection agentKey={agentKey} />}

            <div style={s.agentConfigDivider} />

            <div style={s.agentConfigSectionTitle}>{t("appSettings.configFile")}</div>
          </>
        )}

        {/* File path + edit button row */}
        <div style={s.agentConfigPathRow}>
          <div style={s.agentConfigPath}>{resolvedFilePath}</div>
          {fileState.status === "loaded" && !editing && (
            <button style={s.agentConfigEditButton} onClick={() => setEditing(true)}>
              <Pencil size={12} />
              {t("common.edit")}
            </button>
          )}
          {fileState.status === "loaded" && !editing && (
            <button
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "4px 10px",
                background: "none",
                border: "1px solid var(--border-medium)",
                borderRadius: 6,
                fontSize: 12,
                color: "var(--text-secondary)",
                cursor: applying ? "not-allowed" : "pointer",
                opacity: applying ? 0.6 : 1,
              }}
              onClick={applyLingmiao}
              disabled={applying}
              title="从灵妙账号拉取并写入推荐配置"
            >
              {applying ? "应用中…" : "一键应用灵妙配置"}
            </button>
          )}
          {saved && (
            <span style={s.agentConfigSaved}>
              <Check size={12} /> {t("common.saved")}
            </span>
          )}
        </div>

        {agentKey === "claude" && !editing && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
              {t("appSettings.modelConfig")}
            </div>

            {/* Opus 档 */}
            <div style={{ marginBottom: 6, fontSize: 12.5, color: "var(--text-secondary)" }}>
              <span style={{ display: "inline-block", width: 52, color: "var(--text-muted)", fontSize: 11.5 }}>Opus</span>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="opus-model" value="opus" checked={opusModel === "opus" && !opusCustom} onChange={() => changeOpusModel("opus")} disabled={!!opusCustom} style={{ marginRight: 4 }} />
                Opus
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="opus-model" value="gpt-6.1-sol" checked={opusModel === "gpt-6.1-sol" && !opusCustom} onChange={() => changeOpusModel("gpt-6.1-sol")} disabled={!!opusCustom} style={{ marginRight: 4 }} />
                GPT-6.1-Sol
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="opus-model" value="grok-4.7" checked={opusModel === "grok-4.7" && !opusCustom} onChange={() => changeOpusModel("grok-4.7")} disabled={!!opusCustom} style={{ marginRight: 4 }} />
                Grok-4.7
              </label>
              <input
                type="text"
                value={opusCustom}
                onChange={(e) => changeOpusCustom(e.target.value)}
                onBlur={() => checkCustomModel(opusCustom, setOpusCustomStatus)}
                placeholder={t("appSettings.customModelPlaceholder")}
                style={{ fontSize: 12, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--border-medium)", background: "var(--bg-input)", color: "var(--text-primary)", width: 130, marginRight: 6 }}
              />
              {opusCustom && opusCustomStatus === "checking" && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>…</span>}
              {opusCustom && opusCustomStatus === "ok" && <span style={{ fontSize: 11, color: "var(--success)" }}>✓</span>}
              {opusCustom && opusCustomStatus === "error" && <span style={{ fontSize: 11, color: "var(--error)" }}>✗</span>}
              <label style={{ cursor: "pointer", marginLeft: 10 }}>
                <input type="checkbox" checked={longContext1m} onChange={toggleOpus1m} style={{ marginRight: 4 }} />
                1M
              </label>
            </div>

            {/* Sonnet 档 */}
            <div style={{ marginBottom: 6, fontSize: 12.5, color: "var(--text-secondary)" }}>
              <span style={{ display: "inline-block", width: 52, color: "var(--text-muted)", fontSize: 11.5 }}>Sonnet</span>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="sonnet-model" value="sonnet" checked={sonnetModel === "sonnet" && !sonnetCustom} onChange={() => changeSonnetModel("sonnet")} disabled={!!sonnetCustom} style={{ marginRight: 4 }} />
                Sonnet
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="sonnet-model" value="gpt-6.1-sol" checked={sonnetModel === "gpt-6.1-sol" && !sonnetCustom} onChange={() => changeSonnetModel("gpt-6.1-sol")} disabled={!!sonnetCustom} style={{ marginRight: 4 }} />
                GPT-6.1-Sol
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="sonnet-model" value="grok-4.7" checked={sonnetModel === "grok-4.7" && !sonnetCustom} onChange={() => changeSonnetModel("grok-4.7")} disabled={!!sonnetCustom} style={{ marginRight: 4 }} />
                Grok-4.7
              </label>
              <input
                type="text"
                value={sonnetCustom}
                onChange={(e) => changeSonnetCustom(e.target.value)}
                onBlur={() => checkCustomModel(sonnetCustom, setSonnetCustomStatus)}
                placeholder={t("appSettings.customModelPlaceholder")}
                style={{ fontSize: 12, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--border-medium)", background: "var(--bg-input)", color: "var(--text-primary)", width: 130, marginRight: 6 }}
              />
              {sonnetCustom && sonnetCustomStatus === "checking" && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>…</span>}
              {sonnetCustom && sonnetCustomStatus === "ok" && <span style={{ fontSize: 11, color: "var(--success)" }}>✓</span>}
              {sonnetCustom && sonnetCustomStatus === "error" && <span style={{ fontSize: 11, color: "var(--error)" }}>✗</span>}
              <label style={{ cursor: "pointer", marginLeft: 10 }}>
                <input type="checkbox" checked={sonnet1m} onChange={toggleSonnet1m} style={{ marginRight: 4 }} />
                1M
              </label>
            </div>

            {/* Haiku 档 */}
            <div style={{ marginBottom: 4, fontSize: 12.5, color: "var(--text-secondary)" }}>
              <span style={{ display: "inline-block", width: 52, color: "var(--text-muted)", fontSize: 11.5 }}>Haiku</span>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="haiku-model" value="claude-haiku-4-5" checked={haikuModel === "claude-haiku-4-5" && !haikuCustom} onChange={() => changeHaikuModel("claude-haiku-4-5")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                Claude-Haiku-4-5
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="haiku-model" value="gpt-6.1-luna" checked={haikuModel === "gpt-6.1-luna" && !haikuCustom} onChange={() => changeHaikuModel("gpt-6.1-luna")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                GPT-6.1-Luna
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="haiku-model" value="grok-4.6" checked={haikuModel === "grok-4.6" && !haikuCustom} onChange={() => changeHaikuModel("grok-4.6")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                Grok-4.6
              </label>
              <input
                type="text"
                value={haikuCustom}
                onChange={(e) => changeHaikuCustom(e.target.value)}
                onBlur={() => checkCustomModel(haikuCustom, setHaikuCustomStatus)}
                placeholder={t("appSettings.customModelPlaceholder")}
                style={{ fontSize: 12, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--border-medium)", background: "var(--bg-input)", color: "var(--text-primary)", width: 130, marginRight: 6 }}
              />
              {haikuCustom && haikuCustomStatus === "checking" && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>…</span>}
              {haikuCustom && haikuCustomStatus === "ok" && <span style={{ fontSize: 11, color: "var(--success)" }}>✓</span>}
              {haikuCustom && haikuCustomStatus === "error" && <span style={{ fontSize: 11, color: "var(--error)" }}>✗</span>}
            </div>
          </div>
        )}

        {FABLE5_UI_ENABLED && agentKey === "claude" && !editing && (
          <div style={{ marginBottom: 12 }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12.5,
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
              title="开启后启动 Claude 会注入 Fable5 系统提示词（~/.lingmiao/CLAUDE-FABLE-5.md）"
            >
              <input
                type="checkbox"
                checked={fable5Enabled}
                onChange={toggleFable5Enabled}
                style={{ cursor: "pointer" }}
              />
              启用 Fable5 系统提示词
            </label>
            {fable5Enabled && (
              <div
                style={{
                  display: "flex",
                  gap: 16,
                  marginTop: 8,
                  marginLeft: 24,
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                }}
              >
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="radio"
                    name="fable5-mode"
                    checked={fable5Mode === "append"}
                    onChange={() => changeFable5Mode("append")}
                    style={{ cursor: "pointer" }}
                  />
                  追加（append）
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="radio"
                    name="fable5-mode"
                    checked={fable5Mode === "replace"}
                    onChange={() => changeFable5Mode("replace")}
                    style={{ cursor: "pointer" }}
                  />
                  替换（replace）
                </label>
              </div>
            )}
          </div>
        )}

        {error && (
          <div style={{ color: "var(--danger)", fontSize: 12.5, marginBottom: 10 }}>{error}</div>
        )}
        {error && <div style={s.agentConfigError}>{error}</div>}

        {highlightError && fileState.status === "loaded" && !editing && (
          <div style={s.agentConfigHint}>
            {t("appSettings.syntaxHighlightUnavailable")}
          </div>
        )}

        {fileState.status === "loading" && !error && (
          <div style={s.agentConfigLoading}>{t("common.loading")}</div>
        )}

        {fileState.status === "missing" && (
          <div style={s.agentConfigMissing}>
            {t("appSettings.configFileNotFound", { path: resolvedFilePath })}
          </div>
        )}

        {fileState.status === "loaded" && !editing && (
          highlighted ? (
            <div
              className="file-viewer-code"
              style={s.agentConfigCode}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          ) : (
            <pre
              style={s.agentConfigPlainCode}
              dangerouslySetInnerHTML={{ __html: escapeHtml(fileState.content) }}
            />
          )
        )}

        {fileState.status === "loaded" && editing && (
          <textarea
            autoFocus
            style={s.agentConfigTextarea}
            value={fileState.content}
            onChange={(e) => setFileState({ status: "loaded", content: e.target.value })}
            spellCheck={false}
          />
        )}
      </div>

      {editing && (
        <div style={s.settingsFooter}>
          <button style={s.modalCancelBtn} onClick={handleCancel}>
            {t("common.cancel")}
          </button>
          <button
            style={saving || !isDirty ? s.modalSaveBtnDisabled : s.modalSaveBtn}
            onClick={handleSave}
            disabled={saving || !isDirty}
          >
            {saving ? t("common.saving") : t("common.save")}
          </button>
        </div>
      )}
    </>
  );
}
