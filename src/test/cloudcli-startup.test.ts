import { describe, expect, it } from "vitest";
import { planStartupAssociations, startupScope } from "../cloudcliStartup";
import type { Project, Task } from "../types";

const project: Project = { id: "1", path: "/repo/new-api/", name: "new-api", lastOpenedAt: 3, hiddenFromRail: true };
const snapshot = { target: "local", baseUrl: "http://127.0.0.1:3001", accountUsername: "local",
  projects: [{ projectId: "p.1", fullPath: "/repo/new-api" }] };
describe("CloudCLI first startup cutover", () => {
  it("preserves navigation and only adds the scoped association once", () => {
    const result = planStartupAssociations([project], snapshot, [], new Set());
    expect(result[0]).toMatchObject({ ...project, cloudCliAssociation: {
      target: "local", baseUrl: snapshot.baseUrl, accountUsername: "local", projectId: "p.1" } });
    expect(planStartupAssociations(result, snapshot, [], new Set())).toBe(result);
  });
  it("does not match remote URLs, ambiguous paths, or conflicting legacy IDs", () => {
    const input = [project];
    expect(planStartupAssociations(input, { ...snapshot, baseUrl: "https://other.example" }, [], new Set())).toBe(input);
    expect(planStartupAssociations(input, { ...snapshot, projects: [...snapshot.projects, { projectId: "p2", fullPath: "/repo/new-api" }] }, [], new Set())).toBe(input);
    const conflicting = [{ ...project, cloudCliProjectId: "old" }];
    expect(planStartupAssociations(conflicting, snapshot, [], new Set())).toBe(conflicting);
  });
  it("does not cut over a project with a live legacy child", () => {
    const input = [project];
    expect(planStartupAssociations(input, snapshot, [{ id: "task", projectId: "1" } as Task], new Set(["task"]))).toBe(input);
  });
  it("does not associate a project whose legacy records could not be read", () => {
    const input = [project];
    expect(planStartupAssociations(input, snapshot, [], new Set(), new Set(["1"]))).toBe(input);
  });
  it("does not rewrite existing scoped associations when account changes", () => {
    const input = planStartupAssociations([project], snapshot, [], new Set());
    expect(planStartupAssociations(input, { ...snapshot, accountUsername: "other" }, [], new Set())).toBe(input);
  });
  it("matches canonical paths and appends only verified existing projects during the first scan", () => {
    const expanded = { ...snapshot, projects: [
      ...snapshot.projects,
      { projectId: "p2", fullPath: "/repo/other", displayName: "new-api" },
      { projectId: "gone", fullPath: "/repo/missing" },
    ], canonicalProjectPaths: { "1": "/repo/new-api" },
      discoveredPaths: { "p.1": "/repo/new-api", p2: "/repo/other" } };
    const result = planStartupAssociations([project], expanded, [], new Set(), new Set(), { importMissing: true, now: 10 });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ ...project, cloudCliAssociation: { projectId: "p.1" } });
    expect(result[1]).toMatchObject({ id: "10", name: "new-api (2)", path: "/repo/other", cloudCliAssociation: { projectId: "p2" } });
    expect(planStartupAssociations(result, expanded, [], new Set(), new Set(), { importMissing: true })).toBe(result);
    const routine = planStartupAssociations([project], expanded, [], new Set());
    expect(routine).toHaveLength(1);
  });
  it("does not append duplicates, ambiguous paths, or blocked local records", () => {
    const expanded = { ...snapshot, projects: [...snapshot.projects,
      { projectId: "dup", fullPath: "/repo/new-api" }, { projectId: "other", fullPath: "/repo/new-api" }],
      canonicalProjectPaths: { "1": "/repo/new-api" },
      discoveredPaths: { "p.1": "/repo/new-api", dup: "/repo/new-api", other: "/repo/new-api" } };
    const input = [project];
    expect(planStartupAssociations(input, expanded, [], new Set(), new Set(), { importMissing: true })).toBe(input);
    const blocked = { ...snapshot, canonicalProjectPaths: { "1": "/repo/new-api" }, discoveredPaths: { "p.1": "/repo/new-api" } };
    expect(planStartupAssociations(input, blocked, [], new Set(), new Set(["1"]), { importMissing: true })).toBe(input);
  });
  it("keeps completion markers isolated by actual data directory and account", () => {
    const context = { dataDir: "/Users/a/.lingmiao", loginHome: "/Users/a", nativeHome: true,
      credentialsSaved: true, baseUrl: snapshot.baseUrl, accountUsername: "local" };
    expect(startupScope(context)).not.toBe(startupScope({ ...context, dataDir: "/tmp/preview/.lingmiao" }));
    expect(startupScope(context)).not.toBe(startupScope({ ...context, accountUsername: "other" }));
  });
});
