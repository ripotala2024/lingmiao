import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CloudCliPanel } from "../components/app-settings/cloudcli/CloudCliPanel";
import { visibleNavItems } from "../components/AppSettingsDialog";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";
import { CLOUDCLI_ENABLED } from "../featureFlags";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

const SERVICE_EXTERNAL = {
  running: true,
  pid: 61058,
  host: "0.0.0.0",
  port: 3001,
  url: "http://localhost:3001",
  lanUrls: ["http://192.168.5.21:3001"],
  ownedByUs: false,
  version: "1.37.5.4",
};

const AUTH_CONNECTED = {
  reachable: true,
  needsSetup: false,
  credentialsSaved: true,
  loginOk: true,
  baseUrl: "http://localhost:3001",
};

function wire(
  opts: {
    service?: unknown;
    auth?: unknown;
    env?: unknown;
    plan?: unknown;
    latest?: string;
    failService?: boolean;
    failAuth?: boolean;
    failEnv?: boolean;
    failPlan?: boolean;
    failLatest?: boolean;
  } = {},
) {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "cloudcli_service_status":
        return opts.failService
          ? Promise.reject("service boom")
          : Promise.resolve(opts.service ?? SERVICE_EXTERNAL);
      case "cloudcli_auth_status":
        return opts.failAuth
          ? Promise.reject("auth boom")
          : Promise.resolve(opts.auth ?? AUTH_CONNECTED);
      // 环境与计划是同一个命令（一次刷新只探一遍环境）。`failEnv` 与 `failPlan`
      // 分开保留：前者模拟整路 IPC 失败，后者模拟「探到了环境但算不出命令」。
      case "cloudcli_env_and_plan":
        if (opts.failEnv) return Promise.reject("env boom");
        return Promise.resolve([
          opts.env ?? ENV_OK,
          opts.failPlan ? PLAN_EMPTY : (opts.plan ?? PLAN),
        ]);
      case "fetch_latest_agent_version":
        return opts.failLatest
          ? Promise.reject("offline")
          : Promise.resolve(opts.latest ?? "1.37.5"function wire(
  opts: {
    service?: unknown;
    auth?: unknown;
    failService?: boolean;
    failAuth?: boolean;
  } = {},
) {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "cloudcli_service_status":
        return opts.failService
          ? Promise.reject("service boom")
          : Promise.resolve(opts.service ?? SERVICE_EXTERNAL);
      case "cloudcli_auth_status":
        return opts.failAuth
          ? Promise.reject("auth boom")
          : Promise.resolve(opts.auth ?? AUTH_CONNECTED);
      case "load_app_settings":
        return Promise.resolve({ cloudcli_open_in_webview: true });
      default:
        return Promise.resolve();
    }
  });
}

describe("CloudCLI 面板", () => {
  beforeEach(() => invokeMock.mockReset());

  it("打开时并行探测两个状态", async () => {
    wire();
    render(<CloudCliPanel />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_service_status"));
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_auth_status");
  });

  it("单个探测失败不影响另一张卡片", async () => {
    // Review Focus 1：Promise.allSettled 不是 Promise.all
    wire({ failService: true });
    render(<CloudCliPanel />);
    // 服务探测失败，但账号卡片仍按 auth 结果渲染
    await waitFor(() => expect(screen.getByText("cloudcli.account.connected")).toBeTruthy());
    // 服务卡片降级为「未运行」，不是空白
    expect(screen.getByText("cloudcli.service.stopped")).toBeTruthy();
  });

  it("探测全失败时仍渲染两张卡片的降级态，不白屏", async () => {
    wire({ failService: true, failAuth: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.service.stopped")).toBeTruthy());
    expect(screen.getByText("cloudcli.account.serviceDown")).toBeTruthy();
  });

  it("服务没跑时两张卡片都显示可用的出路，而非错误", async () => {
    wire({
      service: { ...SERVICE_EXTERNAL, running: false, pid: null, lanUrls: [], version: null },
      auth: { reachable: false, needsSetup: null, credentialsSaved: false, loginOk: null, baseUrl: "x" },
    });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.service.start")).toBeTruthy());
    // 服务不可达也要能手填凭据（先配后起）
    expect(screen.getByText("cloudcli.account.handFill")).toBeTruthy();
  });

  it("启停完成后自动重新探测", async () => {
    wire({ service: { ...SERVICE_EXTERNAL, ownedByUs: true } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.service.stop")).toBeTruthy());
    const before = invokeMock.mock.calls.filter((c) => c[0] === "cloudcli_service_status").length;
    fireEvent.click(screen.getByText("cloudcli.service.stop").closest("button")!);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_stop_service"));
    await waitFor(() =>
      expect(
        invokeMock.mock.calls.filter((c) => c[0] === "cloudcli_service_status").length,
      ).toBeGreaterThan(before),
    );
  });

  it("启动服务失败时展示错误而非静默", async () => {
    wire({ service: { ...SERVICE_EXTERNAL, running: false, pid: null, lanUrls: [] } });
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "cloudcli_start_service"
        ? Promise.reject("cloudcli.service.externalRunning")
        : base(cmd, ...rest),
    );
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.service.start")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.service.start").closest("button")!);
    await waitFor(() => expect(screen.getByText(/externalRunning/)).toBeTruthy());
  });

  it("面板探测完要广播设置变更，否则右栏入口永远停在旧状态", async () => {
    // 右栏的 CloudCliLaunchButton 只在 visible 翻转或收到
    // APP_SETTINGS_CHANGED_EVENT 时重新探测，而设置对话框挂在同一个 ProjectPage
    // 里（TaskPanel → SidebarFooterActions），开关对话框时 visible 不变。
    //
    // 不广播的后果不是「状态过时」而已：入口的过时状态是 disabled，而 disabled 的
    // 按钮点不出 click、拿不到 toast。用户照着 tooltip 说的去启动服务、连好账号、
    // 关掉对话框，回来发现按钮还是灰的、tooltip 还是那句——唯一出路是切别的项目
    // 再切回来。tooltip 让用户做的那件事，恰好是不会刷新它的那件事。
    wire();
    const onChanged = vi.fn();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
    try {
      render(<CloudCliPanel />);
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
    } finally {
      window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
    }
  });

  it("手填成功后重新探测，让卡片反映新状态", async () => {
    wire({
      auth: {
        reachable: true,
        needsSetup: false,
        credentialsSaved: false,
        loginOk: null,
        baseUrl: "http://localhost:3001",
      },
    });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.account.handFill")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "u" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.password"), {
      target: { value: "p" },
    });
    const before = invokeMock.mock.calls.filter((c) => c[0] === "cloudcli_auth_status").length;
    fireEvent.click(screen.getByText("cloudcli.account.verifyAndSave").closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "cloudcli_verify_and_save_credentials",
        expect.objectContaining({ username: "u", password: "p" }),
      ),
    );
    await waitFor(() =>
      expect(
        invokeMock.mock.calls.filter((c) => c[0] === "cloudcli_auth_status").length,
      ).toBeGreaterThan(before),
    );
  });

  it("手填把 baseUrl 一起传给后端（校验与写盘必须同一地址）", async () => {
    wire({
      auth: {
        reachable: true,
        needsSetup: false,
        credentialsSaved: false,
        loginOk: null,
        baseUrl: "http://localhost:3001",
      },
    });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.account.handFill")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "u" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.password"), {
      target: { value: "p" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.baseUrl"), {
      target: { value: "http://10.0.0.5:9000" },
    });
    fireEvent.click(screen.getByText("cloudcli.account.verifyAndSave").closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "cloudcli_verify_and_save_credentials",
        expect.objectContaining({ baseUrl: "http://10.0.0.5:9000" }),
      ),
    );
  });

  it("注册把 baseUrl 一起传给后端，不静默丢弃", async () => {
    // 丢掉的后果是「账号建在 resolve 出来的地址，而界面显示用户填的那个」，
    // 并且后端会把已有 base_url 擦成空串——之后所有请求（含会话接管）打到别处。
    wire({
      auth: {
        reachable: true,
        needsSetup: true,
        credentialsSaved: false,
        loginOk: null,
        baseUrl: "http://localhost:3001",
      },
    });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.account.register")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.account.register").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "me@example.com" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.baseUrl"), {
      target: { value: "http://10.0.0.5:9000" },
    });
    fireEvent.click(screen.getByText("cloudcli.account.doRegister").closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "cloudcli_register",
        expect.objectContaining({ baseUrl: "http://10.0.0.5:9000" }),
      ),
    );
  });

  it("面板显示当前连的服务地址，便于用户自查", async () => {
    // 不显示的话，「账号建在 A 之后都打 B」这类问题用户无从发现
    wire({ auth: { ...AUTH_CONNECTED, baseUrl: "http://10.0.0.5:9000" } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("http://10.0.0.5:9000")).toBeTruthy());
  });

  it("重置在服务外部启动时给出明确拒绝而非静默失败", async () => {
    // Review Focus 4 的前置：我们停不了别人的服务
    wire();
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "cloudcli_reset"
        ? Promise.reject("cloudcli.reset.externalRunning")
        : base(cmd, ...rest),
    );
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.account.reset")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.account.reset").closest("button")!);
    fireEvent.click(screen.getByText("cloudcli.account.confirmReset").closest("button")!);
    await waitFor(() => expect(screen.getByText(/externalRunning/)).toBeTruthy());
  });

  it("签发 api key 带上 keyName", async () => {
    wire();
    const base = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "cloudcli_create_api_key" ? Promise.resolve("ck_live") : base(cmd, ...rest),
    );
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.account.createApiKey")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.account.createApiKey").closest("button")!);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "cloudcli_create_api_key",
        expect.objectContaining({ keyName: expect.any(String) }),
      ),
    );
    await waitFor(() => expect(screen.getByText("ck_live")).toBeTruthy());
  });
});

describe("批次 1 的卡片不受影响", () => {
  beforeEach(() => invokeMock.mockReset());

  it("服务与账号卡片的既有动作仍可用", async () => {
    // 回归：本批次只往上游插卡片
    wire({ service: { ...SERVICE_EXTERNAL, ownedByUs: true } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.service.stop")).toBeTruthy());
    expect(screen.getByText("cloudcli.account.createApiKey")).toBeTruthy();
    fireEvent.click(screen.getByText("cloudcli.service.stop").closest("button")!);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_stop_service"));
  });
});

describe("设置导航", () => {
  it("开关关闭时导航无 cloudcli 项", () => {
    expect(visibleNavItems(false).map((i) => i.key)).not.toContain("cloudcli");
  });

  it("开关开启时导航有 cloudcli 项", () => {
    expect(visibleNavItems(true).map((i) => i.key)).toContain("cloudcli");
  });

  // 断言与常量联动而非锁死当前值——沿用 happy-hidden.test.tsx 的做法，
  // 否则将来改开关的那个 PR 会在 CI 里红。
  it("默认跟随 CLOUDCLI_ENABLED", () => {
    expect(
      visibleNavItems()
        .map((i) => i.key)
        .includes("cloudcli"),
    ).toBe(CLOUDCLI_ENABLED);
  });

  it("开关只影响 CloudCLI 入口", () => {
    expect(visibleNavItems(false).map((i) => i.key)).not.toContain("cloudcli");
    expect(visibleNavItems(true).map((i) => i.key)).toContain("cloudcli");
  });

  it("cloudcli 落在 agents 分区", () => {
    const item = visibleNavItems(true).find((i) => i.key === "cloudcli")!;
    expect(item.section).toBe("agents");
  });
});
