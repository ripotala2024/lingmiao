import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CloudCliPanel } from "../components/app-settings/cloudcli/CloudCliPanel";
import { visibleNavItems } from "../components/AppSettingsDialog";
import {
  APP_SETTINGS_CHANGED_EVENT,
  OPEN_AGENT_UPGRADE_EVENT,
} from "../components/app-settings/types";
import { CLOUDCLI_ENABLED } from "../featureFlags";
import { ShellReceiverHarness } from "./shellReceiverHarness";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

// 安装与更新同一条命令：都从灵妙私有 OSS 拉 latest tgz。
const OSS_TGZ =
  "npm install -g https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/cloudcli-latest.tgz";
const OSS_VERSIONS_JSON = "https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/versions.json";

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

const MISSING_PROBE = { path: null, version: null, probeFailed: false };

/** 本机真实现状：node 22.12.0（nvm）+ cloudcli 1.37.5.4。 */
const ENV_OK = {
  node: { path: "/n/v22/bin/node", version: "22.12.0", probeFailed: false },
  cloudcli: { path: "/n/v22/bin/cloudcli", version: "1.37.5.4", probeFailed: false },
  nodeSatisfied: true,
  minNodeMajor: 22,
  packageManagers: ["nvm", "brew"],
};

const PLAN = {
  nodeCommands: [
    { label: "cloudcli.node.installViaNvm", command: "nvm install 22 && nvm use 22" },
  ],
  // 安装源是灵妙私有 OSS 的 tgz，不是 npm 包名（npm 上同名那个是上游官版）
  cloudcliCommand: { label: "cloudcli.install.install", command: OSS_TGZ },
  updateCommand: { label: "cloudcli.install.update", command: OSS_TGZ },
  diagnosticPrompt: "请帮我在这台机器上把 CloudCLI 的运行环境装好。\n\n## 当前环境\n\n- node：已装 22.12.0",
  docsUrl: OSS_VERSIONS_JSON,
};

/**
 * 算不出安装计划时的形状，与 `CloudCliPanel` 的 `PLAN_UNKNOWN` 一致：
 * 命令与提示词都是空串，只剩文档链接。用来验「空命令不渲染成可点按钮」。
 */
const PLAN_EMPTY = {
  nodeCommands: [],
  cloudcliCommand: { label: "cloudcli.install.install", command: "" },
  updateCommand: { label: "cloudcli.install.update", command: "" },
  diagnosticPrompt: "",
  docsUrl: OSS_VERSIONS_JSON,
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
          : Promise.resolve(opts.latest ?? "1.37.5");
      // 卡片五（OpenModeCard）自己读打开方式偏好。走 default 分支会 resolve undefined，
      // 让卡片落到「读不到设置」的兜底路径——那不是这组测试想观察的状态。
      case "load_app_settings":
        return Promise.resolve({ cloudcli_open_in_webview: true });
      default:
        return Promise.resolve();
    }
  });
}

/**
 * 面板连同一个「可见项目」一起渲染：会送命令进终端的按钮要求存在接收端才可点
 * （见 `shellCommandEvent.ts`）。裸 `render(<CloudCliPanel />)` 落在没有接收端那一侧，
 * 专门用来测禁用态。
 */
function renderPanel() {
  return render(
    <ShellReceiverHarness>
      <CloudCliPanel />
    </ShellReceiverHarness>,
  );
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

describe("CloudCLI 面板（四卡片）", () => {
  beforeEach(() => invokeMock.mockReset());

  it("三路探测并行，单路失败不影响其他卡片", async () => {
    // 沿用批次 1 的 Promise.allSettled 约束。环境与计划合成一路（一次只探一遍），
    // 所以是三路而不是四路，但四张卡片各自降级的要求不变。
    wire({ failEnv: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_env_and_plan"));
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_service_status");
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_auth_status");
    // env 探测失败 → 前两张卡片降级为「没装」，但服务与账号卡片照常
    expect(screen.getByText("cloudcli.node.state.missing")).toBeTruthy();
    expect(screen.getByText("cloudcli.account.connected")).toBeTruthy();
  });

  it("探测全失败时四张卡片都渲染降级态，不白屏", async () => {
    wire({ failEnv: true, failPlan: true, failService: true, failAuth: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.node.state.missing")).toBeTruthy());
    expect(screen.getByText("cloudcli.install.state.missing")).toBeTruthy();
    expect(screen.getByText("cloudcli.service.stopped")).toBeTruthy();
    expect(screen.getByText("cloudcli.account.serviceDown")).toBeTruthy();
  });

  it("plan 探测失败时不给安装按钮（没有命令可跑）", async () => {
    // Review Focus 5：点下去什么都不会发生的按钮比没有按钮更糟
    wire({ env: { ...ENV_OK, node: MISSING_PROBE, nodeSatisfied: false }, failPlan: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.node.state.missing")).toBeTruthy());
    expect(screen.queryByText("cloudcli.node.installViaNvm")).toBeNull();
  });

  it("plan 探测失败时 CloudCLI 卡片也不给死按钮", async () => {
    // Review Focus 5 的另一半：node 卡片靠 nodeCommands.length>0 挡住了，
    // 安装卡片此前只看 nodeReady。PLAN_UNKNOWN 的 cloudcliCommand.command 是空串，
    // 于是按钮可点、点了 runCommand 早退什么都不发生，还顺带把 busy 置 3 秒
    // 把旁边的刷新按钮一起变灰。
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE }, failPlan: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.state.missing")).toBeTruthy());
    expect(screen.queryByText("cloudcli.install.install")).toBeNull();
    // 探测拿不到计划这件事要说出来，而不是静静少几个按钮
    expect(screen.getByText("cloudcli.install.planFailed")).toBeTruthy();
  });

  it("提示词为空时不给「交给 Claude」与「复制提示词」", async () => {
    // 否则「复制提示词」会静默复制一个空串，用户粘进 Claude 里什么都没有
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    wire({ env: { ...ENV_OK, node: MISSING_PROBE, nodeSatisfied: false }, failPlan: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.node.state.missing")).toBeTruthy());
    expect(screen.queryByText("cloudcli.degrade.askClaude")).toBeNull();
    expect(screen.queryByText("cloudcli.degrade.copyPrompt")).toBeNull();
    // 文档链接是第三层的底，它不依赖探测，必须还在
    expect(screen.getByText("cloudcli.degrade.docs")).toBeTruthy();
  });

  it("卡片顺序是 node → 安装 → 服务 → 账号（即依赖顺序）", async () => {
    // 没 node 装不了 cloudcli，没 cloudcli 起不了服务，服务不跑配不了账号。
    // 顺序错了用户会从最下面开始试，一路撞禁用按钮。
    wire();
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.node.state.ok")).toBeTruthy());
    const order = ["cloudcli.node.state.ok", "cloudcli.install.state.installed", "cloudcli.service.runningExternal", "cloudcli.account.connected"].map(
      (k) => screen.getByText(k),
    );
    for (let i = 1; i < order.length; i += 1) {
      // compareDocumentPosition 的 FOLLOWING 位（4）为真 → 前者在后者之前
      expect(order[i - 1].compareDocumentPosition(order[i]) & 4).toBeTruthy();
    }
  });

  it("安装动作派发 OPEN_AGENT_UPGRADE_EVENT 带上命令", async () => {
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    renderPanel();
    await waitFor(() => expect(screen.getByText("cloudcli.install.install")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.install.install").closest("button")!);
    expect(spy).toHaveBeenCalled();
    const detail = (spy.mock.calls[0][0] as CustomEvent<{ command: string }>).detail;
    expect(detail.command).toBe(PLAN.cloudcliCommand.command);
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });

  it("「交给 Claude」复制提示词到剪贴板，不送进 shell", async () => {
    // ShellTerminalPanel 的 sendCommand 直接 invoke("send_input") 把字节写进 PTY，
    // 无转义。多行 markdown 提示词会被 shell 逐行当命令执行，其中的反引号
    // （`@cloudcli-ai/cloudcli`、`--registry=...`）还会触发命令替换。
    // 所以第二层改成复制到剪贴板 + 文案指引，不走事件派发。
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.degrade.askClaude")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.degrade.askClaude").closest("button")!);
    expect(writeText).toHaveBeenCalledWith(PLAN.diagnosticPrompt);
    expect(spy).not.toHaveBeenCalled();
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });

  it("一次刷新只探一遍环境", async () => {
    // 环境与安装计划分两个命令的话，每次刷新要跑两轮 which + --version。
    // 代价最大的恰是「工具没装」那条路：每次 miss 触发一次交互登录 shell。
    wire();
    render(<CloudCliPanel />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_env_and_plan"));
    expect(invokeMock.mock.calls.filter((c) => c[0] === "cloudcli_env_and_plan").length).toBe(1);
    // 旧的两个命令不该再存在
    expect(invokeMock.mock.calls.some((c) => c[0] === "cloudcli_env_status")).toBe(false);
    expect(invokeMock.mock.calls.some((c) => c[0] === "cloudcli_install_plan")).toBe(false);
  });

  it("刷新后清掉「提示词已复制」，不让它永久留在面板上", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.degrade.askClaude")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.degrade.askClaude").closest("button")!);
    await waitFor(() => expect(screen.getByText("cloudcli.degrade.promptCopied")).toBeTruthy());
    fireEvent.click(screen.getByText("cloudcli.install.refresh").closest("button")!);
    await waitFor(() =>
      expect(screen.queryByText("cloudcli.degrade.promptCopied")).toBeNull(),
    );
  });

  it("查 latest 走 fetch_latest_agent_version，agent 是 cloudcli", async () => {
    wire();
    render(<CloudCliPanel />);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("fetch_latest_agent_version", {
        agent: "cloudcli",
      }),
    );
  });

  it("探测完成后才判断是否需要更新（不在 latest 未知时显示结论）", async () => {
    // 查 latest 失败（离线）时既不说「已是最新」也不说「要更新」
    wire({ failLatest: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.state.installed")).toBeTruthy());
    expect(screen.queryByText("cloudcli.install.upToDate")).toBeNull();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
  });

  it("本机四段版本 vs npm 三段 latest → 不显示更新按钮", async () => {
    // 本批次的核心交付：本机 1.37.5.4 对 npm 1.37.5 是「已是最新」
    wire({ latest: "1.37.5" });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.upToDate")).toBeTruthy());
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
  });

  it("没有项目在前台时安装按钮禁用并说明原因", async () => {
    // 命令在「你正查看的那个项目」的内嵌终端里跑。冷启动后还没打开过项目时没有终端
    // 能跑它——那种状态下按钮禁用 + 可见原因，而不是点了什么都不发生（缺陷 A）。
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    render(<CloudCliPanel />);
    const btn = await waitFor(() =>
      screen.getByText("cloudcli.install.install").closest("button")!,
    );
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
    expect(screen.getAllByText("shellCommand.needsOpenProject").length).toBeGreaterThan(0);
  });

  it("有项目在前台时不出那条提示，按钮可点", async () => {
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    renderPanel();
    const btn = await waitFor(() =>
      screen.getByText("cloudcli.install.install").closest("button")!,
    );
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
  });

  it("环境齐备时不出那条提示（没有按钮会派发命令）", async () => {
    wire();
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.state.installed")).toBeTruthy());
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
  });

  it("node 不达标时 CloudCLI 安装按钮禁用", async () => {
    wire({
      env: {
        ...ENV_OK,
        node: { path: "/n/v20/bin/node", version: "20.19.0", probeFailed: false },
        nodeSatisfied: false,
        cloudcli: MISSING_PROBE,
      },
    });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.install")).toBeTruthy());
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(true);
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
    expect(visibleNavItems(false, false).map((i) => i.key)).not.toContain("cloudcli");
  });

  it("开关开启时导航有 cloudcli 项", () => {
    expect(visibleNavItems(false, true).map((i) => i.key)).toContain("cloudcli");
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

  it("两个开关互不影响", () => {
    // happy 的下线不该把 cloudcli 一起藏掉，反之亦然
    expect(visibleNavItems(true, false).map((i) => i.key)).toContain("happy");
    expect(visibleNavItems(true, false).map((i) => i.key)).not.toContain("cloudcli");
    expect(visibleNavItems(false, true).map((i) => i.key)).not.toContain("happy");
    expect(visibleNavItems(false, true).map((i) => i.key)).toContain("cloudcli");
  });

  it("cloudcli 落在 agents 分区", () => {
    const item = visibleNavItems(false, true).find((i) => i.key === "cloudcli")!;
    expect(item.section).toBe("agents");
  });
});
