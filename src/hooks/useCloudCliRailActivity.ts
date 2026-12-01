import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Project } from "../types";
import type { ProjectActivity } from "../components/project-rail/activity";
import { groupLinkedProjects, validObservation, type Observation } from "../components/welcome/CloudCliOverview";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

export function useCloudCliRailActivity(projects: Project[], enabled: boolean) {
  // Scope-only key: project navigation/renaming must not trigger another probe.
  const key = JSON.stringify(projects.map(({ id, cloudCliAssociation }) => ({ id, cloudCliAssociation })));
  const groups = useMemo(() => groupLinkedProjects(JSON.parse(key) as Project[]), [key]);
  const [result, setResult] = useState<{ key: string; activity: Map<string, ProjectActivity>; expiresAt: number } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let generation = 0;
    let running = false;
    let pending = false;
    const refresh = async () => {
      if (disposed) return;
      setResult((previous) => previous && previous.expiresAt <= Date.now() ? null : previous);
      if (running) { pending = true; return; }
      running = true;
      const current = ++generation;
      const activity = new Map<string, ProjectActivity>();
      let next = 0;
      let expiresAt = Date.now() + 60_000;
      const worker = async () => {
        while (!disposed && current === generation && next < groups.length) {
          const group = groups[next++];
          try {
            const data = await invoke<Observation>("cloudcli_workspace_overview", { associations: group.associations });
            if (!validObservation(data, group) || Math.abs(Date.now() - Date.parse(data.observedAt)) > 60_000) continue;
            expiresAt = Math.min(expiresAt, Date.parse(data.observedAt) + 60_000);
            for (const project of group.projects) {
              const row = data.projects.find((p) => p.projectId === project.cloudCliAssociation?.projectId);
              // Running is an authoritative positive observation; statusText is
              // free-form and cannot be used to invent permission-wait counts.
              if (row?.available && row.running.length) activity.set(project.id, { status: "running", attentionCount: 0 });
            }
          } catch { /* Offline/unavailable is not an old APP task status. */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, groups.length) }, worker));
      if (!disposed && current === generation) setResult({ key, activity, expiresAt });
      running = false;
      if (pending && !disposed) { pending = false; void refresh(); }
    };
    const invalidate = () => { generation++; setResult(null); void refresh(); };
    const onFocus = () => void refresh();
    void refresh();
    const timer = window.setInterval(onFocus, 30_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, invalidate);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, invalidate);
    };
  }, [enabled, groups, key]);
  return useMemo(() => enabled && result?.key === key ? result.activity : new Map<string, ProjectActivity>(), [enabled, result, key]);
}
