import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappySessionsPanel } from "../components/HappySessionsPanel";
import type { HappySession } from "../components/HappySessionRow";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

beforeEach(() => invokeMock.mockReset());

const PROJECT = "/Users/dev/lingmiao";

function makeSession(over: Partial<HappySession> = {}): HappySession {
  return {
    id: "cmq6abc123def",
    title: null,
    project_path: PROJECT,
    machine_id: "m1",
    host: "mac",
    active: false,
    flavor: "claude",
    lifecycle_state: "running",
    ...over,
  };
}

// 默认让 happy_list_local_sessions 返回给定列表，其余命令解析为空
function mockList(list: HappySession[]) {
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === "happy_list_local_sessions") return Promise.resolve(list);
    return Promise.resolve(null);
  });
}

describe("HappySessionsPanel", () => {
  it("渲染会话真标题", async () => {
    mockList([makeSession({ title: "修复登录 bug", active: true })]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("修复登录 bug")).toBeTruthy());
  });

  it("title 为 null 时回退「项目名 · 短id」", async () => {
    mockList([makeSession({ id: "cmq6abcdef", title: null })]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("lingmiao · cmq6ab")).toBeTruthy());
  });

  it("仅本项目过滤：隐藏其它项目会话，全部模式显示", async () => {
    mockList([
      makeSession({ id: "aaa111", title: "本项目", project_path: PROJECT }),
      makeSession({ id: "bbb222", title: "别的项目", project_path: "/Users/dev/other" }),
    ]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("本项目")).toBeTruthy());
    expect(screen.queryByText("别的项目")).toBeNull();

    fireEvent.click(screen.getByText("happySessions.scopeProject"));
    await waitFor(() => expect(screen.getByText("别的项目")).toBeTruthy());
    expect(screen.getByText("本项目")).toBeTruthy();
  });

  it("active 行有 stop，点击调用 happy_stop_session", async () => {
    mockList([makeSession({ id: "cmq6active", title: "活动会话", active: true })]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("活动会话")).toBeTruthy());
    fireEvent.click(screen.getByTitle("happySessions.stop"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("happy_stop_session", { sessionId: "cmq6active" }),
    );
  });

  it("非 active 行无 stop 按钮", async () => {
    mockList([makeSession({ id: "idle1", title: "空闲会话", active: false })]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("空闲会话")).toBeTruthy());
    expect(screen.queryByTitle("happySessions.stop")).toBeNull();
  });

  it("状态由 active 派生，而非信 lifecycle_state", async () => {
    mockList([
      // 真活：active=true → 运行中
      makeSession({ id: "live1", title: "真活会话", active: true, lifecycle_state: "running" }),
      // 僵尸：lifecycle 卡在 running 但进程已死 → 已停止，绝不显示 running
      makeSession({ id: "zombie1", title: "僵尸会话", active: false, lifecycle_state: "running" }),
      // 归档：active=false 且 archived → 已归档
      makeSession({ id: "arch1", title: "归档会话", active: false, lifecycle_state: "archived" }),
    ]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("真活会话")).toBeTruthy());
    // 三种派生状态各出现一次
    expect(screen.getByText(/happySessions\.statusRunning/)).toBeTruthy();
    expect(screen.getByText(/happySessions\.statusStopped/)).toBeTruthy();
    expect(screen.getByText(/happySessions\.statusArchived/)).toBeTruthy();
    // 僵尸会话不得出现原始 "running" 文本
    expect(screen.queryByText(/· running$/)).toBeNull();
  });

  it("HAPPY_NOT_LOGGED_IN → 登录提示", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "happy_list_local_sessions") return Promise.reject("HAPPY_NOT_LOGGED_IN");
      return Promise.resolve(null);
    });
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("happySessions.notLoggedIn")).toBeTruthy());
  });

  it("空态显示当前项目空提示", async () => {
    mockList([]);
    render(<HappySessionsPanel projectPath={PROJECT} />);
    await waitFor(() => expect(screen.getByText("happySessions.empty")).toBeTruthy());
  });
});
