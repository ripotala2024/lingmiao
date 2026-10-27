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
// 与 Rust 的 `cloudcli::env::needs_update` 共用的版本比较用例。
import versionCases from "../components/app-settings/cloudcli/version-cases.json";
import { ShellReceiverHarness } from "./shellReceiverHarness";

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

// 安装与更新是同一条命令：都从灵妙私有 OSS 拉 latest tgz。
// 不是 npm 包名——npm 上同名那个是上游官版，装上去不报错但接管功能是缺的。
const OSS_TGZ =
  "npm install -g https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/cloudcli-latest.tgz";

const PLAN: CloudCliInstallPlan = {
  nodeCommands: [
    { label: "cloudcli.node.installViaNvm", command: "nvm install 22 && nvm use 22" },
  ],
  cloudcliCommand: { label: "cloudcli.install.install", command: OSS_TGZ },
  updateCommand: { label: "cloudcli.install.update", command: OSS_TGZ },
  diagnosticPrompt: "请帮我装好 CloudCLI",
  docsUrl:
    "https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/versions.json",
};

/**
 * `hasReceiver` 默认 true：这些用例测的是卡片按 env / latest / nodeReady 给什么动作，
 * 而「有没有项目在前台」是另一个维度（见 `shellCommandEvent.ts`），单独在
 * §「没有项目在前台时」里测。
 */
function renderInstallCard(over: {
  env: CloudCliEnvStatus;
  plan?: CloudCliInstallPlan;
  latest?: string | null;
  checkingLatest?: boolean;
  busy?: boolean;
  nodeReady?: boolean;
  hasReceiver?: boolean;
}) {
  const {
    env,
    plan = PLAN,
    latest = null,
    checkingLatest = false,
    busy = false,
    nodeReady = true,
    hasReceiver = true,
  } = over;
  const card = (
    <InstallCard
      env={env}
      plan={plan}
      latest={latest}
      checkingLatest={checkingLatest}
      busy={busy}
      nodeReady={nodeReady}
      onRunCommand={vi.fn()}
      onAskClaude={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
  return render(hasReceiver ? <ShellReceiverHarness>{card}</ShellReceiverHarness> : card);
}

describe("CloudCLI 更新判定（必须与 Rust needs_update 同语义）", () => {
  // 用例来自与 Rust 共用的 fixture。**共用而不是各抄一份**是重点：抄一份的话
  // 改坏其中一侧，那侧的测试照样全绿，两份实现静默分叉。
  it.each(versionCases.cases)(
    "$local vs $latest → $expected（$why）",
    ({ local, latest, expected }) => {
      expect(cloudcliUpdateAvailable(local, latest)).toBe(expected);
    },
  );

  it("null 也不谎称有更新（TS 侧特有：Rust 用 &str 表达不了 null）", () => {
    expect(cloudcliUpdateAvailable("1.37.5", null)).toBe(false);
    expect(cloudcliUpdateAvailable(null, "1.37.5")).toBe(false);
    expect(cloudcliUpdateAvailable(null, null)).toBe(false);
  });

  it("fixture 本身要盖住本机那个状态，否则共用它没有意义", () => {
    const real = versionCases.cases.find(
      (c) => c.local === "1.37.5.4" && c.latest === "1.37.5",
    );
    expect(real, "fixture 必须含本机真实状态 1.37.5.4 vs 1.37.5").toBeTruthy();
    expect(real!.expected).toBe(false);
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

  it("算不出命令时仍给出官方文档链接（第三层的底）", () => {
    // 文案明说「一直失败就照下面的官方文档手动装」，所以链接必须在。
    // 之前为了挡住空命令的死按钮，把整个 DegradeActions 一起关掉了，
    // 于是界面承诺了一个不存在的东西——截图才看出来。
    renderInstallCard({
      env: envWith({ cloudcli: MISSING }),
      plan: {
        ...PLAN,
        nodeCommands: [],
        cloudcliCommand: { label: "cloudcli.install.install", command: "" },
        updateCommand: { label: "cloudcli.install.update", command: "" },
        diagnosticPrompt: "",
      },
    });
    expect(screen.getByText("cloudcli.install.planFailed")).toBeTruthy();
    expect(screen.getByText("cloudcli.degrade.docs")).toBeTruthy();
    // 但会执行 / 复制空串的按钮一个都不能有
    expect(screen.queryByText("cloudcli.install.install")).toBeNull();
    expect(screen.queryByText("cloudcli.degrade.askClaude")).toBeNull();
    expect(screen.queryByText("cloudcli.degrade.copyPrompt")).toBeNull();
  });

  it("探测失败时给刷新按钮，不给安装按钮", () => {
    // 已经有一个 cloudcli 在那里，装一遍不会让版本读得出来
    renderInstallCard({ env: envWith({ cloudcli: failedProbe("/n/cloudcli") }) });
    expect(screen.getByText("cloudcli.install.refresh")).toBeTruthy();
    expect(screen.queryByText("cloudcli.install.install")).toBeNull();
  });
});

/**
 * 缺陷 A：命令在「你正查看的那个项目」的内嵌终端里跑，冷启动后还没打开过项目时
 * 没有终端能跑它。沿用 `needsNode` 的做法：禁用而非隐藏 + 说明原因。
 */
describe("没有项目在前台时", () => {
  const MISSING_CLOUDCLI = { cloudcli: MISSING };

  it("安装按钮禁用并说明原因", () => {
    renderInstallCard({ env: envWith(MISSING_CLOUDCLI), hasReceiver: false });
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
    // 禁用按钮的 title 多数浏览器不触发，原因必须另有一行可见文案
    expect(screen.getByText("shellCommand.needsOpenProject")).toBeTruthy();
  });

  it("更新按钮同样禁用", () => {
    renderInstallCard({
      env: envWith({ cloudcli: probe("/n/cloudcli", "1.37.0") }),
      latest: "1.37.5",
      hasReceiver: false,
    });
    const btn = screen.getByText("cloudcli.install.update").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
  });

  it("node 也不达标时先说 node（依赖链更靠前的那条）", () => {
    // 两条原因并存：开个项目但 node 还是不够，按钮照样点不动——所以该说的是 node。
    renderInstallCard({
      env: envWith({ cloudcli: MISSING, nodeSatisfied: false }),
      nodeReady: false,
      hasReceiver: false,
    });
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("cloudcli.install.needsNode");
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
  });

  it("已装且最新时不出那条提示（没有执行按钮）", () => {
    renderInstallCard({ env: envWith({}), latest: "1.37.5", hasReceiver: false });
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
  });

  it("有项目在前台时按钮可点且无提示", () => {
    renderInstallCard({ env: envWith(MISSING_CLOUDCLI) });
    const btn = screen.getByText("cloudcli.install.install").closest("button")!;
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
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
