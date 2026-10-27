import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { NodeCard } from "../components/app-settings/cloudcli/NodeCard";
import { DegradeActions } from "../components/app-settings/cloudcli/DegradeActions";
import {
  nodeCardState,
  canAutoInstallNode,
  type CloudCliEnvStatus,
  type CloudCliInstallPlan,
  type ToolProbe,
} from "../components/app-settings/cloudcli/types";
import { translations } from "../i18n";
import { ShellReceiverHarness } from "./shellReceiverHarness";

// `t` 返回 key 本身（批次 1 的约定，让断言钉在 key 而非易变文案上），但**保留参数**——
// 「版本不够时显示实际版本」这条测的就是版本号有没有到 DOM，丢了参数就测不到。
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

const NVM_CMD = { label: "cloudcli.node.installViaNvm", command: "nvm install 22 && nvm use 22" };
// 安装与更新同一条命令：都从灵妙私有 OSS 拉 latest tgz。
const OSS_TGZ =
  "npm install -g https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/cloudcli-latest.tgz";
const OSS_VERSIONS_JSON = "https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/versions.json";

function planWith(over: Partial<CloudCliInstallPlan>): CloudCliInstallPlan {
  return {
    nodeCommands: [NVM_CMD],
    // 安装源是灵妙私有 OSS 的 tgz，不是 npm 包名
    cloudcliCommand: { label: "cloudcli.install.install", command: OSS_TGZ },
    updateCommand: { label: "cloudcli.install.update", command: OSS_TGZ },
    diagnosticPrompt: "请帮我装好 CloudCLI\n- node：未检测到",
    docsUrl: OSS_VERSIONS_JSON,
    ...over,
  };
}

const PLAN_WITH_NVM = planWith({});
const PLAN_NO_PM = planWith({ nodeCommands: [] });

/**
 * 默认把接收端一起挂上：这些用例测的是卡片按状态给什么动作，而「有没有项目在前台」
 * 是另一个维度，单列在 §「没有项目在前台时」里测。
 */
function renderNodeCard(env: CloudCliEnvStatus, over: Record<string, unknown> = {}) {
  return render(
    <ShellReceiverHarness>
      <NodeCard
        env={env}
        plan={PLAN_WITH_NVM}
        busy={false}
        onRunCommand={vi.fn()}
        onAskClaude={vi.fn()}
        onRefresh={vi.fn()}
        {...over}
      />
    </ShellReceiverHarness>,
  );
}

function renderDegrade(over: Record<string, unknown> = {}, withReceiver = true) {
  const node = (
    <DegradeActions
      commands={[NVM_CMD]}
      prompt="诊断上下文"
      docsUrl={OSS_VERSIONS_JSON}
      busy={false}
      onRunCommand={vi.fn()}
      onAskClaude={vi.fn()}
      {...over}
    />
  );
  return render(withReceiver ? <ShellReceiverHarness>{node}</ShellReceiverHarness> : node);
}

describe("Node 卡片的状态判定", () => {
  it("没装 node → missing，给安装按钮", () => {
    expect(nodeCardState(envWith({ node: MISSING, nodeSatisfied: false }))).toBe("missing");
  });

  it("版本不够 → outdated，且绝不给安装按钮", () => {
    // Review Focus 4：这是本批次唯一能造成实际破坏的误操作路径。
    // 点下去 nvm 会切版本，用户当前版本下的全局包（codex / bun / cloudcli 自己）
    // 全部变成「消失」。Spec A §5.1 卡片一明文：只提示 + 给命令，不自动切。
    const env = envWith({ node: probe("/n/v20/bin/node", "20.19.0"), nodeSatisfied: false });
    expect(nodeCardState(env)).toBe("outdated");
    expect(canAutoInstallNode(env, PLAN_WITH_NVM)).toBe(false);
  });

  it("达标 → ok，不给安装也不给命令", () => {
    const env = envWith({ node: probe("/n/v22/bin/node", "22.12.0"), nodeSatisfied: true });
    expect(nodeCardState(env)).toBe("ok");
    expect(canAutoInstallNode(env, PLAN_WITH_NVM)).toBe(false);
  });

  it("有路径但读不出版本 → probeFailed，与 missing 区分", () => {
    // 把探测失败显示成「没装」会让用户去装一个其实已经存在的环境
    const env = envWith({ node: failedProbe("/usr/bin/node"), nodeSatisfied: false });
    expect(nodeCardState(env)).toBe("probeFailed");
    expect(canAutoInstallNode(env, PLAN_WITH_NVM)).toBe(false);
  });

  it("没装且无包管理器 → 不给安装按钮（点了什么都不会发生）", () => {
    // Review Focus 5
    expect(canAutoInstallNode(envWith({ node: MISSING, nodeSatisfied: false }), PLAN_NO_PM)).toBe(
      false,
    );
  });

  it("没装且有包管理器 → 给安装按钮", () => {
    expect(canAutoInstallNode(envWith({ node: MISSING, nodeSatisfied: false }), PLAN_WITH_NVM)).toBe(
      true,
    );
  });
});

describe("Node 卡片的呈现", () => {
  it("版本不够时显示实际版本与要求的下限", () => {
    // 只说「版本不够」用户不知道差多少
    renderNodeCard(envWith({ node: probe("/n", "20.19.0"), nodeSatisfied: false }));
    expect(screen.getByText(/20\.19\.0/)).toBeTruthy();
    // 下限用 minNodeMajor 插值渲染，不是写死在文案里
    expect(screen.getByText("cloudcli.node.requires 22")).toBeTruthy();
  });

  it("版本不够时命令可复制，但不是一个会自动执行的按钮", () => {
    const onRunCommand = vi.fn();
    renderNodeCard(envWith({ node: probe("/n", "20.19.0"), nodeSatisfied: false }), {
      onRunCommand,
    });
    // 命令本身要看得到（供复制）
    expect(screen.getByText("nvm install 22 && nvm use 22")).toBeTruthy();
    // 但点击命令区域不得派发执行
    fireEvent.click(screen.getByText("nvm install 22 && nvm use 22"));
    expect(onRunCommand).not.toHaveBeenCalled();
    // 切版本的连带伤害必须说出来
    expect(screen.getByText("cloudcli.node.switchWarning")).toBeTruthy();
  });

  it("没装时命令是可直接执行的按钮", () => {
    const onRunCommand = vi.fn();
    renderNodeCard(envWith({ node: MISSING, nodeSatisfied: false }), { onRunCommand });
    fireEvent.click(screen.getByText("cloudcli.node.installViaNvm"));
    expect(onRunCommand).toHaveBeenCalledWith("nvm install 22 && nvm use 22");
  });

  it("探测失败时给刷新按钮而不是安装按钮", () => {
    renderNodeCard(envWith({ node: failedProbe("/usr/bin/node"), nodeSatisfied: false }));
    expect(screen.getByText("cloudcli.node.refresh")).toBeTruthy();
    expect(screen.queryByText("cloudcli.node.installViaNvm")).toBeNull();
  });

  it("达标时不给任何安装动作", () => {
    renderNodeCard(envWith({}));
    expect(screen.queryByText("cloudcli.node.installViaNvm")).toBeNull();
    expect(screen.queryByText("cloudcli.degrade.askClaude")).toBeNull();
  });

  it("刚装完识别不到的出路写在界面上", () => {
    // Review Focus 3：login_shell_path() 是 OnceLock，装完 node 新路径不在缓存里。
    // 用户看到「装了但没用」的合理反应是再装一遍。
    renderNodeCard(envWith({ node: MISSING, nodeSatisfied: false }));
    expect(screen.getByText("cloudcli.node.restartHint")).toBeTruthy();
    expect(translations.zh["cloudcli.node.restartHint"]).toMatch(/重启|重新启动/);
    expect(translations.en["cloudcli.node.restartHint"]).toMatch(/restart/i);
  });
});

describe("三层降级", () => {
  it("有命令时：点安装把命令送进内嵌 shell（第一层）", () => {
    const onRunCommand = vi.fn();
    renderDegrade({ onRunCommand });
    fireEvent.click(screen.getByText("cloudcli.node.installViaNvm"));
    expect(onRunCommand).toHaveBeenCalledWith("nvm install 22 && nvm use 22");
  });

  it("「交给 Claude」始终可点，不只在失败后出现（第二层）", () => {
    // 灵妙走内嵌 shell 装，拿不到退出码，所以没有「失败」这个可触发的时刻。
    // 做成随时可点：用户看到 shell 里报错后自己点。
    const onAskClaude = vi.fn();
    renderDegrade({ commands: [], onAskClaude });
    fireEvent.click(screen.getByText("cloudcli.degrade.askClaude"));
    expect(onAskClaude).toHaveBeenCalled();
  });

  it("无命令可跑时仍给出文档链接与可复制命令（第三层）", () => {
    // Review Focus 5：不能给一个点下去什么都不发生的按钮
    renderDegrade({ commands: [] });
    expect(screen.getByText("cloudcli.degrade.docs")).toBeTruthy();
    expect(screen.queryByText("cloudcli.node.installViaNvm")).toBeNull();
  });

  it("诊断提示词可复制，让用户能检查里面带了什么再发出去", () => {
    // Spec A §8 要求人工检查这段提示词
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderDegrade({ prompt: "诊断上下文：node 未检测到" });
    fireEvent.click(screen.getByText("cloudcli.degrade.copyPrompt"));
    expect(writeText).toHaveBeenCalledWith("诊断上下文：node 未检测到");
  });

  it("copyOnly 模式下不渲染会执行命令的按钮", () => {
    // outdated 态靠这个 prop 把「自动跑」硬性关掉，而不是靠调用方不传 onRunCommand
    const onRunCommand = vi.fn();
    renderDegrade({ copyOnly: true, onRunCommand });
    expect(screen.queryByText("cloudcli.node.installViaNvm")).toBeNull();
    // 命令串本身仍要看得到
    expect(screen.getByText("nvm install 22 && nvm use 22")).toBeTruthy();
  });

  it("busy 期间所有动作禁用（避免并发安装）", () => {
    renderDegrade({ busy: true });
    expect(
      screen.getByText("cloudcli.node.installViaNvm").closest("button")!.disabled,
    ).toBe(true);
    expect(screen.getByText("cloudcli.degrade.askClaude").closest("button")!.disabled).toBe(true);
  });
});

/**
 * 缺陷 A 的界面出路：命令在「你正查看的那个项目」的内嵌终端里跑，冷启动后还没打开过
 * 项目时没有终端能跑。那种状态下第一层禁用并说明原因，第二三层（复制 / 交给 Claude /
 * 文档）照常——它们不依赖终端。
 */
describe("没有项目在前台时", () => {
  it("执行按钮禁用并给出可见原因", () => {
    renderDegrade({}, false);
    const btn = screen.getByText("cloudcli.node.installViaNvm").closest("button")!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
    // 禁用按钮的 title 多数浏览器不触发，所以原因必须另有一行可见文案
    expect(screen.getByText("shellCommand.needsOpenProject")).toBeTruthy();
  });

  it("点不动：禁用按钮不会派发命令", () => {
    const onRunCommand = vi.fn();
    renderDegrade({ onRunCommand }, false);
    fireEvent.click(screen.getByText("cloudcli.node.installViaNvm"));
    expect(onRunCommand).not.toHaveBeenCalled();
  });

  it("不依赖终端的那几层照常可用", () => {
    const onAskClaude = vi.fn();
    renderDegrade({ onAskClaude }, false);
    fireEvent.click(screen.getByText("cloudcli.degrade.askClaude"));
    expect(onAskClaude).toHaveBeenCalled();
    expect(screen.getByText("cloudcli.degrade.docs")).toBeTruthy();
    expect(screen.getByText("nvm install 22 && nvm use 22")).toBeTruthy();
  });

  it("copyOnly 态不给那句提示（没有执行按钮，提示会无所指）", () => {
    renderDegrade({ copyOnly: true }, false);
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
  });

  it("有接收端时按钮可点且无提示", () => {
    const onRunCommand = vi.fn();
    renderDegrade({ onRunCommand });
    const btn = screen.getByText("cloudcli.node.installViaNvm").closest("button")!;
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();
    fireEvent.click(btn);
    expect(onRunCommand).toHaveBeenCalledWith("nvm install 22 && nvm use 22");
  });
});
