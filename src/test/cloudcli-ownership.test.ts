import { describe, expect, it } from "vitest";
import { isCloudCliManagedProject } from "../cloudcliOwnership";
import { CLOUDCLI_ENABLED } from "../featureFlags";
import type { Project } from "../types";

const project: Project = { id: "p", name: "P", path: "/tmp/p", lastOpenedAt: 0 };
describe("CloudCLI project cutover", () => {
  it("uses explicit persisted scope rather than an unscoped legacy ID", () => {
    expect(isCloudCliManagedProject(undefined)).toBe(false);
    expect(isCloudCliManagedProject(project)).toBe(false);
    expect(isCloudCliManagedProject({ ...project, cloudCliProjectId: "legacy" })).toBe(false);
    expect(isCloudCliManagedProject({ ...project, cloudCliAssociation: {
      target: "remote-1", baseUrl: "https://remote.example", accountUsername: "user", projectId: "p1",
    }})).toBe(CLOUDCLI_ENABLED);
  });
});
