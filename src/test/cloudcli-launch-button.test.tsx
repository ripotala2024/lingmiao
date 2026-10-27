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
    // target 显式传 "local"（批次 4）：后端的「不传就是本机」只为兼容批次 3 的
    // 既有调用，依赖它会让「漏传 target」变成一个静默打开本机的 bug。
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window", { target: "local" }),
    );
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

const REMOTE_R1 = {
  id: "r1",
  name: "box",
  baseUrl: "https://box.example.com",
  username: "me",
};

const HEALTH_ONLINE = { reachable: true, version: "1.37.5", installMode: "npm" };
const HEALTH_OFFLINE = { reachable: false, version: null, installMode: null };

function renderWithRemotes({
  remotes = [REMOTE_R1],
  health = HEALTH_ONLINE as unknown,
  settings = { cloudcli_open_in_webview: true },
  visible = true,
}: {
  remotes?: (typeof REMOTE_R1)[];
  health?: unknown;
  settings?: { cloudcli_open_in_webview: boolean };
  visible?: boolean;
} = {}) {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "cloudcli_service_status":
        return Promise.resolve(SERVICE_RUNNING);
      case "cloudcli_auth_status":
        return Promise.resolve(AUTH_CONNECTED);
      case "load_app_settings":
        return Promise.resolve(settings);
      case "cloudcli_list_remotes":
        return Promise.resolve(remotes);
      case "cloudcli_remote_health":
        return Promise.resolve(health);
      case "cloudcli_open_window":
        return Promise.resolve();
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
  return render(<CloudCliLaunchButton visible={visible} />);
}

describe("入口的多目标分流", () => {
  it("opens the local machine directly when it is the only target", async () => {
    // Spec A §5.2：只有一台时不弹下拉。target 显式传 "local"，不靠「不传就是本机」——
    // 后者在前端漏传时会静默打开本机，而那正是我们要能分辨的事。
    renderWithRemotes({ remotes: [] });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window", { target: "local" }),
    );
  });

  it("passes the picked target rather than defaulting to local", async () => {
    // target 是可选参数（Task 3），漏传会静默打开本机 —— 测试是唯一的防线。
    renderWithRemotes();
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /box/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window", { target: "r1" }),
    );
  });

  it("keeps an offline remote in the menu, disabled, with its reason", async () => {
    // 登记过的东西从菜单里消失会让用户以为配置丢了，而真相只是那台机器关着。
    renderWithRemotes({ health: HEALTH_OFFLINE });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    const item = await screen.findByRole("menuitem", { name: /box/ });
    expect(item).toBeDisabled();
    expect(await screen.findByText("cloudcli.remote.offline")).toBeTruthy();
  });

  it("opens the picked target's own address in the external browser mode", async () => {
    // 外部浏览器模式同样走这套菜单，所以每一项要带自己的地址——
    // 复用本机那个就是「菜单的两项打开同一台机器」。
    renderWithRemotes({ settings: { cloudcli_open_in_webview: false } });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /box/ }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("https://box.example.com"));
  });

  it("anchors the menu to the trigger instead of parking it off-screen", async () => {
    // **回归：加了远程机后点云朵「没反应」。**
    //
    // `Popover.Trigger asChild` 把 ref 交给子元素，`PopperAnchor` 用它当定位锚点。
    // `IconButton` 曾是不转发 ref 的普通函数组件 → `context.anchor` 恒 null →
    // floating-ui 拿不到 reference → `isPositioned` 永远 false → wrapper 的
    // transform 停在 `translate(0, -200%)`（Radix 的「离屏待测量」位置）。
    //
    // **为什么别的测试抓不到**：菜单渲染了、在 DOM 里、`getByRole("menuitem")` 找得到、
    // 点下去命令也发出去了——所有基于查询与点击的断言全部通过。坏的只有视觉位置。
    // 所以这里断言的是 transform 本身，不是元素存在性。
    //
    // 单目标路径（remotes 为空）完全不经过 Popover，这就是「不加远程机时正常」的原因。
    renderWithRemotes();
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await screen.findByRole("menuitem", { name: /box/ });
    const wrapper = document.querySelector(
      "[data-radix-popper-content-wrapper]",
    ) as HTMLElement | null;
    expect(wrapper).toBeTruthy();
    expect(wrapper!.style.transform).not.toContain("-200%");
  });

  it("forwards radix's state attributes onto the trigger", async () => {
    // 同一个根因的另一面：`IconButton` 不透传余下 props 时，Radix 注入的
    // `aria-haspopup` / `aria-expanded` / `aria-controls` / `data-state` 全被吞掉,
    // 屏幕阅读器读不出这是个可展开的菜单按钮。transform 那条断言覆盖不到这一侧。
    renderWithRemotes();
    const trigger = await screen.findByTitle("toolbar.cloudcli");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("toggles open and closed on repeated clicks", async () => {
    // 组件曾在 `IconButton` 上另挂一个 `onClick` toggle，而 `Popover.Trigger` 已经
    // 注入 `onOpenToggle`。两个 toggle 当时恰好不抵消，但那是次数的巧合——
    // 这条钉住「开→合→开」，哪天又有人补一个 handler 就会红。
    renderWithRemotes();
    const trigger = await screen.findByTitle("toolbar.cloudcli");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("data-state")).toBe("open"));
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("data-state")).toBe("closed"));
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("data-state")).toBe("open"));
  });

  it("still probes only while visible", async () => {
    // 多项目常驻挂载（App.tsx 用 visible 切 CSS 显隐，ProjectPage 不卸载）。
    // 本 task 把探测从 3 路加到 4+N 路，漏了这个守卫就是 N 个项目 × (4+N) 次请求。
    // 这是批次 3 已经立好的守卫，扩充探测时最容易顺手破掉。
    renderWithRemotes({ visible: false });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
