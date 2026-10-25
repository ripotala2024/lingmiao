import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CloudCliPanel } from "../components/app-settings/cloudcli/CloudCliPanel";
import { visibleNavItems } from "../components/AppSettingsDialog";
import { OPEN_AGENT_UPGRADE_EVENT } from "../components/app-settings/types";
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
  cloudcliCommand: {
    label: "cloudcli.install.install",
    command: "npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli",
  },
  updateCommand: {
    label: "cloudcli.install.update",
    command:
      "npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli@latest",
  },
  diagnosticPrompt: "请帮我在这台机器上把 CloudCLI 的运行环境装好。\n\n## 当前环境\n\n- node：已装 22.12.0",
  docsUrl: "https://www.npmjs.com/package/@cloudcli-ai/cloudcli",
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
      case "cloudcli_env_status":
        return opts.failEnv ? Promise.reject("env boom") : Promise.resolve(opts.env ?? ENV_OK);
      case "cloudcli_install_plan":
        return opts.failPlan ? Promise.reject("plan boom") : Promise.resolve(opts.plan ?? PLAN);
      case "fetch_latest_agent_version":
        return opts.failLatest
          ? Promise.reject("offline")
          : Promise.resolve(opts.latest ?? "1.37.5");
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

  it("四路探测并行，单路失败不影响其他卡片", async () => {
    // 沿用批次 1 的 Promise.allSettled 约束，只是从两路扩到四路
    wire({ failEnv: true });
    render(<CloudCliPanel />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_env_status"));
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_install_plan");
    // env 探测失败 → node 卡片降级为「没装」，但服务与账号卡片照常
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
    render(<CloudCliPanel />);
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

  it("有安装动作时说明命令会送到哪里", async () => {
    // OPEN_AGENT_UPGRADE_EVENT 的唯一监听方在 ProjectPage，与 WelcomePage 互斥渲染。
    // 从项目选择页点安装会静默无反应——既有缺陷，本批次只在文案上说清。
    wire({ env: { ...ENV_OK, cloudcli: MISSING_PROBE } });
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.needsProjectHint")).toBeTruthy());
  });

  it("环境齐备时不显示那条提示（没有按钮会派发命令）", async () => {
    wire();
    render(<CloudCliPanel />);
    await waitFor(() => expect(screen.getByText("cloudcli.install.state.installed")).toBeTruthy());
    expect(screen.queryByText("cloudcli.install.needsProjectHint")).toBeNull();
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
