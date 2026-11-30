import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CloudCliOverview, groupLinkedProjects } from "../components/welcome/CloudCliOverview";
import type { Project, CloudCliProjectAssociation } from "../types";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const scope: CloudCliProjectAssociation = {
  target: "local", baseUrl: "http://localhost:3001", accountUsername: "alice", projectId: "p1",
};
const remote = { ...scope, target: "r1", baseUrl: "https://box.example" };
const project = (id: string, association?: CloudCliProjectAssociation): Project => ({
  id, name: id, path: "/test/" + id, lastOpenedAt: 0, cloudCliAssociation: association,
});
const projects = [project("first", scope), project("alias", scope), project("remote", remote), project("unlinked")];

describe("CloudCLI overview", () => {
  it("deduplicates linked project identities within an instance but not across targets", () => {
    const groups = groupLinkedProjects(projects);
    expect(groups).toHaveLength(2);
    expect(groups[0].associations).toEqual([scope]);
    expect(groups[0].projects).toHaveLength(2);
    expect(groups[1].associations).toEqual([remote]);
  });

  it("does not report no activity when owner resolution is incomplete", async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({
      target: "local", observedAt: new Date().toISOString(), unresolved: 2,
      projects: [{ projectId: "p1", available: true, running: [] }],
    });
    render(<CloudCliOverview projects={[projects[0]]} onProjectClick={vi.fn()} />);
    await screen.findByText("cloudcli.overview.partial");
    expect(screen.getByText("cloudcli.overview.unknown")).toBeTruthy();
    expect(screen.queryByText("cloudcli.overview.noActivity")).toBeNull();
  });

  it("discards a stale response after account settings change", async () => {
    invokeMock.mockReset();
    let resolveOld!: (value: unknown) => void;
    invokeMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockRejectedValueOnce("new account unavailable");
    render(<CloudCliOverview projects={[projects[0]]} onProjectClick={vi.fn()} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT)); });
    await screen.findByText("new account unavailable");
    await act(async () => { resolveOld({
      target: "local", observedAt: new Date().toISOString(), unresolved: 0,
      projects: [{ projectId: "p1", available: true, running: [] }],
    }); });
    expect(screen.queryByText("cloudcli.overview.noActivity")).toBeNull();
  });

  it("isolates a failed instance and opens the exact observed session", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string, args: { associations?: CloudCliProjectAssociation[] }) => {
      if (command === "cloudcli_open_workspace_session") return Promise.resolve();
      if (args.associations?.[0]?.target === "r1") return Promise.reject("offline");
      return Promise.resolve({ target: "local", observedAt: new Date().toISOString(), unresolved: 0,
        projects: [{ projectId: "p1", available: true, running: [
          { sessionId: "s1", provider: "codex", background: true, startedAt: 1, summary: "Active run" },
        ] }] });
    });
    render(<CloudCliOverview projects={projects} onProjectClick={vi.fn()} />);
    await screen.findByText("Active run · codex");
    await screen.findByText("offline");
    expect(screen.getByText("cloudcli.overview.background")).toBeTruthy();
    expect(screen.getByText("cloudcli.overview.unknown")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.overview.openSession" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_workspace_session", { association: scope, sessionId: "s1" }));
  });
});
