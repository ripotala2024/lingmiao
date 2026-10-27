import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCloudCliDiscovery, type DiscoverReport } from "../hooks/useCloudCliDiscovery";
import type { Task } from "../types";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "p1",
    prompt: "改一下按钮颜色",
    agent: "claude",
    permissionMode: "ask",
    status: "handed_off",
    createdAt: 1,
    ...over,
  };
}

function report(over: Partial<DiscoverReport> = {}): DiscoverReport {
  return { imported: [], scanned: 0, unavailable: false, ...over };
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("CloudCLI 会话发现", () => {
  it("启动后扫一次，把导入的任务交给调用方", async () => {
    invokeMock.mockResolvedValue(report({ imported: [task("t1")], scanned: 3 }));
    const onImported = vi.fn();
    renderHook(() =>
      useCloudCliDiscovery({ enabled: true, projectId: "p1", onImported }),
    );
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_discover_sessions");
    expect(onImported.mock.calls[0][0]).toHaveLength(1);
  });

  // 开关关掉时一次 sqlite 读取都不该发生。
  it("enabled 为 false 时根本不调命令", () => {
    renderHook(() =>
      useCloudCliDiscovery({ enabled: false, projectId: "p1", onImported: vi.fn() }),
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  // 没有新会话时不该回调——调用方会据此 setState，空数组会白触发一次重渲染。
  it("没有新会话时不回调", async () => {
    invokeMock.mockResolvedValue(report({ scanned: 9 }));
    const onImported = vi.fn();
    renderHook(() =>
      useCloudCliDiscovery({ enabled: true, projectId: "p1", onImported }),
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    expect(onImported).not.toHaveBeenCalled();
  });

  // 切项目是触发点：用户想看到新会话时，动作恰好就是切到那个项目。
  it("切项目时再扫一轮", async () => {
    invokeMock.mockResolvedValue(report());
    const { rerender } = renderHook(
      ({ pid }: { pid: string }) =>
        useCloudCliDiscovery({ enabled: true, projectId: pid, onImported: vi.fn() }),
      { initialProps: { pid: "p1" } },
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    rerender({ pid: "p2" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
  });

  // 命令抛错必须吞掉：没装 CloudCLI 是常态，这是后台的附带动作。
  it("命令失败时静默，不抛给 React", async () => {
    invokeMock.mockRejectedValue(new Error("command not found"));
    const onImported = vi.fn();
    renderHook(() =>
      useCloudCliDiscovery({ enabled: true, projectId: "p1", onImported }),
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    expect(onImported).not.toHaveBeenCalled();
  });
});
