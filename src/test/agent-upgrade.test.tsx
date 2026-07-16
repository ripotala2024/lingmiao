import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useAgentLatestVersion } from "../components/app-settings/useAgentLatestVersion";
import {
  OPEN_AGENT_UPGRADE_EVENT,
  DEFAULT_APP_SETTINGS,
  type AgentUpgradeDetail,
} from "../components/app-settings/types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

describe("useAgentLatestVersion", () => {
  beforeEach(() => invokeMock.mockReset());

  it("空本地版本不查询", async () => {
    const { result } = renderHook(() => useAgentLatestVersion("codex", ""));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current.hasUpdate).toBe(false);
  });

  it("本地低于最新 → hasUpdate", async () => {
    invokeMock.mockResolvedValueOnce("0.144.4");
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    expect(result.current.latest).toBe("0.144.4");
  });

  it("查询失败 → 静默无更新", async () => {
    invokeMock.mockRejectedValueOnce("offline");
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current.latest).toBeNull();
    expect(result.current.hasUpdate).toBe(false);
  });

  it("codex 升级 dispatch 固定 npm 命令", async () => {
    invokeMock.mockResolvedValueOnce("0.144.4");
    const { result } = renderHook(() => useAgentLatestVersion("codex", "0.140.0"));
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    act(() => result.current.triggerUpgrade());
    const ev = spy.mock.calls[0][0] as CustomEvent<AgentUpgradeDetail>;
    expect(ev.detail.command).toBe("npm install -g @openai/codex@latest");
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });

  it("claude native → claude install", async () => {
    invokeMock
      .mockResolvedValueOnce("2.1.100") // fetch_latest_agent_version
      .mockResolvedValueOnce("native"); // detect_claude_install_method
    const { result } = renderHook(() =>
      useAgentLatestVersion("claude", "2.1.0", { getSettings: () => DEFAULT_APP_SETTINGS }),
    );
    await waitFor(() => expect(result.current.hasUpdate).toBe(true));
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    await act(async () => {
      result.current.triggerUpgrade();
    });
    await waitFor(() => expect(spy).toHaveBeenCalled());
    const ev = spy.mock.calls[0][0] as CustomEvent<AgentUpgradeDetail>;
    expect(ev.detail.command).toBe("claude install");
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });
});
