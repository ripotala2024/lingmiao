import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Pencil } from "lucide-react";
import { useI18n } from "../../i18n";
import { useToast } from "../Toast";
import s from "../../styles";
import { AgentPathSection } from "./AgentPathSection";
import type { AgentKey, AppSettings } from "./types";
import type { ThemeVariant } from "../../types";

import type { Highlighter } from "shiki";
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
  const [haikuModel, setHaikuModel] = useState("haiku");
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
        const opusPresets = ["opus", "claude-fable-5", "gpt-5.6-sol"];
        if (opusPresets.includes(settings.claude_default_model)) {
          setOpusModel(settings.claude_default_model);
          setOpusCustom("");
        } else {
          setOpusModel("");
          setOpusCustom(settings.claude_default_model);
        }
        setLongContext1m(settings.claude_long_context_1m);
        const sonnetPresets = ["sonnet", "gpt-5.6-terra", "grok-4.5"];
        if (sonnetPresets.includes(settings.claude_sonnet_model)) {
          setSonnetModel(settings.claude_sonnet_model);
          setSonnetCustom("");
        } else {
          setSonnetModel("");
          setSonnetCustom(settings.claude_sonnet_model);
        }
        setSonnet1m(settings.claude_sonnet_1m);
        const haikuPresets = ["haiku", "gpt-5.6-luna", "grok-4.5"];
        if (haikuPresets.includes(settings.claude_haiku_model)) {
          setHaikuModel(settings.claude_haiku_model);
          setHaikuCustom("");
        } else {
          setHaikuModel("");
          setHaikuCustom(settings.claude_haiku_model);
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
      await invoke("save_app_settings", { settings: { ...current, claude_default_model: model } });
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
      await invoke("save_app_settings", { settings: { ...current, claude_sonnet_model: model } });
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
      await invoke("save_app_settings", { settings: { ...current, claude_haiku_model: model } });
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
      <div
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflowY: "auto",
          overflowX: "hidden",
          display: "flex",
          flexDirection: "column",
          padding: "18px 20px 14px",
        }}
      >
        {!editing && (
          <>
            <AgentPathSection agentKey={agentKey} />

            <div
              style={{
                height: 1,
                background: "var(--border-dim)",
                margin: "4px 0 16px",
                flexShrink: 0,
              }}
            />

            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--text-primary)",
                marginBottom: 10,
                flexShrink: 0,
              }}
            >
              {t("appSettings.configFile")}
            </div>
          </>
        )}

        {/* File path + edit button row */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexShrink: 0 }}>
          <div
            style={{
              fontSize: 11.5,
              color: "var(--text-hint)",
              fontFamily: "var(--font-mono)",
              background: "var(--bg-subtle)",
              border: "1px solid var(--border-dim)",
              borderRadius: 6,
              padding: "4px 9px",
            }}
          >
            {resolvedFilePath}
          </div>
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
                cursor: "pointer",
              }}
              onClick={() => setEditing(true)}
            >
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
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                fontSize: 12,
                color: "var(--success)",
              }}
            >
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
                <input type="radio" name="opus-model" value="claude-fable-5" checked={opusModel === "claude-fable-5" && !opusCustom} onChange={() => changeOpusModel("claude-fable-5")} disabled={!!opusCustom} style={{ marginRight: 4 }} />
                Claude Fable 5
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="opus-model" value="gpt-5.6-sol" checked={opusModel === "gpt-5.6-sol" && !opusCustom} onChange={() => changeOpusModel("gpt-5.6-sol")} disabled={!!opusCustom} style={{ marginRight: 4 }} />
                GPT-5.6-Sol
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
                <input type="radio" name="sonnet-model" value="gpt-5.6-terra" checked={sonnetModel === "gpt-5.6-terra" && !sonnetCustom} onChange={() => changeSonnetModel("gpt-5.6-terra")} disabled={!!sonnetCustom} style={{ marginRight: 4 }} />
                GPT-5.6-Terra
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="sonnet-model" value="grok-4.5" checked={sonnetModel === "grok-4.5" && !sonnetCustom} onChange={() => changeSonnetModel("grok-4.5")} disabled={!!sonnetCustom} style={{ marginRight: 4 }} />
                Grok-4.5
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
                <input type="radio" name="haiku-model" value="haiku" checked={haikuModel === "haiku" && !haikuCustom} onChange={() => changeHaikuModel("haiku")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                Haiku
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="haiku-model" value="gpt-5.6-luna" checked={haikuModel === "gpt-5.6-luna" && !haikuCustom} onChange={() => changeHaikuModel("gpt-5.6-luna")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                GPT-5.6-Luna
              </label>
              <label style={{ cursor: "pointer", marginRight: 12 }}>
                <input type="radio" name="haiku-model" value="grok-4.5" checked={haikuModel === "grok-4.5" && !haikuCustom} onChange={() => changeHaikuModel("grok-4.5")} disabled={!!haikuCustom} style={{ marginRight: 4 }} />
                Grok-4.5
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

        {agentKey === "claude" && !editing && (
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

        {highlightError && fileState.status === "loaded" && !editing && (
          <div style={{ color: "var(--text-hint)", fontSize: 12, marginBottom: 10 }}>
            {t("appSettings.syntaxHighlightUnavailable")}
          </div>
        )}

        {fileState.status === "loading" && !error && (
          <div style={{ color: "var(--text-hint)", fontSize: 13 }}>{t("common.loading")}</div>
        )}

        {fileState.status === "missing" && (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
            {t("appSettings.configFileNotFound", { path: resolvedFilePath })}
          </div>
        )}

        {fileState.status === "loaded" && !editing && (
          highlighted ? (
            <div
              className="file-viewer-code"
              style={{
                flex: 1,
                minHeight: 280,
                minWidth: 0,
                overflow: "auto",
                borderRadius: 8,
                border: "1px solid var(--border-dim)",
                fontSize: 12.5,
              }}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          ) : (
            <pre
              style={{
                flex: 1,
                minHeight: 280,
                minWidth: 0,
                margin: 0,
                overflow: "auto",
                padding: "14px 16px",
                borderRadius: 8,
                border: "1px solid var(--border-dim)",
                background: "var(--bg-panel)",
                color: "var(--text-primary)",
                fontSize: 12.5,
                fontFamily: "var(--font-mono)",
                lineHeight: 1.6,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
              dangerouslySetInnerHTML={{ __html: escapeHtml(fileState.content) }}
            />
          )
        )}

        {fileState.status === "loaded" && editing && (
          <textarea
            autoFocus
            style={{
              ...s.modalTextarea,
              flex: 1,
              width: "100%",
              minHeight: 300,
              resize: "none",
              boxSizing: "border-box",
              caretColor: "var(--text-primary)",
            }}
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
            style={{ ...s.modalSaveBtn, opacity: saving || !isDirty ? 0.5 : 1 }}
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
