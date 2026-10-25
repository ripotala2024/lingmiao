import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CloudCliLaunchButton } from "../components/cloudcli-entry/CloudCliLaunchButton";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

const invokeMock = vi.fn();
const toastMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});
vi.mock("../components/Toast", () => ({ useToast: () => ({ showToast: toastMock }) }));

const SERVICE_RUNNING = {
  running: true,
  pid: 61058,
  host: "0.0.0.0",
  port: 3001,
  url: "http://localhost:3001",
  lanUrls: ["http://192.168.5.21:3001"],
  ownedByUs: true,
  version: "1.37.5.4",
};

const SERVICE_STOPPED = {
  running: false,
  pid: null,
  host: null,
  port: null,
  url: null,
  lanUrls: [],
  ownedByUs: false,
  version: null,
};

const AUTH_CONNECTED = {
  reachable: true,
  needsSetup: false,
  credentialsSaved: true,
  loginOk: true,
  baseUrl: "http://localhost:3001",
};

function renderButton({
  visible = true,
  service = SERVICE_RUNNING,
  auth = AUTH_CONNECTED,
  settings = { cloudcli_open_in_webview: true },
}: {
  visible?: boolean;
  service?: typeof SERVICE_RUNNING | typeof SERVICE_STOPPED;
  auth?: typeof AUTH_CONNECTED;
  settings?: { cloudcli_open_in_webview: boolean };
} = {}) {
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === "cloudcli_service_status") return Promise.resolve(service);
    if (cmd === "cloudcli_auth_status") return Promise.resolve(auth);
    if (cmd === "load_app_settings") return Promise.resolve(settings);
    if (cmd === "cloudcli_open_window") return Promise.resolve();
    return Promise.reject(new Error(`unexpected ${cmd}`));
  });
  return render(<CloudCliLaunchButton visible={visible} />);
}

beforeEach(() => {
  invokeMock.mockReset();
  toastMock.mockReset();
  vi.mocked(openUrl).mockReset();
});

describe("入口按钮的呈现", () => {
  it("ready 时可点，点击走 webview 命令", async () => {
    renderButton({ visible: true, settings: { cloudcli_open_in_webview: true } });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window"));
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("开关为外部浏览器时走 openUrl，不建 webview 窗口", async () => {
    // Review Focus 6：§7.1 的退路价值全在这个开关真生效。
    renderButton({ visible: true, settings: { cloudcli_open_in_webview: false } });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("http://localhost:3001"));
    expect(invokeMock).not.toHaveBeenCalledWith("cloudcli_open_window");
  });

  it("两条打开路径必须解析到同一个地址", async () => {
    // 用户在凭据表单里填了地址（占位符明说「留空则跟随正在运行的服务」，所以
    // 非空是受支持的状态）。此时 resolve_base_url 优先用户配置，而 service.url
    // 来自服务 marker——两者不同。拿 service.url 去 openUrl，就是同一个按钮在
    // 开关两态下打开两台不同的服务器。
    //
    // auth.baseUrl 由 cloudcli_auth_status 经同一个 resolve_base_url 算出，
    // 所以它才是与 webview 路径一致的那个地址。
    renderButton({
      visible: true,
      settings: { cloudcli_open_in_webview: false },
      auth: { ...AUTH_CONNECTED, baseUrl: "http://192.168.5.21:3001" },
    });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("http://192.168.5.21:3001"));
  });

  it("服务没跑时禁用，并用 title 说明原因", async () => {
    renderButton({ visible: true, service: SERVICE_STOPPED });
    const btn = (await screen.findByTitle("cloudcli.launch.serviceDown")) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it("打开失败时提示，不静默", async () => {
    // cloudcli_open_window 会因服务在探测之后挂掉而 Err（状态不轮询，见组件注释）。
    renderButton({ visible: true });
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "cloudcli_open_window") return Promise.reject("cloudcli.launch.windowFailed");
      if (cmd === "cloudcli_service_status") return Promise.resolve(SERVICE_RUNNING);
      if (cmd === "cloudcli_auth_status") return Promise.resolve(AUTH_CONNECTED);
      return Promise.resolve({ cloudcli_open_in_webview: true });
    });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith("cloudcli.launch.windowFailed"));
  });

  it("点击期间按钮禁用，避免连点建出两次窗口", async () => {
    let resolveOpen: (() => void) | undefined;
    renderButton({ visible: true });
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "cloudcli_open_window")
        return new Promise<void>((res) => {
          resolveOpen = res;
        });
      if (cmd === "cloudcli_service_status") return Promise.resolve(SERVICE_RUNNING);
      if (cmd === "cloudcli_auth_status") return Promise.resolve(AUTH_CONNECTED);
      return Promise.resolve({ cloudcli_open_in_webview: true });
    });
    const btn = (await screen.findByTitle("toolbar.cloudcli")) as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(true));
    resolveOpen?.();
  });
});

describe("探测的可见性门控", () => {
  it("不可见时一次探测都不发", () => {
    // Review Focus 7：App.tsx 对 mountedProjects 逐个常驻挂载、用 visible 切 CSS 显隐，
    // ProjectPage 并不卸载。少这个守卫就是 N 份探测打同一个本机服务
    // （与 AGENTS.md 记的 OPEN_AGENT_UPGRADE_EVENT 缺陷②是同一类问题）。
    renderButton({ visible: false });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("从不可见变可见时探一次", async () => {
    const { rerender } = renderButton({ visible: false });
    rerender(<CloudCliLaunchButton visible />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_service_status"));
  });

  it("设置变更事件会重新探测，跟上打开方式开关", async () => {
    renderButton({ visible: true });
    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    invokeMock.mockClear();
    fireEvent(window, new Event(APP_SETTINGS_CHANGED_EVENT));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("load_app_settings"));
  });
});
