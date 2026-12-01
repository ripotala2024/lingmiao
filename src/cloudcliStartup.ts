import type { Project, Task } from "./types";

export type StartupSnapshot = {
  target: string;
  baseUrl: string;
  accountUsername: string;
  projects: Array<{ projectId: string; path?: string | null; fullPath?: string | null }>;
};

const normalizedPath = (value: unknown) =>
  typeof value === "string" ? value.trim().replace(/[\\/]+$/, "") : "";

// A local path is only evidence on the local machine. Never silently retarget
// an existing scoped association or an ambiguous historical ID.
export function planStartupAssociations(projects: Project[], snapshot: StartupSnapshot,
  tasks: Task[], activeTaskIds: Set<string>, unreadableProjects: ReadonlySet<string> = new Set()): Project[] {
  if (!snapshot || snapshot.target !== "local" || !snapshot.accountUsername?.trim() ||
      !Array.isArray(snapshot.projects)) return projects;
  try {
    const url = new URL(snapshot.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) ||
        !["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash) return projects;
  } catch { return projects; }
  const blocked = new Set(tasks.filter((task) => activeTaskIds.has(task.id)).map((task) => task.projectId));
  let changed = false;
  const next = projects.map((project) => {
    if (project.cloudCliAssociation || blocked.has(project.id) || unreadableProjects.has(project.id)) return project;
    const path = normalizedPath(project.path);
    if (!path) return project;
    const matches = snapshot.projects.filter((candidate) => candidate &&
      [candidate.path, candidate.fullPath].some((value) => normalizedPath(value) === path));
    if (matches.length !== 1) return project;
    const id = matches[0].projectId;
    if (typeof id !== "string" || !/^[a-zA-Z0-9._-]{1,120}$/.test(id) || id === "." || id === ".." ||
        snapshot.projects.filter((candidate) => candidate?.projectId === id).length !== 1 ||
        (project.cloudCliProjectId && project.cloudCliProjectId !== id)) return project;
    changed = true;
    return { ...project, cloudCliProjectId: undefined, cloudCliAssociation: {
      target: "local", baseUrl: snapshot.baseUrl, accountUsername: snapshot.accountUsername, projectId: id,
    }};
  });
  return changed ? next : projects;
}
