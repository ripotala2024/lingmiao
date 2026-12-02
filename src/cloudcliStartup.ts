import type { Project, Task } from "./types";

export const CLOUDCLI_RESCAN_EVENT = "lingmiao:cloudcli-rescan";
export const CLOUDCLI_CONNECTION_SAVED_EVENT = "lingmiao:cloudcli-connection-saved";

export type StartupContext = {
  dataDir: string; loginHome: string | null; nativeHome: boolean;
  credentialsSaved: boolean; baseUrl: string; accountUsername: string | null;
};
export type StartupSnapshot = {
  target: string;
  baseUrl: string;
  accountUsername: string;
  projects: Array<{ projectId: string; path?: string | null; fullPath?: string | null; displayName?: string }>;
  canonicalProjectPaths?: Record<string, string>;
  discoveredPaths?: Record<string, string>;
};
export type StartupRecovery = {
  stage: "read" | "service" | "auth" | "scan" | "associate" | "done";
  context?: StartupContext;
  service?: { running: boolean; url: string | null; ownedByUs: boolean; version: string | null };
  error?: string;
  serviceError?: string;
  linked?: number;
  added?: number;
  unlinked?: number;
  discovered?: number;
  fullScan?: boolean;
};
export function startupScope(context: StartupContext): string {
  return "lingmiao:cloudcli-discovery:v2:" + JSON.stringify([
    context.dataDir, context.baseUrl.trim().replace(/\/+$/, ""), context.accountUsername,
  ]);
}
const normalizedPath = (value: unknown) =>
  typeof value === "string" ? value.trim().replace(/[\\/]+$/, "") : "";
function own(map: Record<string, string> | undefined, key: string) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(id) && id !== "." && id !== "..";
}

// Native paths are verified by Rust for real startup scans. Preserve exact
// navigation metadata and never retarget existing scoped associations.
export function planStartupAssociations(projects: Project[], snapshot: StartupSnapshot,
  tasks: Task[], activeTaskIds: Set<string>, unreadableProjects: ReadonlySet<string> = new Set(),
  options: { importMissing?: boolean; now?: number } = {}): Project[] {
  if (!snapshot || snapshot.target !== "local" || !snapshot.accountUsername?.trim() ||
      !Array.isArray(snapshot.projects)) return projects;
  try {
    const url = new URL(snapshot.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) ||
        !["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash) return projects;
  } catch { return projects; }
  const blocked = new Set(tasks.filter((task) => activeTaskIds.has(task.id) ||
    task.status === "detached").map((task) => task.projectId));
  const ids = new Map<string, number>();
  for (const candidate of snapshot.projects) {
    if (validId(candidate?.projectId)) ids.set(candidate.projectId, (ids.get(candidate.projectId) ?? 0) + 1);
  }
  const scope = (id: string) => ({
    target: "local", baseUrl: snapshot.baseUrl, accountUsername: snapshot.accountUsername, projectId: id,
  });
  const candidatePaths = (candidate: StartupSnapshot["projects"][number]) => snapshot.discoveredPaths
    ? [normalizedPath(own(snapshot.discoveredPaths, candidate.projectId))]
    : [normalizedPath(candidate.path), normalizedPath(candidate.fullPath)];
  const localPath = (project: Project) => snapshot.canonicalProjectPaths
    ? normalizedPath(own(snapshot.canonicalProjectPaths, project.id))
    : normalizedPath(project.path);
  const candidates = snapshot.projects.filter((candidate) => validId(candidate?.projectId) && ids.get(candidate.projectId) === 1);
  let changed = false;
  const next = projects.map((project) => {
    if (project.cloudCliAssociation || blocked.has(project.id) || unreadableProjects.has(project.id)) return project;
    const path = localPath(project);
    if (!path) return project;
    const matches = candidates.filter((candidate) => candidatePaths(candidate).includes(path));
    if (matches.length !== 1) return project;
    const id = matches[0].projectId;
    if (project.cloudCliProjectId && project.cloudCliProjectId !== id) return project;
    changed = true;
    return { ...project, cloudCliProjectId: undefined, cloudCliAssociation: scope(id) };
  });
  // Only the initial successful migration (or explicit rescan) may append
  // shortcuts. Routine retries must not resurrect deliberately removed items.
  if (options.importMissing && snapshot.discoveredPaths) {
    const occupiedPaths = new Set(projects.flatMap((p) => [localPath(p), normalizedPath(p.path)]));
    const occupiedIds = new Set(next.map((p) => p.id));
    const occupiedNames = new Set(next.map((p) => p.name.toLocaleLowerCase()));
    const linked = new Set(next.filter((p) => p.cloudCliAssociation?.target === "local" &&
      p.cloudCliAssociation.baseUrl === snapshot.baseUrl &&
      p.cloudCliAssociation.accountUsername === snapshot.accountUsername).map((p) => p.cloudCliAssociation?.projectId));
    let nextId = options.now ?? Date.now();
    for (const candidate of candidates) {
      const path = normalizedPath(own(snapshot.discoveredPaths, candidate.projectId));
      if (!path || occupiedPaths.has(path) || linked.has(candidate.projectId) ||
          candidates.filter((p) => candidatePaths(p).includes(path)).length !== 1) continue;
      const baseName = candidate.displayName?.trim() || path.split(/[\\/]/).pop() || path;
      let name = baseName, suffix = 2;
      while (occupiedNames.has(name.toLocaleLowerCase())) name = baseName + " (" + suffix++ + ")";
      while (occupiedIds.has(String(nextId))) nextId++;
      const id = String(nextId++);
      next.push({ id, name, path, lastOpenedAt: 0, cloudCliAssociation: scope(candidate.projectId) });
      occupiedIds.add(id); occupiedPaths.add(path); occupiedNames.add(name.toLocaleLowerCase());
      linked.add(candidate.projectId);
      changed = true;
    }
  }
  return changed ? next : projects;
}
