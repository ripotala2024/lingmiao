import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappyRemotePanel } from "../components/HappyRemotePanel";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

beforeEach(() => invokeMock.mockReset());

describe("HappyRemotePanel", () => {
  it("有数据时渲染会话项", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_daemon_ensure") return Promise.resolve(52167);
      if (cmd === "happy_list_remote_sessions")
        return Promise.resolve([{ startedBy: "daemon", happySessionId: "cmq6", pid: 99 }]);
      return Promise.resolve(null);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("cmq6")).toBeTruthy());
    expect(screen.getByText(/daemon · pid 99/)).toBeTruthy();
  });

  it("空列表显示空态", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_remote_sessions") return Promise.resolve([]);
      return Promise.resolve(52167);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("happyRemote.empty")).toBeTruthy());
  });

  it("stop 按钮调用 happy_stop_remote_session", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_remote_sessions")
        return Promise.resolve([{ startedBy: "daemon", happySessionId: "cmq6", pid: 99 }]);
      return Promise.resolve(true);
    });
    render(<HappyRemotePanel />);
    await waitFor(() => expect(screen.getByText("cmq6")).toBeTruthy());
    fireEvent.click(screen.getByTitle("happyRemote.stop"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("happy_stop_remote_session", { sessionId: "cmq6" }),
    );
  });
});
