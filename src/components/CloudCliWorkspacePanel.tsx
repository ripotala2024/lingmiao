import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import { ExternalLink, RefreshCw, Cloud, CircleAlert } from "lucide-react";
import { useI18n } from "../i18n";
import s from "../styles";
import type { CloudCliProjectAssociation, CloudCliToolHandler, CloudCliWorkspaceTool } from "../types";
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

type ProjectSessionsPage = {
  projectId: string;
  sessions: CloudCliWorkspaceSession[];
  sessionMeta: { total: number; hasMore: boolean };
};

type CloudCliWorkspaceSnapshot = {
  target?: string;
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
  sidebarHost,
  toolHandlerRef,
  onAssociate,
}: {
  projectPath: string;
  legacyProjectId?: string;
  association?: CloudCliProjectAssociation;
  sidebarHost?: HTMLDivElement | null;
  toolHandlerRef?: RefObject<CloudCliToolHandler | null>;
  onAssociate: (association: CloudCliProjectAssociation) => void;
}) {
  const { t } = useI18n();
  const [target, setTarget] = useState(association?.target ?? "local");
  const [instances, setInstances] = useState<Array<{ id: string; name: string }>>([]);
  const [instanceError, setInstanceError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<CloudCliWorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choosingProject, setChoosingProject] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [embeddedSessionId, setEmbeddedSessionId] = useState<string | null>(null);
  const [embeddedTool, setEmbeddedTool] = useState<CloudCliWorkspaceTool | undefined>();
  const toolPending = useRef(false);
  const requestSequence = useRef(0);
  const createPending = useRef(false);
  const [creating, setCreating] = useState(false);
  const [provider, setProvider] = useState<"claude" | "codex">("claude");
  const [query, setQuery] = useState("");
  const [createdSessionId, setCreatedSessionId] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [extraSessions, setExtraSessions] = useState<CloudCliWorkspaceSession[]>([]);
  const [pageMeta, setPageMeta] = useState<ProjectSessionsPage["sessionMeta"] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const pagingRef = useRef<number | null>(null);

  const resetPages = useCallback(() => {
    setExtraSessions([]);
    setPageMeta(null);
    setNextOffset(null);
    setPaging(false);
    setPageError(null);
    pagingRef.current = null;
  }, []);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    resetPages();
    setLoading(true);
    setSnapshot(null);
    setSelectedSessionId(null);
    setEmbeddedSessionId(null);
    setCreatedSessionId(null);
    setCreateError(null);
    setError(null);
    try {
      const next = await invoke<CloudCliWorkspaceSnapshot>("cloudcli_workspace_snapshot", {
        projectPath: appProjectPath,
        ...(target === "local" ? {} : { target }),
      });
      if (requestSequence.current !== sequence) return;
      if (!next || !Array.isArray(next.projects) || !next.baseUrl || !next.accountUsername ||
        (next.target ?? "local") !== target) {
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
  }, [appProjectPath, target, resetPages]);

  useEffect(() => {
    const requestSequenceRef = requestSequence;
    void refresh();
    const onChanged = () => void refresh();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
      // A slow response from an old project or account must never win.
      requestSequenceRef.current++;
    };
  }, [refresh]);

  const matchedProject = useMemo(() => {
    if (!snapshot) return null;
    if (association) {
      if (
        association.target !== target || (snapshot.target ?? "local") !== target ||
        association.baseUrl !== snapshot.baseUrl ||
        association.accountUsername !== snapshot.accountUsername
      ) return null;
      return snapshot.projects.find((project) => project.projectId === association.projectId) ?? null;
    }
    // Legacy IDs have no instance/account scope. Never silently reuse or fall back.
    if (legacyProjectId || target !== "local") return null;
    return snapshot.projects.find(
      (project) => project.projectId === snapshot.matchedProjectId,
    ) ?? null;
  }, [association, legacyProjectId, snapshot, target]);

  const associate = (projectId: string) => {
    if (!snapshot || loading || createPending.current) return;
    onAssociate({
      target,
      baseUrl: snapshot.baseUrl,
      accountUsername: snapshot.accountUsername,
      projectId,
    });
    resetPages();
    setChoosingProject(false);
    setSelectedSessionId(null);
    setEmbeddedSessionId(null);
    setCreatedSessionId(null);
    setCreateError(null);
    requestSequence.current++;
  };

  const openCloudCli = async () => {
    setOpening(true);
    setError(null);
    try {
      await invoke("cloudcli_open_window", { target });
    } catch (cause) {
      setError(String(cause));
    } finally {
      setOpening(false);
    }
  };

  const loadInstances = async () => {
    setInstanceError(null);
    try {
      const list = await invoke<Array<{ id: string; name: string }>>("cloudcli_list_remotes");
      if (!Array.isArray(list)) throw new Error("cloudcli.workspace.invalidResponse");
      setInstances(list.filter((item) => item && typeof item.id === "string" &&
        typeof item.name === "string" && item.id && item.id !== "local"));
    } catch (cause) {
      setInstanceError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const changeTarget = (next: string) => {
    if (next === target || createPending.current) return;
    requestSequence.current++;
    resetPages();
    setSnapshot(null);
    setSelectedSessionId(null);
    setEmbeddedSessionId(null);
    setCreatedSessionId(null);
    setCreateError(null);
    setChoosingProject(false);
    setLoading(true);
    setTarget(next);
  };

  const selectCloudSession = (id: string) => {
    if (id === embeddedSessionId) return;
    setSelectedSessionId(id);
    setEmbeddedTool(undefined);
    setEmbeddedSessionId(snapshot?.embeddedAvailable ? id : null);
  };

  const createCloudSession = async () => {
    if (!association || !matchedProject || loading || createPending.current || createError || createdSessionId) return;
    createPending.current = true;
    setCreating(true);
    setCreateError(null);
    const sequence = requestSequence.current;
    try {
      const result = await invoke<{ sessionId: string }>("cloudcli_workspace_create_session", {
        association, provider,
      });
      if (requestSequence.current !== sequence) return;
      if (!result?.sessionId) throw new Error("cloudcli.workspace.createUncertain");
      // Use the returned server ID, not a locally fabricated task. The new
      // session can be opened even before a project snapshot indexes it.
      setCreatedSessionId(result.sessionId);
      selectCloudSession(result.sessionId);
    } catch (cause) {
      if (requestSequence.current === sequence) setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      createPending.current = false;
      setCreating(false);
    }
  };

  const sessions = Array.from(new Map(
    [...(matchedProject?.sessions ?? []), ...extraSessions].map((session) => [session.id, session]),
  ).values());
  const hasMore = pageMeta?.hasMore ?? matchedProject?.sessionMeta?.hasMore ?? false;
  const sessionTotal = pageMeta?.total ?? matchedProject?.sessionMeta?.total ?? sessions.length;

  const loadMore = async () => {
    if (!association || !matchedProject || loading || !hasMore || pagingRef.current !== null) return;
    const sequence = requestSequence.current;
    const offset = nextOffset ?? matchedProject.sessions.length;
    pagingRef.current = sequence;
    setPaging(true);
    setPageError(null);
    try {
      const page = await invoke<ProjectSessionsPage>("cloudcli_workspace_project_sessions", { association, offset });
      if (requestSequence.current !== sequence) return;
      if (!page || page.projectId !== association.projectId || !Array.isArray(page.sessions)
        || typeof page.sessionMeta?.hasMore !== "boolean" || !Number.isSafeInteger(page.sessionMeta.total)
        || page.sessions.length > 20 || (page.sessions.length === 0 && page.sessionMeta.hasMore)) {
        throw new Error("cloudcli.workspace.invalidResponse");
      }
      // Advance by raw server rows, not deduplicated rows; recent activity can
      // move an item between offset pages. Refresh resets the pagination.
      setExtraSessions((previous) => [...previous, ...page.sessions]);
      setNextOffset(offset + page.sessions.length);
      setPageMeta(page.sessionMeta);
    } catch (cause) {
      if (requestSequence.current === sequence) setPageError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (pagingRef.current === sequence) {
        pagingRef.current = null;
        setPaging(false);
      }
    }
  };
  const pageControls = association && matchedProject && (sidebarHost || hasMore || pageError || nextOffset !== null) && (
    <div style={{ display: "grid", gap: 6 }}>
      <span style={s.hooksPanelHint}>{t("cloudcli.workspace.loadedSessions", { loaded: sessions.length, total: sessionTotal })}</span>
      {pageError && <div role="alert">{t(pageError)}</div>}
      {hasMore && <button type="button" style={s.modalCancelBtn} disabled={paging}
        onClick={() => void loadMore()}>{t(paging ? "cloudcli.workspace.loading" : "cloudcli.workspace.loadMore")}</button>}
    </div>
  );
  const selectedSession = sessions.find((session) => session.id === selectedSessionId);
  const canOpenSelected = !!selectedSession || (!!createdSessionId && createdSessionId === selectedSessionId);

  useEffect(() => {
    if (!toolHandlerRef) return;
    const handler: CloudCliToolHandler = async (tool) => {
      if (!association || !matchedProject || loading || !selectedSessionId || !canOpenSelected) {
        throw new Error("cloudcli.workspace.selectSessionForTool");
      }
      // Never tear down an active native child (chat drafts, shell, editor).
      // A fresh tool window has its own initial tab; the existing child stays.
      if (snapshot?.embeddedAvailable && !embeddedSessionId) {
        setEmbeddedTool(tool);
        setEmbeddedSessionId(selectedSessionId);
        return;
      }
      if (toolPending.current) return;
      toolPending.current = true;
      try {
        await invoke("cloudcli_open_workspace_tool", { association, sessionId: selectedSessionId, tool });
      } finally {
        toolPending.current = false;
      }
    };
    toolHandlerRef.current = handler;
    return () => {
      if (toolHandlerRef.current === handler) toolHandlerRef.current = null;
    };
  }, [toolHandlerRef, association, matchedProject, loading, selectedSessionId, canOpenSelected,
    snapshot?.embeddedAvailable, embeddedSessionId]);

  const sidebar = sidebarHost && createPortal(
    <div style={{ padding: 8, display: "grid", gap: 8 }}>
      <strong>{t("cloudcli.workspace.cloudTasks")}</strong>
      {loading && <span>{t("cloudcli.workspace.loading")}</span>}
      {!loading && (!association || !matchedProject) && <span>{t("cloudcli.workspace.associationHint")}</span>}
      {error && <span role="alert">{t(error)}</span>}
      {!loading && (!association || !matchedProject) && <button type="button" style={s.modalCancelBtn} onClick={() => void refresh()}>{t("cloudcli.workspace.refresh")}</button>}
      {association && matchedProject && <>
        <select aria-label={t("cloudcli.workspace.newProvider")} value={provider}
          disabled={creating} onChange={(event) => setProvider(event.target.value === "codex" ? "codex" : "claude")}>
          <option value="claude">Claude Code</option>
          <option value="codex">Codex</option>
        </select>
        <button type="button" style={s.modalSaveBtn} disabled={creating || loading || !!createError || !!createdSessionId}
          onClick={() => void createCloudSession()}>{t("cloudcli.workspace.newCloudSession")}</button>
        {createError && <div role="alert">{t(createError)}</div>}
        {createdSessionId && <span style={s.hooksPanelHint}>{t("cloudcli.workspace.refreshBeforeCreate")}</span>}
        <input aria-label={t("task.searchTasks")} placeholder={t("task.searchTasks")}
          value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="button" style={s.modalCancelBtn} disabled={loading || creating}
          onClick={() => void refresh()}>{t("cloudcli.workspace.refresh")}</button>
        {createdSessionId && !sessions.some((session) => session.id === createdSessionId) && (
          <button type="button" style={s.modalCancelBtn} aria-pressed={selectedSessionId === createdSessionId}
            onClick={() => selectCloudSession(createdSessionId)}>{t("cloudcli.workspace.createdSession")}</button>
        )}
        {sessions.filter((session) => [sessionTitle(session), session.provider ?? "", session.id]
          .some((value) => value.toLowerCase().includes(query.trim().toLowerCase())))
          .map((session) => (
            <button key={session.id} type="button"
              style={selectedSessionId === session.id ? s.newTaskRowActive : s.newTaskRowInactive}
              aria-pressed={selectedSessionId === session.id} onClick={() => selectCloudSession(session.id)}>
              <span style={{ overflowWrap: "anywhere", textAlign: "left" }}>{sessionTitle(session)}</span>
            </button>
          ))}
        {pageControls}
      </>}
    </div>, sidebarHost);

  if (association && snapshot?.embeddedAvailable && embeddedSessionId &&
    matchedProject && (sessions.some((session) => session.id === embeddedSessionId) || createdSessionId === embeddedSessionId)) {
    return <>{sidebar}<CloudCliEmbeddedSession
      key={JSON.stringify([association, embeddedSessionId])}
      association={association}
      sessionId={embeddedSessionId}
      tool={embeddedTool}
      onBack={() => { setEmbeddedSessionId(null); setSelectedSessionId(null); setEmbeddedTool(undefined); }}
    /></>;
  }
  if (sidebarHost !== undefined && association && matchedProject && selectedSessionId && canOpenSelected) {
    return <>{sidebar}<div style={{ height: "100%", overflow: "auto", padding: 18 }}>
      <h3>{selectedSession ? sessionTitle(selectedSession) : t("cloudcli.workspace.newCloudSession")}</h3>
      <CloudCliSessionPreview key={JSON.stringify([association, selectedSessionId])}
        association={association} sessionId={selectedSessionId} onClose={() => setSelectedSessionId(null)} />
    </div></>;
  }

  return (
    <>{sidebar}<div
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
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <label>
            {t("cloudcli.workspace.instance")}
            <select aria-label={t("cloudcli.workspace.instance")} value={target}
              disabled={creating} onChange={(event) => changeTarget(event.target.value)}>
              <option value="local">{t("cloudcli.workspace.localInstance")}</option>
              {target !== "local" && !instances.some((item) => item.id === target) &&
                <option value={target}>{target}</option>}
              {instances.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" style={s.modalCancelBtn} onClick={() => void loadInstances()}>
            {t("cloudcli.workspace.loadInstances")}
          </button>
        </div>
        {instanceError && <div role="alert">{t(instanceError)}</div>}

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
            disabled={loading || creating}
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
                    disabled={creating} onClick={() => setChoosingProject((previous) => !previous)}>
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
                    {sessionTotal}{" "}
                    {t("cloudcli.workspace.sessions")}
                  </span>
                </div>
                {sessions.length === 0 ? (
                  <div style={s.hooksPanelHint}>{t("cloudcli.workspace.noSessions")}</div>
                ) : sidebarHost && association ? (
                  <p style={s.hooksPanelHint}>{t("cloudcli.workspace.selectCloudTask")}</p>
                ) : (
                  <div style={{ display: "grid", gap: 8 }}>
                    {sessions.map((session) => (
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
                            onClick={() => { setEmbeddedTool(undefined); setEmbeddedSessionId(session.id); }}>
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
                {!sidebarHost && pageControls}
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
    </div></>
  );
}
