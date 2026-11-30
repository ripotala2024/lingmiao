import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, RefreshCw, Cloud, CircleAlert } from "lucide-react";
import { useI18n } from "../i18n";
import s from "../styles";
import type { CloudCliProjectAssociation } from "../types";
import { APP_SETTINGS_CHANGED_EVENT } from "./app-settings/types";
import { CloudCliSessionPreview } from "./cloudcli-entry/CloudCliSessionPreview";
import { CloudCliEmbeddedSession } from "./cloudcli-entry/CloudCliEmbeddedSession";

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
  accountUsername: string;
  projects: CloudCliWorkspaceProject[];
  matchedProjectId?: string | null;
  fetchedAt: string;
  embeddedAvailable?: boolean;
};

function sessionTitle(session: CloudCliWorkspaceSession): string {
  return session.summary?.trim() || session.title?.trim() || session.name?.trim() || session.id;
}

function projectPath(project: CloudCliWorkspaceProject): string {
  return project.path?.trim() || project.fullPath;
}

export function CloudCliWorkspacePanel({
  projectPath: appProjectPath,
  legacyProjectId,
  association,
  onAssociate,
}: {
  projectPath: string;
  legacyProjectId?: string;
  association?: CloudCliProjectAssociation;
  onAssociate: (association: CloudCliProjectAssociation) => void;
}) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<CloudCliWorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choosingProject, setChoosingProject] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [embeddedSessionId, setEmbeddedSessionId] = useState<string | null>(null);
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setSnapshot(null);
    setSelectedSessionId(null);
    setEmbeddedSessionId(null);
    setError(null);
    try {
      const next = await invoke<CloudCliWorkspaceSnapshot>("cloudcli_workspace_snapshot", {
        projectPath: appProjectPath,
      });
      if (requestSequence.current !== sequence) return;
      if (!next || !Array.isArray(next.projects) || !next.baseUrl || !next.accountUsername) {
        throw new Error("cloudcli.workspace.invalidResponse");
      }
      setSnapshot(next);
    } catch (cause) {
      if (requestSequence.current !== sequence) return;
      setSnapshot(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (requestSequence.current === sequence) setLoading(false);
    }
  }, [appProjectPath]);

  useEffect(() => {
    void refresh();
    const onChanged = () => void refresh();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
      // A slow response from an old project or account must never win.
      requestSequence.current++;
    };
  }, [refresh]);

  const matchedProject = useMemo(() => {
    if (!snapshot) return null;
    if (association) {
      if (
        association.target !== "local" ||
        association.baseUrl !== snapshot.baseUrl ||
        association.accountUsername !== snapshot.accountUsername
      ) return null;
      return snapshot.projects.find((project) => project.projectId === association.projectId) ?? null;
    }
    // Legacy IDs have no instance/account scope. Never silently reuse or fall back.
    if (legacyProjectId) return null;
    return snapshot.projects.find(
      (project) => project.projectId === snapshot.matchedProjectId,
    ) ?? null;
  }, [association, legacyProjectId, snapshot]);

  const associate = (projectId: string) => {
    if (!snapshot || loading) return;
    onAssociate({
      target: "local",
      baseUrl: snapshot.baseUrl,
      accountUsername: snapshot.accountUsername,
      projectId,
    });
    setChoosingProject(false);
    setSelectedSessionId(null);
    setEmbeddedSessionId(null);
  };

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

  if (association && snapshot?.embeddedAvailable && embeddedSessionId &&
    matchedProject?.sessions.some((session) => session.id === embeddedSessionId)) {
    return <CloudCliEmbeddedSession
      key={JSON.stringify([association, embeddedSessionId])}
      association={association}
      sessionId={embeddedSessionId}
      onBack={() => setEmbeddedSessionId(null)}
    />;
  }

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
              <div style={{ marginTop: 8, fontSize: 12, overflowWrap: "anywhere" }}>
                {snapshot.baseUrl} · {snapshot.accountUsername}
              </div>
              <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)" }}>
                {matchedProject
                  ? t("cloudcli.workspace.matched", { name: matchedProject.displayName })
                  : t(association || legacyProjectId
                      ? "cloudcli.workspace.reassociationRequired"
                      : "cloudcli.workspace.unmatched")}
              </div>
              {matchedProject && (
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  {!association && (
                    <button type="button" style={s.modalCancelBtn}
                      onClick={() => associate(matchedProject.projectId)}>
                      {t("cloudcli.workspace.associate")}
                    </button>
                  )}
                  <button type="button" style={s.modalCancelBtn}
                    onClick={() => setChoosingProject((previous) => !previous)}>
                    {t("cloudcli.workspace.chooseAnother")}
                  </button>
                </div>
              )}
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
                        {association && (
                          <button type="button" style={{ ...s.modalCancelBtn, marginTop: 8 }}
                            aria-pressed={selectedSessionId === session.id}
                            onClick={() => setSelectedSessionId(session.id)}>
                            {t("cloudcli.workspace.previewSession")}
                          </button>
                        )}
                        <div style={{ display: "flex", gap: 10, marginTop: 6, fontSize: 11, color: "var(--text-hint)" }}>
                          <span>{session.provider ?? "agent"}</span>
                          {session.handedOffAt ? (
                            <span>{t("cloudcli.workspace.cloudcliOwns")}</span>
                          ) : null}
                          {session.lastActivity || session.updatedAt ? (
                            <span>{session.lastActivity || session.updatedAt}</span>
                          ) : null}
                        </div>
                        {association && snapshot.embeddedAvailable && (
                          <button type="button" style={{ ...s.modalSaveBtn, marginTop: 8 }}
                            onClick={() => setEmbeddedSessionId(session.id)}>
                            {t("cloudcli.workspace.embedSession")}
                          </button>
                        )}
                        {association && selectedSessionId === session.id && (
                          <CloudCliSessionPreview
                            key={JSON.stringify([association, session.id])}
                            association={association}
                            sessionId={session.id}
                            onClose={() => setSelectedSessionId(null)}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              <div style={s.hooksPanelHint}>{t("cloudcli.workspace.associationHint")}</div>
            )}

            {snapshot.projects.length > 0 && (!matchedProject || choosingProject) && (
              <section style={{ marginTop: 18 }}>
                <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
                  {t("cloudcli.workspace.availableProjects")}
                </h3>
                <div style={{ display: "grid", gap: 8 }}>
                  {snapshot.projects.map((project) => (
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
                          onClick={() => associate(project.projectId)}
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
