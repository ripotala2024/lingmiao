import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useI18n } from "../i18n";
import { panels } from "../styles/panels";
import { HappySessionRow, type HappySession } from "./HappySessionRow";

interface HappySessionsPanelProps {
  // 当前项目绝对路径，用于「仅本项目」过滤
  projectPath: string;
}

// 派生运行状态：以 active（daemon 实时活进程）为准，不信 lifecycle_state——
// 进程异常退出时 backend 的 lifecycleState 会卡在 running，造成僵尸会话显示运行中。
function statusKey(session: HappySession): string {
  if (session.active) return "happySessions.statusRunning";
  if (session.lifecycle_state === "archived") return "happySessions.statusArchived";
  return "happySessions.statusStopped";
}

export function HappySessionsPanel({ projectPath }: HappySessionsPanelProps) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<HappySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 默认仅显示当前项目会话
  const [projectOnly, setProjectOnly] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 先尝试拉活进程；失败可忽略，不阻断列表
      try {
        await invoke("happy_daemon_ensure");
      } catch {
        // ignore
      }
      const list = await invoke<HappySession[]>("happy_list_local_sessions");
      setSessions(list);
    } catch (e) {
      setError(String(e));
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const stop = useCallback(
    async (id: string) => {
      try {
        await invoke("happy_stop_session", { sessionId: id });
        await refresh();
      } catch (e) {
        setError(String(e));
      }
    },
    [refresh],
  );

  const visible = useMemo(() => {
    if (!sessions) return [];
    if (projectOnly) return sessions.filter((s) => s.project_path === projectPath);
    return sessions;
  }, [sessions, projectOnly, projectPath]);

  // 已知错误码 → 对应提示；其它错误 → 原文（刷新按钮即重试入口）
  const errorMessage = useMemo(() => {
    if (!error) return null;
    if (error.includes("HAPPY_NOT_LOGGED_IN")) return t("happySessions.notLoggedIn");
    if (error.includes("HAPPY_AUTH_EXPIRED")) return t("happySessions.authExpired");
    return error;
  }, [error, t]);

  return (
    <div style={panels.happyPanel}>
      <div style={panels.happyHeader}>
        <span style={panels.happyHeaderTitle}>{t("toolbar.happySessions")}</span>
        <button
          onClick={() => setProjectOnly((v) => !v)}
          style={panels.happyScopeToggle}
          title={t(projectOnly ? "happySessions.scopeProject" : "happySessions.scopeAll")}
        >
          {t(projectOnly ? "happySessions.scopeProject" : "happySessions.scopeAll")}
        </button>
        <button onClick={refresh} disabled={loading} title={t("common.refresh")} style={panels.happyIconButton}>
          <RefreshCw size={14} />
        </button>
      </div>
      <div style={panels.happyBody}>
        {loading && <div style={panels.happyHint}>{t("common.loading")}</div>}
        {!loading && errorMessage && <div style={panels.happyError}>{errorMessage}</div>}
        {!loading && !error && visible.length === 0 && (
          <div style={panels.happyHint}>{t(projectOnly ? "happySessions.empty" : "happySessions.emptyAll")}</div>
        )}
        {!loading &&
          !error &&
          visible.map((s) => (
            <HappySessionRow
              key={s.id}
              session={s}
              showProject={!projectOnly}
              stopLabel={t("happySessions.stop")}
              statusText={t(statusKey(s))}
              onStop={stop}
            />
          ))}
      </div>
    </div>
  );
}
