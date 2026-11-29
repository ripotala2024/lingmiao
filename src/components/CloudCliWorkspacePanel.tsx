import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, RefreshCw, Cloud, CircleAlert } from "lucide-react";
import { useI18n } from "../i18n";
import s from "../styles";

type CloudCliWorkspaceSession = {
  id: string;
  summary?: string | null;
  title?: string | null;
  name?: string | null;
  provider?: string | null;
  lastActivity?: string | null;
  updatedAt?: string | null;
  messageCount?: number | null;
  handedOffAt?: string | null;
};

type CloudCliWorkspaceProject = {
  projectId: string;
  displayName: string;
  fullPath: string;
  path?: string | null;
  sessions: CloudCliWorkspaceSession[];
  sessionMeta?: { total?: number | null; hasMore?: boolean | null };
};

type CloudCliWorkspaceSnapshot = {
  baseUrl: string;
  projects: CloudCliWorkspaceProject[];
  matchedProjectId?: string | null;
  fetchedAt: string;
};

function sessionTitle(session: CloudCliWorkspaceSession): string {
  return session.summary?.trim() || session.title?.trim() || session.name?.trim() || session.id;
}

function projectPath(project: CloudCliWorkspaceProject): string {
  return project.path?.trim() || project.fullPath;
}

export function CloudCliWorkspacePanel({
  projectPath: appProjectPath,
  associatedProjectId,
  onAssociate,
}: {
  projectPath: string;
  associatedProjectId?: string;
  onAssociate: (projectId: string) => void;
}) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<CloudCliWorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await invoke<CloudCliWorkspaceSnapshot>("cloudcli_workspace_snapshot", {
        projectPath: appProjectPath,
      });
      setSnapshot(next);
    } catch (cause) {
      setSnapshot(null);
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, [appProjectPath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const matchedProject = useMemo(() => {
    if (!snapshot) return null;
    const associated = associatedProjectId
      ? snapshot.projects.find((project) => project.projectId === associatedProjectId)
      : null;
    return associated ?? snapshot.projects.find(
      (project) => project.projectId === snapshot.matchedProjectId,
    ) ?? null;
  }, [associatedProjectId, snapshot]);

  const openCloudCli = async () => {
    setOpening(true);
    setError(null);
    try {
      await invoke("cloudcli_open_window", { target: "local" });
    } catch (cause) {
      setError(String(cause));
    } finally {
      setOpening(false);
    }
  };

  return (
    <div
      style={{
        height: "100%",
        overflow: "auto",
        padding: 24,
        background: "var(--bg-primary)",
        color: "var(--text-primary)",
      }}
    >
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          <Cloud size={20} color="var(--accent-primary)" />
          <h2 style={{ margin: 0, fontSize: 18 }}>{t("cloudcli.workspace.title")}</h2>
        </div>
        <p style={{ ...s.hooksPanelHint, margin: "0 0 18px" }}>
          {t("cloudcli.workspace.subtitle")}
        </p>

        <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
          <button
            type="button"
            onClick={() => void openCloudCli()}
            disabled={opening}
            style={s.modalSaveBtn}
          >
            <ExternalLink size={14} />
            {opening ? t("cloudcli.workspace.opening") : t("cloudcli.workspace.open")}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            style={s.modalCancelBtn}
          >
            <RefreshCw size={14} />
            {t("cloudcli.workspace.refresh")}
          </button>
        </div>

        {loading && <div style={s.hooksPanelHint}>{t("cloudcli.workspace.loading")}</div>}

        {error && (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              padding: 12,
              marginBottom: 16,
              border: "1px solid var(--danger)",
              borderRadius: 8,
              color: "var(--danger)",
            }}
          >
            <CircleAlert size={16} />
            <span>{t(error)}</span>
          </div>
        )}

        {!loading && snapshot && (
          <>
            <div
              style={{
                padding: 12,
                marginBottom: 16,
                border: "1px solid var(--border-dim)",
                borderRadius: 8,
                background: "var(--bg-secondary)",
              }}
            >
              <div style={{ fontSize: 12, color: "var(--text-hint)", marginBottom: 5 }}>
                {t("cloudcli.workspace.target")}
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {matchedProject ? projectPath(matchedProject) : appProjectPath}
              </div>
              <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)" }}>
                {matchedProject
                  ? t("cloudcli.workspace.matched", { name: matchedProject.displayName })
                  : t("cloudcli.workspace.unmatched")}
              </div>
            </div>

            {matchedProject ? (
              <section>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 10 }}>
                  <h3 style={{ margin: 0, fontSize: 15 }}>{matchedProject.displayName}</h3>
                  <span style={{ fontSize: 11, color: "var(--text-hint)" }}>
                    {matchedProject.sessionMeta?.total ?? matchedProject.sessions.length}{" "}
                    {t("cloudcli.workspace.sessions")}
                  </span>
                </div>
                {matchedProject.sessions.length === 0 ? (
                  <div style={s.hooksPanelHint}>{t("cloudcli.workspace.noSessions")}</div>
                ) : (
                  <div style={{ display: "grid", gap: 8 }}>
                    {matchedProject.sessions.map((session) => (
                      <div
                        key={session.id}
                        style={{
                          padding: 12,
                          border: "1px solid var(--border-dim)",
                          borderRadius: 8,
                          background: "var(--bg-secondary)",
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{sessionTitle(session)}</div>
                        <div style={{ display: "flex", gap: 10, marginTop: 6, fontSize: 11, color: "var(--text-hint)" }}>
                          <span>{session.provider ?? "agent"}</span>
                          {session.handedOffAt ? (
                            <span>{t("cloudcli.workspace.cloudcliOwns")}</span>
                          ) : null}
                          {session.lastActivity || session.updatedAt ? (
                            <span>{session.lastActivity || session.updatedAt}</span>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              <div style={s.hooksPanelHint}>{t("cloudcli.workspace.associationHint")}</div>
            )}

            {snapshot.projects.length > 0 && !matchedProject && (
              <section style={{ marginTop: 18 }}>
                <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
                  {t("cloudcli.workspace.availableProjects")}
                </h3>
                <div style={{ display: "grid", gap: 8 }}>
                  {snapshot.projects.slice(0, 20).map((project) => (
                    <div
                      key={project.projectId}
                      style={{
                        padding: 10,
                        border: "1px solid var(--border-dim)",
                        borderRadius: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{project.displayName}</div>
                        <button
                          type="button"
                          style={s.modalCancelBtn}
                          onClick={() => onAssociate(project.projectId)}
                        >
                          {t("cloudcli.workspace.associate")}
                        </button>
                      </div>
                      <div style={{ marginTop: 4, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-hint)" }}>
                        {projectPath(project)}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
