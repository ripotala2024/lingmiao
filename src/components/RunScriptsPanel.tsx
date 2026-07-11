import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Play, Settings2, Loader2 } from "lucide-react";
import { useI18n } from "../i18n";

interface ScriptConfig {
  name: string;
  mac_command: string;
  win_command: string;
}

/**
 * 运行脚本面板：作为右侧栏面板显示（与文件浏览器 / Git 同类）。
 * 读取项目配置中的 scripts，列出可执行脚本；点击某条会解析当前平台的命令
 * 并通过 onRunCommand 送入内嵌终端。
 */
export function RunScriptsPanel({
  projectPath,
  width,
  onRunCommand,
  onOpenSettings,
}: {
  projectPath: string;
  /** 右侧栏宽度（由 ProjectPage 统一管理、可拖拽） */
  width: number;
  /** 把解析好的命令送入终端 */
  onRunCommand: (command: string) => void;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  const [scripts, setScripts] = useState<ScriptConfig[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runningName, setRunningName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<{ scripts?: ScriptConfig[] }>("read_project_config", { projectPath })
      .then((c) => {
        if (cancelled) return;
        setScripts(Array.isArray(c.scripts) ? c.scripts : []);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(String(e));
        setScripts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectPath]);

  const handleRun = useCallback(
    async (script: ScriptConfig) => {
      setRunningName(script.name);
      setError(null);
      try {
        const command = await invoke<string>("get_script_command", {
          projectPath,
          scriptName: script.name,
        });
        onRunCommand(command);
      } catch (e) {
        setError(String(e));
      } finally {
        setRunningName(null);
      }
    },
    [projectPath, onRunCommand],
  );

  const validScripts = (scripts ?? []).filter((s) => s.name.trim());

  return (
    <div
      style={{
        width,
        flexShrink: 0,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-panel)",
        borderLeft: "1px solid var(--border-dim)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 12px",
          borderBottom: "1px solid var(--border-dim)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)" }}>
          {t("settings.scripts")}
        </span>
        <button
          onClick={onOpenSettings}
          title={t("scripts.manage")}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11.5,
            color: "var(--text-hint)",
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 2,
          }}
        >
          <Settings2 size={13} />
          {t("scripts.manage")}
        </button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: 8 }}>
        {scripts === null && (
          <div style={{ padding: "8px 10px", fontSize: 12.5, color: "var(--text-hint)" }}>
            {t("common.loading")}
          </div>
        )}

        {scripts !== null && validScripts.length === 0 && (
          <div
            style={{
              padding: "8px 10px",
              fontSize: 12.5,
              color: "var(--text-hint)",
              lineHeight: 1.6,
            }}
          >
            {t("scripts.empty")}
          </div>
        )}

        {validScripts.map((script) => (
          <button
            key={script.name}
            onClick={() => handleRun(script)}
            disabled={runningName !== null}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 10px",
              fontSize: 13,
              color: "var(--text-primary)",
              background: "none",
              border: "none",
              borderRadius: 6,
              cursor: runningName !== null ? "default" : "pointer",
              textAlign: "left",
            }}
            onMouseEnter={(e) => {
              if (runningName === null) e.currentTarget.style.background = "var(--bg-hover)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "none";
            }}
          >
            {runningName === script.name ? (
              <Loader2
                size={14}
                className="spin"
                style={{ flexShrink: 0, color: "var(--accent)" }}
              />
            ) : (
              <Play size={14} style={{ flexShrink: 0, color: "var(--accent)" }} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {script.name}
            </span>
          </button>
        ))}

        {error && (
          <div
            style={{
              padding: "6px 10px",
              fontSize: 11.5,
              color: "var(--danger)",
              marginTop: 4,
            }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
