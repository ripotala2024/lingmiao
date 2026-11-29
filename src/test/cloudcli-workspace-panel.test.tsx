import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CloudCliWorkspacePanel } from "../components/CloudCliWorkspacePanel";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

describe("CloudCliWorkspacePanel", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("reads and renders the project matched by the APP workspace path", async () => {
    invokeMock.mockResolvedValue({
      baseUrl: "http://127.0.0.1:3001",
      matchedProjectId: "p1",
      fetchedAt: "2026-11-29T00:00:00Z",
      projects: [
        {
          projectId: "p1",
          displayName: "Agent OS",
          fullPath: "/workspace/agent-os",
          sessions: [
            {
              id: "s1",
              summary: "Connect the desktop workspace",
              provider: "claude",
              lastActivity: "2026-11-29T00:00:00Z",
            },
          ],
        },
      ],
    });

    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" onAssociate={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("Agent OS")).toBeTruthy());
    expect(screen.getByText("Connect the desktop workspace")).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_snapshot", {
      projectPath: "/workspace/agent-os",
    });
  });

  it("shows the available project list when no association exists", async () => {
    invokeMock.mockResolvedValue({
      baseUrl: "http://127.0.0.1:3001",
      matchedProjectId: null,
      fetchedAt: "2026-11-29T00:00:00Z",
      projects: [
        {
          projectId: "p2",
          displayName: "CloudCLI project",
          fullPath: "/workspace/other",
          sessions: [],
        },
      ],
    });

    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" onAssociate={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("CloudCLI project")).toBeTruthy());
    expect(screen.getByText("cloudcli.workspace.unmatched")).toBeTruthy();
  });

  it("falls back to the path match when a saved CloudCLI id is stale", async () => {
    invokeMock.mockResolvedValue({
      baseUrl: "http://127.0.0.1:3001",
      matchedProjectId: "p1",
      fetchedAt: "2026-11-29T00:00:00Z",
      projects: [
        {
          projectId: "p1",
          displayName: "Recovered project",
          fullPath: "/workspace/agent-os",
          sessions: [],
        },
      ],
    });

    render(
      <CloudCliWorkspacePanel
        projectPath="/workspace/agent-os"
        associatedProjectId="deleted-project"
        onAssociate={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("Recovered project")).toBeTruthy());
  });
});
