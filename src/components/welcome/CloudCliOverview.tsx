import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CloudCliProjectAssociation, Project } from "../../types";
import { useI18n } from "../../i18n";
import { APP_SETTINGS_CHANGED_EVENT } from "../app-settings/types";
import s from "../../styles";

type Run = {
  sessionId: string; provider: string; startedAt: number; background: boolean;
  summary?: string | null; statusText?: string | null;
};
export type Observation = {
  target: string; observedAt: string; unresolved: number;
  projects: Array<{ projectId: string; available: boolean; running: Run[] }>;
};
type Group = { key: string; scope: CloudCliProjectAssociation; projects: Project[]; associations: CloudCliProjectAssociation[] };
type Result = { data?: Observation; error?: string };

export function groupLinkedProjects(projects: Project[]): Group[] {
  const groups = new Map<string, Group>();
  for (const project of projects) {
    const scope = project.cloudCliAssociation;
    if (!scope) continue;
    const key = JSON.stringify([scope.target, scope.baseUrl, scope.accountUsername]);
    let group = groups.get(key);
    if (!group) {
      group = { key, scope, projects: [], associations: [] };
      groups.set(key, group);
    }
    group.projects.push(project);
    if (!group.associations.some((a) => a.projectId === scope.projectId)) group.associations.push(scope);
  }
  return [...groups.values()];
}

export function validObservation(data: Observation, group: Group): boolean {
  if (!data || data.target !== group.scope.target || !Number.isFinite(Date.parse(data.observedAt))
    || !Number.isSafeInteger(data.unresolved) || data.unresolved < 0 || !Array.isArray(data.projects)) return false;
  const ids = new Set(group.associations.map((a) => a.projectId));
  const returned = new Set<string>();
  for (const p of data.projects) {
    if (!p || !ids.has(p.projectId) || returned.has(p.projectId) || typeof p.available !== "boolean"
      || !Array.isArray(p.running) || p.running.some((run) => !run || typeof run.sessionId !== "string"
        || typeof run.provider !== "string" || typeof run.background !== "boolean")) return false;
    returned.add(p.projectId);
  }
  return returned.size === ids.size;
}

export function CloudCliOverview({ projects, onProjectClick }: {
  projects: Project[]; onProjectClick: (project: Project) => void;
}) {
  const { t } = useI18n();
  const groups = useMemo(() => groupLinkedProjects(projects), [projects]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [now, setNow] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const openingRef = useRef(false);
  const epoch = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++epoch.current;
    setResults({});
    setRefreshing(true);
    setNow(Date.now());
    // Limit concurrent instance probes; isolate failures and publish each group as it settles.
    let next = 0;
    const worker = async () => {
      while (epoch.current === sequence && next < groups.length) {
        const group = groups[next++];
        let result: Result;
        try {
          const data = await invoke<Observation>("cloudcli_workspace_overview", { associations: group.associations });
          if (!validObservation(data, group)) throw new Error("cloudcli.overview.invalidResponse");
          result = { data };
        } catch (cause) {
          result = { error: cause instanceof Error ? cause.message : String(cause) };
        }
        if (epoch.current !== sequence) return;
        setResults((previous) => ({ ...previous, [group.key]: result }));
        setNow(Date.now());
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, groups.length) }, worker));
    if (epoch.current === sequence) setRefreshing(false);
  }, [groups]);

  useEffect(() => {
    const epochRef = epoch;
    void refresh();
    const changed = () => void refresh();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, changed);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      epochRef.current++;
      window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, changed);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const openSession = async (scope: CloudCliProjectAssociation, id: string) => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(id);
    setLaunchError(null);
    try { await invoke("cloudcli_open_workspace_session", { association: scope, sessionId: id }); }
    catch (cause) { setLaunchError(cause instanceof Error ? cause.message : String(cause)); }
    finally { openingRef.current = false; setOpening(null); }
  };

  return <div style={{ ...s.welcomePane, overflow: "auto", padding: 20 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
      <h2>{t("cloudcli.overview.title")}</h2>
      <button type="button" style={s.modalCancelBtn} disabled={refreshing} onClick={() => void refresh()}>{t("cloudcli.overview.refresh")}</button>
    </div>
    <p style={s.hooksPanelHint}>{t("cloudcli.overview.hint")}</p>
    <p style={s.hooksPanelHint}>{t("cloudcli.overview.unlinked", { count: projects.filter((p) => !p.cloudCliAssociation).length })}</p>
    {launchError && <div role="alert">{t(launchError)}</div>}
    {groups.length === 0 && <p>{t("cloudcli.overview.empty")}</p>}
    {groups.map((group) => {
      const result = results[group.key];
      const data = result?.data;
      const stale = data ? now - Date.parse(data.observedAt) > 60_000 || Date.parse(data.observedAt) - now > 5_000 : false;
      return <section key={group.key} style={{ padding: 12, marginBottom: 12, border: "1px solid var(--border-dim)", borderRadius: 8 }}>
        <strong style={{ overflowWrap: "anywhere" }}>{group.scope.baseUrl} · {group.scope.accountUsername}</strong>
        {!result && <p>{t("cloudcli.overview.loading")}</p>}
        {result?.error && <p role="alert">{t(result.error)}</p>}
        {data && <p style={s.hooksPanelHint}>{t("cloudcli.overview.observedAt")}: {new Date(data.observedAt).toLocaleString()}</p>}
        {stale && <p role="status">{t("cloudcli.overview.stale")}</p>}
        {!!data?.unresolved && <p role="status">{t("cloudcli.overview.partial", { count: data.unresolved })}</p>}
        {group.associations.map((scope) => {
          const aliases = group.projects.filter((p) => p.cloudCliAssociation?.projectId === scope.projectId);
          const observed = data?.projects.find((p) => p.projectId === scope.projectId);
          const unknown = !observed?.available || stale || !!data?.unresolved;
          return <div key={scope.projectId} style={{ borderTop: "1px solid var(--border-dim)", padding: "10px 0" }}>
            <strong>{aliases.map((p) => p.name).join(" / ")}</strong>
            <p style={s.hooksPanelHint}>{unknown ? t("cloudcli.overview.unknown") :
              observed?.running.length ? t("cloudcli.overview.active") : t("cloudcli.overview.noActivity")}</p>
            {aliases.map((project) => <button key={project.id} type="button" style={s.modalCancelBtn}
              onClick={() => onProjectClick(project)}>{t("cloudcli.overview.openProject")}: {project.name}</button>)}
            {observed?.running.map((run) => <div key={run.sessionId} style={{ marginTop: 8, overflowWrap: "anywhere" }}>
              <div>{run.summary?.trim() || run.sessionId} · {run.provider}</div>
              <div style={s.hooksPanelHint}>{t(run.background ? "cloudcli.overview.background" : "cloudcli.overview.active")}{run.statusText ? " · " + run.statusText : ""}</div>
              <button type="button" style={s.modalCancelBtn} disabled={opening !== null || stale}
                onClick={() => void openSession(scope, run.sessionId)}>{t("cloudcli.overview.openSession")}</button>
            </div>)}
          </div>;
        })}
      </section>;
    })}
  </div>;
}
