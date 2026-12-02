import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CloudCliWorkspacePanel } from "../components/CloudCliWorkspacePanel";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";
import type { CloudCliProjectAssociation, CloudCliToolHandler } from "../types";

const invokeMock = vi.fn();
const openUrlMock = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...args: unknown[]) => openUrlMock(...args),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

const association: CloudCliProjectAssociation = {
  target: "local",
  baseUrl: "http://127.0.0.1:3001",
  accountUsername: "alice",
  projectId: "p1",
};
function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    baseUrl: association.baseUrl,
    accountUsername: association.accountUsername,
    matchedProjectId: "p1",
    fetchedAt: "2026-11-29T00:00:00Z",
    projects: [{
      projectId: "p1",
      displayName: "Agent OS",
      fullPath: "/workspace/agent-os",
      sessions: [{ id: "s1", summary: "Connect the desktop workspace" }],
    }],
    ...overrides,
  };
}

describe("CloudCliWorkspacePanel", () => {
  beforeEach(() => { invokeMock.mockReset(); openUrlMock.mockReset(); });

  it("reads the path-matched project and persists an explicit scoped association", async () => {
    invokeMock.mockResolvedValue(snapshot());
    const onAssociate = vi.fn();
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" onAssociate={onAssociate} />);
    await screen.findByText("Connect the desktop workspace");
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_snapshot", {
      projectPath: "/workspace/agent-os",
    });
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.associate" }));
    expect(onAssociate).toHaveBeenCalledWith(association);
  });

  it("allows selecting a different project when a scoped association is valid", async () => {
    invokeMock.mockResolvedValue(snapshot());
    const onAssociate = vi.fn();
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={onAssociate} />);
    await screen.findByText("Connect the desktop workspace");
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.chooseAnother" }));
    expect(screen.getByText("cloudcli.workspace.availableProjects")).toBeTruthy();
  });

  it.each<[string, CloudCliProjectAssociation]>([
    ["deleted project", { ...association, projectId: "deleted" }],
    ["different account", { ...association, accountUsername: "bob" }],
    ["different instance", { ...association, baseUrl: "http://127.0.0.1:3002" }],
  ])("requires explicit reassociation for %s even with a path match", async (_label, saved) => {
    invokeMock.mockResolvedValue(snapshot());
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={saved} onAssociate={vi.fn()} />);
    await screen.findByText("cloudcli.workspace.reassociationRequired");
    expect(screen.queryByText("Connect the desktop workspace")).toBeNull();
    expect(screen.getByText("cloudcli.workspace.availableProjects")).toBeTruthy();
  });

  it("requires confirmation of a legacy unscoped ID", async () => {
    invokeMock.mockResolvedValue(snapshot());
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" legacyProjectId="p1" onAssociate={vi.fn()} />);
    await screen.findByText("cloudcli.workspace.reassociationRequired");
    expect(screen.queryByText("Connect the desktop workspace")).toBeNull();
  });

  it("does not show a previous account's late snapshot after settings change", async () => {
    let resolveOld!: (value: ReturnType<typeof snapshot>) => void;
    invokeMock.mockImplementationOnce(() => new Promise<ReturnType<typeof snapshot>>((resolve) => { resolveOld = resolve; }));
    invokeMock.mockResolvedValueOnce(snapshot({ accountUsername: "bob" }));
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT)); });
    await screen.findByText("cloudcli.workspace.reassociationRequired");
    await act(async () => { resolveOld(snapshot()); });
    expect(screen.queryByText("Connect the desktop workspace")).toBeNull();
    expect(screen.getByText("cloudcli.workspace.reassociationRequired")).toBeTruthy();
  });

  it("opens a selected session preview and its exact native browser route", async () => {
    invokeMock.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce({
      sessionId: "s1", rows: [{ id: "m1", role: "user", content: "Actual CloudCLI message", truncated: false }],
      total: 1, hasMore: false, omitted: 0, nativeUrl: "http://127.0.0.1:3001/session/s1",
    });
    openUrlMock.mockResolvedValue(undefined);
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" }));
    await screen.findByText("Actual CloudCLI message");
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_session_history", { association, sessionId: "s1" });
    const browserButton = screen.getByRole("button", { name: "cloudcli.workspace.openSessionBrowser" });
    expect(browserButton.closest("header")).not.toBeNull();
    expect(browserButton.compareDocumentPosition(screen.getByText("Actual CloudCLI message")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(browserButton);
    await waitFor(() => expect(openUrlMock).toHaveBeenCalledWith("http://127.0.0.1:3001/session/s1"));
  });

  it("opens the exact authenticated native session without sending a URL or token", async () => {
    invokeMock.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce({
      sessionId: "s1", rows: [], total: 0, hasMore: false, omitted: 0,
      nativeUrl: "http://127.0.0.1:3001/session/s1",
    }).mockResolvedValueOnce(undefined);
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" }));
    await screen.findByText("cloudcli.workspace.previewEmpty");
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.openSessionNative" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_workspace_session", { association, sessionId: "s1" }));
    expect(openUrlMock).not.toHaveBeenCalled();
  });

  it("shows a native launch failure without opening the browser automatically", async () => {
    invokeMock.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce({
      sessionId: "s1", rows: [], total: 0, hasMore: false, omitted: 0,
      nativeUrl: "http://127.0.0.1:3001/session/s1",
    }).mockRejectedValueOnce("cloudcli.workspace.sessionUnavailable");
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" }));
    await screen.findByText("cloudcli.workspace.previewEmpty");
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.openSessionNative" }));
    await screen.findByText("cloudcli.workspace.sessionUnavailable");
    expect(openUrlMock).not.toHaveBeenCalled();
  });

  it("discards a preview response when account settings change", async () => {
    let resolvePreview!: (value: unknown) => void;
    invokeMock.mockResolvedValueOnce(snapshot())
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve; }))
      .mockResolvedValueOnce(snapshot({ accountUsername: "bob" }));
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
    act(() => { window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT)); });
    await screen.findByText("cloudcli.workspace.reassociationRequired");
    await act(async () => { resolvePreview({
      sessionId: "s1", rows: [{ id: "m1", role: "user", content: "Old account message", truncated: false }],
      total: 1, hasMore: false, omitted: 0, nativeUrl: "http://127.0.0.1:3001/session/s1",
    }); });
    expect(screen.queryByText("Old account message")).toBeNull();
    expect(screen.queryByRole("button", { name: "cloudcli.workspace.openSessionBrowser" })).toBeNull();
  });

  it("does not offer embedding on an unsupported build", async () => {
    invokeMock.mockResolvedValueOnce(snapshot());
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" });
    expect(screen.queryByRole("button", { name: "cloudcli.workspace.embedSession" })).toBeNull();
  });

  it("opens and closes a supported embedded view from the real workspace entry", async () => {
    invokeMock.mockImplementation((command: string) => Promise.resolve(
      command === "cloudcli_workspace_snapshot" ? snapshot({ embeddedAvailable: true }) : undefined,
    ));
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.embedSession" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_open", {
      association, sessionId: "s1", owner: expect.any(String),
    }));
    const owner = invokeMock.mock.calls.find(([name]) => name === "cloudcli_embedded_open")?.[1]?.owner;
    expect(screen.queryByRole("button", { name: "cloudcli.workspace.embedBack" })).toBeNull();
    expect(screen.queryByText("cloudcli.workspace.embedTitle")).toBeNull();
    view.unmount();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_close", { owner }));
    expect(screen.queryByText("cloudcli.workspace.embedTitle")).toBeNull();
  });

  it("queues cleanup after an in-flight embedded login on workspace changes", async () => {
    let resolveOpen!: () => void;
    invokeMock.mockImplementation((command: string) => {
      if (command === "cloudcli_workspace_snapshot") return Promise.resolve(snapshot({ embeddedAvailable: true }));
      if (command === "cloudcli_embedded_open") return new Promise<void>((resolve) => { resolveOpen = resolve; });
      return Promise.resolve(undefined);
    });
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.embedSession" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_open", {
      association, sessionId: "s1", owner: expect.any(String),
    }));
    const owner = invokeMock.mock.calls.find(([name]) => name === "cloudcli_embedded_open")?.[1]?.owner;
    view.unmount();
    await act(async () => { resolveOpen(); });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_close", { owner }));
    expect(invokeMock.mock.calls.filter(([name]) => name === "cloudcli_embedded_layout")).toHaveLength(0);
  });

  it("opens browser and separate window only from the embedded top actions", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    invokeMock.mockImplementation((command: string) => Promise.resolve(
      command === "cloudcli_workspace_snapshot" ? snapshot({ embeddedAvailable: true, embeddedLayoutAvailable: true }) :
      command === "cloudcli_workspace_session_url" ? "http://127.0.0.1:3001/session/s1" : undefined,
    ));
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
      sidebarHost={host} onAssociate={vi.fn()} />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Connect the desktop workspace" }));
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_open", {
        association, sessionId: "s1", owner: expect.any(String),
      }));
      expect(invokeMock.mock.calls.some(([name]) => name === "cloudcli_open_workspace_session" || name === "cloudcli_workspace_session_history")).toBe(false);
      const browser = screen.getByRole("button", { name: "cloudcli.workspace.openSessionBrowser" });
      expect(browser.closest("header")).not.toBeNull();
      fireEvent.click(browser);
      await waitFor(() => expect(openUrlMock).toHaveBeenCalledWith("http://127.0.0.1:3001/session/s1"));
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_session_url", { association, sessionId: "s1" });
      await waitFor(() => expect((screen.getByRole("button", { name: "cloudcli.workspace.openSessionNative" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.openSessionNative" }));
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_workspace_session", { association, sessionId: "s1" }));
    } finally { view.unmount(); host.remove(); }
  });

  it("older servers stay embedded and use native tabs, never open a tool window", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const handler: { current: CloudCliToolHandler | null } = { current: null };
    invokeMock.mockImplementation((command: string) => Promise.resolve(
      command === "cloudcli_workspace_snapshot" ? snapshot({ embeddedAvailable: true }) : undefined,
    ));
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
      sidebarHost={host} toolHandlerRef={handler} onAssociate={vi.fn()} />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Connect the desktop workspace" }));
      await screen.findByText("cloudcli.workspace.embedCompatibility");
      await waitFor(() => expect(screen.queryByText("cloudcli.workspace.loading")).toBeNull());
      await expect(handler.current?.("git")).rejects.toThrow("cloudcli.workspace.embedToolsUnavailable");
      expect(invokeMock.mock.calls.some(([name]) => name === "cloudcli_open_workspace_tool" || name === "cloudcli_embedded_switch_tab")).toBe(false);
    } finally { view.unmount(); host.remove(); }
  });

  it("uses the real task sidebar to select a server session without creating a local task", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      invokeMock.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce({
        sessionId: "s1", rows: [], total: 0, hasMore: false, omitted: 0,
        nativeUrl: "http://127.0.0.1:3001/session/s1",
      });
      render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
        sidebarHost={host} onAssociate={vi.fn()} />);
      fireEvent.click(await screen.findByRole("button", { name: "Connect the desktop workspace" }));
      await screen.findByText("cloudcli.workspace.previewEmpty");
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_session_history", { association, sessionId: "s1" });
    } finally { host.remove(); }
  });

  it("creates a CloudCLI-owned Codex session once from the task sidebar", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      invokeMock.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce({ sessionId: "new-s1" })
        .mockResolvedValueOnce({ sessionId: "new-s1", rows: [], total: 0, hasMore: false,
          omitted: 0, nativeUrl: "http://127.0.0.1:3001/session/new-s1" });
      render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
        sidebarHost={host} onAssociate={vi.fn()} />);
      fireEvent.change(await screen.findByRole("combobox", { name: "cloudcli.workspace.newProvider" }), { target: { value: "codex" } });
      const button = screen.getByRole("button", { name: "cloudcli.workspace.newCloudSession" });
      fireEvent.click(button);
      fireEvent.click(button);
      await screen.findByText("cloudcli.workspace.previewEmpty");
      expect(invokeMock.mock.calls.filter(([command]) => command === "cloudcli_workspace_create_session")).toEqual([
        ["cloudcli_workspace_create_session", { association, provider: "codex" }],
      ]);
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_session_history", { association, sessionId: "new-s1" });
    } finally { host.remove(); }
  });

  it("does not silently open a tool window when embedding is unavailable", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const handler: { current: CloudCliToolHandler | null } = { current: null };
    try {
      invokeMock.mockImplementation((command: string) => Promise.resolve(
        command === "cloudcli_workspace_snapshot" ? snapshot() :
        command === "cloudcli_workspace_session_history" ? {
          sessionId: "s1", rows: [], total: 0, hasMore: false, omitted: 0,
          nativeUrl: "http://127.0.0.1:3001/session/s1",
        } : undefined,
      ));
      render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
        sidebarHost={host} toolHandlerRef={handler} onAssociate={vi.fn()} />);
      const row = await screen.findByRole("button", { name: "Connect the desktop workspace" });
      await expect(handler.current?.("files")).rejects.toThrow("cloudcli.workspace.selectSessionForTool");
      fireEvent.click(row);
      await screen.findByText("cloudcli.workspace.previewEmpty");
      for (const tool of ["files", "git", "shell"] as const) {
        await expect(handler.current?.(tool)).rejects.toThrow("cloudcli.workspace.embedUnavailable");
      }
      expect(invokeMock.mock.calls.map(([name]) => name).every((name) => [
        "cloudcli_workspace_snapshot", "cloudcli_workspace_session_history",
      ].includes(name))).toBe(true);
    } finally { host.remove(); }
  });

  it("switches native tools in the same embedded child without opening a separate window", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const handler: { current: CloudCliToolHandler | null } = { current: null };
    invokeMock.mockImplementation((command: string) => Promise.resolve(
      command === "cloudcli_workspace_snapshot" ? snapshot({ embeddedAvailable: true, embeddedLayoutAvailable: true }) : undefined,
    ));
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
      sidebarHost={host} toolHandlerRef={handler} onAssociate={vi.fn()} />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Connect the desktop workspace" }));
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_open", {
        association, sessionId: "s1", owner: expect.any(String),
      }));
      await waitFor(() => expect(screen.queryByText("cloudcli.workspace.loading")).toBeNull());
      const owner = invokeMock.mock.calls.find(([name]) => name === "cloudcli_embedded_open")?.[1]?.owner;
      await act(async () => { await handler.current?.("git"); });
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_embedded_switch_tab", { owner, tool: "git" });
      expect(invokeMock.mock.calls.some(([name]) => name === "cloudcli_open_workspace_tool" || name === "cloudcli_open_workspace_session")).toBe(false);
      expect(invokeMock.mock.calls.filter(([name]) => name === "cloudcli_embedded_open")).toHaveLength(1);
      expect(invokeMock.mock.calls.filter(([name]) => name === "cloudcli_embedded_close")).toHaveLength(0);
    } finally {
      view.unmount();
      host.remove();
    }
  });

  it("explicitly selects a saved remote and never auto-associates a local path", async () => {
    const remote = { ...association, target: "r1", baseUrl: "https://remote.example", accountUsername: "remote-user" };
    invokeMock.mockImplementation((command: string, args?: { target?: string }) => {
      if (command === "cloudcli_list_remotes") return Promise.resolve([{ id: "r1", name: "Remote server" }]);
      if (command === "cloudcli_workspace_snapshot" && args?.target === "r1") return Promise.resolve(snapshot({
        target: "r1", baseUrl: remote.baseUrl, accountUsername: remote.accountUsername, matchedProjectId: null,
      }));
      return Promise.reject("cloudcli.credentials.missing");
    });
    const onAssociate = vi.fn();
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" onAssociate={onAssociate} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.loadInstances" }));
    await screen.findByRole("option", { name: "Remote server" });
    fireEvent.change(screen.getByRole("combobox", { name: "cloudcli.workspace.instance" }), { target: { value: "r1" } });
    await screen.findByText("cloudcli.workspace.availableProjects");
    expect(onAssociate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.associate" }));
    expect(onAssociate).toHaveBeenCalledWith(remote);
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_snapshot", { projectPath: "/workspace/agent-os", target: "r1" });
  });

  it("uses the persisted remote target for preview and refuses mismatched account snapshots", async () => {
    const remote = { ...association, target: "r1", baseUrl: "https://remote.example", accountUsername: "remote-user" };
    const remoteSnapshot = snapshot({ target: "r1", baseUrl: remote.baseUrl,
      accountUsername: remote.accountUsername, matchedProjectId: null, embeddedAvailable: false });
    invokeMock.mockResolvedValueOnce(remoteSnapshot).mockResolvedValueOnce({
      sessionId: "s1", rows: [], total: 0, hasMore: false, omitted: 0,
      nativeUrl: "https://remote.example/session/s1",
    });
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={remote} onAssociate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.previewSession" }));
    await screen.findByText("cloudcli.workspace.previewEmpty");
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_session_history", { association: remote, sessionId: "s1" });
    invokeMock.mockResolvedValueOnce({ ...remoteSnapshot, accountUsername: "different-user" });
    act(() => { window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT)); });
    await screen.findByText("cloudcli.workspace.reassociationRequired");
    expect(screen.queryByRole("button", { name: "cloudcli.workspace.previewSession" })).toBeNull();
  });

  it("loads additional server pages and advances by raw rows even when IDs repeat", async () => {
    const first = snapshot();
    const project = { ...first.projects[0], sessionMeta: { total: 3, hasMore: true } };
    invokeMock.mockResolvedValueOnce({ ...first, projects: [project] })
      .mockResolvedValueOnce({ projectId: "p1", sessions: [
        { id: "s1", summary: "Connect the desktop workspace" }, { id: "s2", summary: "Older session" },
      ], sessionMeta: { total: 3, hasMore: true } })
      .mockResolvedValueOnce({ projectId: "p1", sessions: [{ id: "s3", summary: "Oldest session" }],
        sessionMeta: { total: 3, hasMore: false } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association}
      sidebarHost={host} onAssociate={vi.fn()} />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "cloudcli.workspace.loadMore" }));
      await screen.findByRole("button", { name: "Older session" });
      expect(screen.getAllByRole("button", { name: "Connect the desktop workspace" })).toHaveLength(1);
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_project_sessions", { association, offset: 1 });
      fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.loadMore" }));
      await screen.findByRole("button", { name: "Oldest session" });
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_workspace_project_sessions", { association, offset: 3 });
      expect(screen.queryByRole("button", { name: "cloudcli.workspace.loadMore" })).toBeNull();
    } finally { view.unmount(); host.remove(); }
  });

  it("opens the independent CloudCLI fallback from its visible button", async () => {
    invokeMock.mockResolvedValue(snapshot());
    render(<CloudCliWorkspacePanel projectPath="/workspace/agent-os" association={association} onAssociate={vi.fn()} />);
    await screen.findByText("Connect the desktop workspace");
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.workspace.open" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window", { target: "local" }));
  });
});
