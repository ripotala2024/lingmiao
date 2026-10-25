import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { InstallCard } from "../components/app-settings/cloudcli/InstallCard";
import {
  cloudcliUpdateAvailable,
  installCardState,
  type CloudCliEnvStatus,
  type CloudCliInstallPlan,
  type ToolProbe,
} from "../components/app-settings/cloudcli/types";
import { translations } from "../i18n";

vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return {
    ...actual,
    useI18n: () => ({
      t: (k: string, p?: Record<string, string | number>) =>
        p ? `${k} ${Object.values(p).join(" ")}` : k,
    }),
  };
});

const MISSING: ToolProbe = { path: null, version: null, probeFailed: false };
const probe = (path: string, version: string): ToolProbe => ({
  path,
  version,
  probeFailed: false,
});
const failedProbe = (path: string): ToolProbe => ({
  path,
  version: null,
  probeFailed: true,
});

function envWith(over: Partial<CloudCliEnvStatus>): CloudCliEnvStatus {
  return {
    node: probe("/n/v22/bin/node", "22.12.0"),
    cloudcli: probe("/n/v22/bin/cloudcli", "1.37.5.4"),
    nodeSatisfied: true,
    minNodeMajor: 22,
    packageManagers: ["nvm", "brew"],
    ...over,
  };
}

const PLAN: CloudCliInstallPlan = {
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
  diagnosticPrompt: "请帮我装好 CloudCLI",
  docsUrl: "https://www.npmjs.com/package/@cloudcli-ai/cloudcli",
};

function renderInstallCard(over: {
  env: CloudCliEnvStatus;
  latest?: string | null;
  checkingLatest?: boolean;
  busy?: boolean;
  nodeReady?: boolean;
}) {
  const { env, latest = null, checkingLatest = false, busy = false, nodeReady = true } = over;
  return render(
    <InstallCard
      env={env}
      plan={PLAN}
      latest={latest}
      checkingLatest={checkingLatest}
      busy={busy}
      nodeReady={nodeReady}
      onRunCommand={vi.fn()}
      onAskClaude={vi.fn()}
      onRefresh={vi.fn()}
    />,
  );
}

describe("CloudCLI 更新判定（必须与 Rust needs_update 同语义）", () => {
  it("四段本机版本 vs 三段 npm latest → 不需要更新", () => {
    // 本机真实状态：1.37.5.4 vs npm 的 1.37.5。
    // 朴素字符串比较会判成「本机更新」，parseFloat 会得到 1.37。
    // 上游 isNewerVersion 只比前三段，这是正确行为而不是 bug。
    expect(cloudcliUpdateAvailable("1.37.5.4", "1.37.5")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5", "1.37.5")).toBe(false);
  });

  it("前三段真的落后才算需要更新", () => {
    expect(cloudcliUpdateAvailable("1.37.5.4", "1.37.6")).toBe(true);
    expect(cloudcliUpdateAvailable("1.37.5", "1.38.0")).toBe(true);
    expect(cloudcliUpdateAvailable("1.37.5", "2.0.0")).toBe(true);
    expect(cloudcliUpdateAvailable("1.38.0", "1.37.9")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5.1", "1.37.5.9")).toBe(false);
  });

  it("版本缺失或非法时不谎称有更新", () => {
    // 谎称有更新 = 让用户跑一次 10 分钟的安装换来什么都没变
    expect(cloudcliUpdateAvailable("", "1.37.5")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5", "")).toBe(false);
    expect(cloudcliUpdateAvailable("1.37.5", null)).toBe(false);
    expect(cloudcliUpdateAvailable(null, "1.37.5")).toBe(false);
    expect(cloudcliUpdateAvailable("unknown", "1.37.5")).toBe(false);
  });
});

describe("安装卡片的状态判定", () => {
  it("三态：没装 / 已装 / 探测失败", () => {
    expect(installCardState(envWith({ cloudcli: MISSING }))).toBe("missing");
    expect(installCardState(envWith({ cloudcli: probe("/n", "1.37.5.4") }))).toBe("installed");
    expect(installCardState(envWith({ cloudcli: failedProbe("/n/cloudcli") }))).toBe(
      "probeFailed",
    );
  });
});

describe("安装卡片", () => {
  it("已装且最新 → 显示版本，不给更新按钮", () => {
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n", "1.37.5.4") }),
      latest: "1.37.5",
    });
    expect(screen.getByText(/1\.37\.5\.4/)).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
    expect(screen.getByText("cloudcli.install.upToDate")).toBeTruthy();
  });

  it("已装且落后 → 给更新按钮并显示 latest", () => {
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n", "1.37.5.4") }),
      latest: "1.38.0",
    });
    expect(screen.getByText("cloudcli.install.update")).toBeTruthy();
    expect(screen.getByText(/1\.38\.0/)).toBeTruthy();
  });

  it("node 不达标时安装按钮禁用并说明原因", () => {
    // 装不上：better-sqlite3 要本地编译，node 不对会在半路失败。
    // 禁用加原因而非隐藏——隐藏会让用户以为功能缺失（沿用批次 1 的做法）。
    renderInstallCard({
      env: envWith({ cloudcli: MISSING, nodeSatisfied: false }),
      nodeReady: false,
    });
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("cloudcli.install.needsNode");
  });

  it("安装中按钮禁用，并提示去内嵌终端看进度", () => {
    // Review Focus 7：耗时 >10 分钟且灵妙拿不到完成信号。
    // 不置 busy 会被连点出好几个并发 npm install 抢同一个全局目录。
    renderInstallCard({
      env: envWith({ cloudcli: MISSING }),
      nodeReady: true,
      busy: true,
    });
    expect(screen.getByText("cloudcli.install.install").closest("button")!.disabled).toBe(true);
    expect(screen.getByText("cloudcli.install.inShellHint")).toBeTruthy();
  });

  it("查 latest 期间不显示「已是最新」，避免闪一下假结论", () => {
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n", "1.37.5.4") }),
      latest: null,
      checkingLatest: true,
    });
    expect(screen.queryByText("cloudcli.install.upToDate")).toBeNull();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
  });

  it("查 latest 失败（离线）→ 静默，只显示本机版本", () => {
    // 离线是常态，不该在卡片上报错
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n", "1.37.5.4") }),
      latest: null,
    });
    expect(screen.getByText(/1\.37\.5\.4/)).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.update")).toBeNull();
    expect(screen.queryByText("cloudcli.install.upToDate")).toBeNull();
  });

  it("探测失败时给刷新按钮，不给安装按钮", () => {
    // 已经有一个 cloudcli 在那里，装一遍不会让版本读得出来
    renderInstallCard({ env: envWith({ cloudcli: failedProbe("/n/cloudcli") }) });
    expect(screen.getByText("cloudcli.install.refresh")).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.install")).toBeNull();
  });
});

describe("安装耗时的预期管理", () => {
  it("文案写明耗时量级与原因", () => {
    // 不写用户会在第 3 分钟以为卡死了
    expect(translations.zh["cloudcli.install.slowHint"]).toMatch(/分钟/);
    expect(translations.zh["cloudcli.install.slowHint"]).toMatch(/编译|better-sqlite3/);
    expect(translations.en["cloudcli.install.slowHint"]).toMatch(/minutes/i);
  });
});
