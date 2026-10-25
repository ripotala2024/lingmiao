import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HappyPanel } from "../components/app-settings/HappyPanel";
import { OPEN_HAPPY_LOGIN_EVENT } from "../components/app-settings/types";
import { ShellReceiverHarness } from "./shellReceiverHarness";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

function wireInvoke(opts: {
  available?: boolean;
  loggedIn?: boolean;
  port?: number | null;
  serverUrl?: string;
  webappUrl?: string;
  effectiveServer?: string;
  effectiveWebapp?: string;
}) {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "happy_available":
        return Promise.resolve(opts.available ?? true);
      case "happy_auth_status":
        return Promise.resolve({
          logged_in: opts.loggedIn ?? true,
          machine_id: opts.loggedIn === false ? null : "mid-1",
          host: opts.loggedIn === false ? null : "host-1",
        });
      case "happy_daemon_status":
        return Promise.resolve(opts.port ?? null);
      case "load_app_settings":
        return Promise.resolve({
          happy_server_url: opts.serverUrl ?? "",
          happy_webapp_url: opts.webappUrl ?? "",
        });
      case "save_app_settings":
        return Promise.resolve();
      case "happy_auth_logout":
        return Promise.resolve();
      case "happy_effective_urls":
        return Promise.resolve({
          server_url: opts.effectiveServer ?? "https://happy-api.nexus.lingmiaoai.com",
          webapp_url: opts.effectiveWebapp ?? "https://happy.nexus.lingmiaoai.com",
        });
      case "happy_daemon_stop":
        return Promise.resolve();
      case "happy_daemon_restart":
        return Promise.resolve((opts.port ?? 8765) + 1);
      default:
        return Promise.resolve();
    }
  });
}

describe("HappyPanel", () => {
  beforeEach(() => invokeMock.mockReset());

  it("已安装且已登录时展示登录信息", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.loggedIn/)).toBeTruthy());
    expect(screen.getByText(/appSettings\.happy\.daemonRunning/)).toBeTruthy();
  });

  it("未安装时禁用保存按钮", async () => {
    wireInvoke({ available: false });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.notInstalled/)).toBeTruthy());
    const save = screen.getByText(/appSettings\.happy\.save/).closest("button")!;
    expect(save.disabled).toBe(true);
  });

  it("登录按钮派发 OPEN_HAPPY_LOGIN_EVENT", async () => {
    wireInvoke({ available: true, loggedIn: false });
    const spy = vi.fn();
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, spy);
    render(
      <ShellReceiverHarness>
        <HappyPanel />
      </ShellReceiverHarness>,
    );
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.login/)).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.login/).closest("button")!);
    expect(spy).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, spy);
  });

  it("没有项目在前台时登录按钮禁用（登录要在内嵌终端里跑）", async () => {
    wireInvoke({ available: true, loggedIn: false });
    const spy = vi.fn();
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, spy);
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.login/)).toBeTruthy());
    const btn = screen.getByText(/appSettings\.happy\.login/).closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
    fireEvent.click(btn);
    expect(spy).not.toHaveBeenCalled();
    window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, spy);
  });

  it("保存写入两个 URL", async () => {
    wireInvoke({ available: true, loggedIn: true, serverUrl: "https://s" });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByDisplayValue("https://s")).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.save/).closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "save_app_settings",
        expect.objectContaining({
          settings: expect.objectContaining({ happy_server_url: "https://s" }),
        }),
      ),
    );
  });

  it("保存失败时展示错误信息", async () => {
    wireInvoke({ available: true, loggedIn: true, serverUrl: "https://s" });
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "save_app_settings" ? Promise.reject("boom") : base(cmd, ...rest),
    );
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByDisplayValue("https://s")).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.save/).closest("button")!);
    await waitFor(() => expect(screen.getByText(/boom/)).toBeTruthy());
  });

  it("daemon 运行中展示关闭与重启按钮", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.stopDaemon/)).toBeTruthy());
    expect(screen.getByText(/appSettings\.happy\.restartDaemon/)).toBeTruthy();
    expect(screen.queryByText(/appSettings\.happy\.startDaemon/)).toBeNull();
  });

  it("daemon 未运行只展示启动按钮", async () => {
    wireInvoke({ available: true, loggedIn: true, port: null });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.startDaemon/)).toBeTruthy());
    expect(screen.queryByText(/appSettings\.happy\.stopDaemon/)).toBeNull();
  });

  it("关闭按钮调用 happy_daemon_stop", async () => {
    wireInvoke({ available: true, loggedIn: true, port: 8765 });
    render(<HappyPanel />);
    await waitFor(() => expect(screen.getByText(/appSettings\.happy\.stopDaemon/)).toBeTruthy());
    fireEvent.click(screen.getByText(/appSettings\.happy\.stopDaemon/).closest("button")!);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("happy_daemon_stop"));
  });

  it("URL 输入框 placeholder 显示生效值", async () => {
    wireInvoke({
      available: true,
      loggedIn: true,
      effectiveServer: "https://happy-api.nexus.lingmiaoai.com",
    });
    render(<HappyPanel />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText("https://happy-api.nexus.lingmiaoai.com")).toBeTruthy(),
    );
  });
});
