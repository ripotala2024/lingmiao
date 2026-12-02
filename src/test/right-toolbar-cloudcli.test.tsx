import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RightToolbar } from "../components/RightToolbar";
import type { RightPanel } from "../hooks/useProjectPanels";

const invokeMock = vi.fn();
let cloudcliEnabled = true;

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});
vi.mock("../components/Toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../featureFlags", async () => {
  const actual = await vi.importActual<typeof import("../featureFlags")>("../featureFlags");
  return {
    ...actual,
    get CLOUDCLI_ENABLED() {
      return cloudcliEnabled;
    },
  };
});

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

const AUTH_UNREACHABLE = {
  reachable: false,
  needsSetup: null,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "",
};

function renderToolbar({
  activePanel = null as RightPanel,
  onToggle = vi.fn(),
  enabled = true,
}: {
  activePanel?: RightPanel;
  onToggle?: (p: Exclude<RightPanel, null>) => void;
  enabled?: boolean;
} = {}) {
  cloudcliEnabled = enabled;
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === "cloudcli_service_status") return Promise.resolve(SERVICE_STOPPED);
    if (cmd === "cloudcli_auth_status") return Promise.resolve(AUTH_UNREACHABLE);
    return Promise.resolve({ cloudcli_open_in_webview: true });
  });
  const result = render(
    <RightToolbar
      activePanel={activePanel}
      onToggle={onToggle}
      terminalActive={false}
      onToggleTerminal={vi.fn()}
      onOpenSearch={vi.fn()}
      onOpenSettings={vi.fn()}
      visible
    />,
  );
  return { ...result, onToggle };
}

beforeEach(() => {
  invokeMock.mockReset();
  cloudcliEnabled = true;
});

describe("右栏工具条上的 CloudCLI 入口", () => {
  it("不再渲染旧记忆管理入口", () => {
    renderToolbar();
    expect(screen.queryByTitle("toolbar.memory")).toBeNull();
  });

  it("与面板开关组之间有分隔，不混在一起", () => {
    // Spec A §5.2：点击是开独立窗口、不切换右栏内容。混进开关组会让用户
    // 预期点了会换右栏，而实际上弹出一个窗口。
    // 判据是 DOM 顺序上「面板按钮 → 分隔 → 入口」，分隔元素带 data-toolbar-divider
    // （现有那条也要补上这个属性，它本来没有任何可定位标识）。
    const { container } = renderToolbar();
    const seq = Array.from(container.querySelectorAll("button[title], [data-toolbar-divider]"));
    const idx = (el: Element) => seq.indexOf(el);
    const panel = idx(screen.getByTitle("toolbar.fileExplorer"));
    // title 现在是「机器名 — 原因」（平铺后一个按钮对应一台机器），所以按子串匹配。
    const entry = idx(screen.getByTitle(/cloudcli.launch.serviceDown/));
    const divider = seq.findIndex(
      (el, i) => i > panel && i < entry && el.hasAttribute("data-toolbar-divider"),
    );
    expect(divider).toBeGreaterThan(-1);
  });

  it("点入口不切换右栏面板", () => {
    // 它不是面板开关（Spec A §5.2）。判据是 onToggle 没被调用，而不是「没有高亮」——
    // `IconButton` 的 active 态走 inline style，没有可断言的属性（已知技术债，本批次
    // 复用它但不重写，见自审记录）。
    const { onToggle } = renderToolbar({ activePanel: "files" });
    fireEvent.click(screen.getByTitle(/cloudcli.launch.serviceDown/));
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("平铺的入口按钮排在分隔之间，不会挤掉下面的搜索与设置", () => {
    // **右栏是 `overflow: hidden` 的固定宽度条**：平铺的台数一多就会把它下面的
    // 搜索与设置按钮裁掉（不是挤一点），而设置正是删掉多余远程机的唯一入口。
    // 上限由 `MAX_INLINE_TARGETS` 兜（launchState.ts），这里钉住两个按钮都还在。
    renderToolbar();
    expect(screen.getByTitle("toolbar.search")).toBeTruthy();
    expect(screen.getByTitle("settings.title")).toBeTruthy();
  });

  it("主工作区不重复显示独立窗口入口，浏览器及独立窗口动作归会话顶部", () => {
    renderToolbar({ activePanel: "cloudcli" });
    expect(screen.queryByTitle(/cloudcli.launch.serviceDown/)).toBeNull();
    expect(screen.getByTitle("cloudcli.workspace.filesTool")).toBeTruthy();
    expect(screen.getByTitle("cloudcli.workspace.gitTool")).toBeTruthy();
    expect(screen.getByTitle("cloudcli.workspace.localTerminal")).toBeTruthy();
  });

  it("CLOUDCLI_ENABLED 为 false 时整个入口消失", () => {
    // 门控点此前只有 AppSettingsDialog::visibleNavItems，本批次多一处。
    renderToolbar({ enabled: false });
    expect(screen.queryByTitle(/toolbar.cloudcli/)).toBeNull();
    expect(screen.queryByTitle(/cloudcli.launch.serviceDown/)).toBeNull();
  });
});
