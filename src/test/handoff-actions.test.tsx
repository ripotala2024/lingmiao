import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { translations } from "../i18n";
import {
  buildHandoffConfirmPoints,
  buildCloudCliSessionUrl,
  cloudCliSessionIdFor,
  canStartHandOff,
  describeHandoffError,
  deriveHandBackBlockedReason,
  handOffSequence,
  resolveHandBackOutcome,
} from "../components/running-view/handoffActions";
import { HandedOffPane } from "../components/running-view/HandedOffPane";
import type { Task } from "../types";

vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k, language: "en" as const }) };
});

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "x",
    agent: "claude",
    permissionMode: "ask",
    status: "handed_off",
    createdAt: 1,
    claudeSessionId: "6a904af3-21c0-4ad7-b723-06fdc43e8e4e",
    claudeSessionPath: "/tmp/s.jsonl",
    handedOffAt: 1792900000000,
    ...over,
  };
}

describe("归属标记失败的文案", () => {
  // 真实 t()：查不到 key 时原样返回（i18n.tsx 的 `?? key`）。
  const realT = (k: string) => translations.zh[k] ?? translations.en[k] ?? k;

  it("后端返回的 i18n key 必须被翻译，不能裸着插进句子", () => {
    // fetch_token 的错误串是纯 key，而 cloudcli_hand_off_session 把它原样冒泡。
    // 不翻译的话用户看到「本地已放手，但 CloudCLI 没记上归属：
    // cloudcli.login.unreachable」——一句中文里混着一个点分标识符。
    const msg = describeHandoffError("cloudcli.login.unreachable", realT);
    expect(msg).toBe(translations.zh["cloudcli.login.unreachable"]);
    expect(msg).not.toContain("cloudcli.login");
  });

  it("既有的中文散文原样通过，不被这道翻译改坏", () => {
    // 同一个命令的另外四个分支返回的是中文句子（"CloudCLI 服务不可达" 等）。
    // t() 对它们是恒等变换，所以加这道处理不会反过来弄坏它们。
    expect(describeHandoffError("CloudCLI 服务不可达", realT)).toBe("CloudCLI 服务不可达");
    expect(describeHandoffError("CloudCLI 标记归属失败: HTTP 500", realT)).toBe(
      "CloudCLI 标记归属失败: HTTP 500",
    );
  });
});

describe("切走的二次确认", () => {
  // 设计文档反目标第 3 条：不可逆操作没有提示即失败。
  it("必须含「会终止本地进程」与「当前这一轮会丢」两点", () => {
    const keys = buildHandoffConfirmPoints();
    expect(keys).toContain("handoff.confirmWillTerminate");
    expect(keys).toContain("handoff.confirmTurnLost");
  });

  it("中英文案都真的说出了这两件事（不是空壳 key）", () => {
    expect(translations.zh["handoff.confirmWillTerminate"]).toMatch(/终止/);
    expect(translations.zh["handoff.confirmTurnLost"]).toMatch(/丢/);
    expect(translations.en["handoff.confirmWillTerminate"]).toMatch(/terminat/i);
    expect(translations.en["handoff.confirmTurnLost"]).toMatch(/lost|lose/i);
  });
});

// 终审 Issue 3：没有配置 UI（归 Spec A），所以默认安装下凭据必然缺失。
// 此时若照常走切走流程，结果是「本地进程被杀 + 状态置 handed_off + CloudCLI 从未被标记」——
// 用户的工作停在半空，而且不可逆（进程没了退不回去）。必须在杀进程**之前**挡住。
describe("未配置凭据时的前置检查", () => {
  it("未配置 → 拒绝，且明确不要杀进程", () => {
    expect(canStartHandOff({ configured: false })).toEqual({
      ok: false,
      messageKey: "handoff.notConfigured",
    });
  });

  it("已配置 → 放行", () => {
    expect(canStartHandOff({ configured: true })).toEqual({ ok: true });
  });

  it("查不到配置状态（命令失败）→ 也拒绝，不赌", () => {
    // 宁可让用户点不动，也不能杀了进程才发现转交不出去。
    expect(canStartHandOff(null)).toEqual({
      ok: false,
      messageKey: "handoff.notConfigured",
    });
  });

  it("提示文案要告诉用户去哪配，而不只是说「失败」", () => {
    expect(translations.zh["handoff.notConfigured"]).toMatch(/cloudcli\.json/);
    expect(translations.en["handoff.notConfigured"]).toMatch(/cloudcli\.json/);
  });
});

describe("切走的执行顺序", () => {
  // 进程还活着时标记归属会开双写窗口——两个活写者指向同一条转录，
  // CloudCLI 的 dropSupersededPromptBranches 会静默丢一支。
  it("先终止本地进程，再标记归属", () => {
    expect(handOffSequence()).toEqual(["hand_off_task", "mark_handed_off", "cloudcli_handoff"]);
  });
});

// 终审 Issue 4：handBackBlockedReason 这个 prop 原本没有生产路径传值（恒 null），
// 于是禁用态是死的，而直接给组件传 prop 的测试照样通过——虚假信心。
// 现在由对账顺带把 reason 填进一张表，这里测那张表的推导。
describe("接回受阻原因的推导", () => {
  it("对方正在跑一轮 → 记下受阻原因", () => {
    expect(
      deriveHandBackBlockedReason({
        sessionId: "s1",
        canHandOff: false,
        canHandBack: false,
        handedOffAt: "2026-10-25T03:00:00.000Z",
        reason: "RUN_IN_PROGRESS",
      }),
    ).toBe("handoff.runInProgress");
  });

  it("可交回 → 不受阻", () => {
    expect(
      deriveHandBackBlockedReason({
        sessionId: "s1",
        canHandOff: false,
        canHandBack: true,
        handedOffAt: "2026-10-25T03:00:00.000Z",
        reason: "OK",
      }),
    ).toBeNull();
  });

  it("无结论（服务没开）→ 不受阻，别把按钮锁死", () => {
    expect(deriveHandBackBlockedReason(null)).toBeNull();
  });

  it("对方已交回 → 不受阻", () => {
    expect(
      deriveHandBackBlockedReason({
        sessionId: "s1",
        canHandOff: true,
        canHandBack: false,
        handedOffAt: null,
        reason: "OK",
      }),
    ).toBeNull();
  });
});

describe("接管回来的判定", () => {
  it("对方正在跑一轮 → 等，不抢，不报错", () => {
    const outcome = resolveHandBackOutcome({
      sessionId: "s1",
      canHandOff: false,
      canHandBack: false,
      handedOffAt: "2026-10-25T03:00:00.000Z",
      reason: "RUN_IN_PROGRESS",
    });
    expect(outcome).toEqual({ kind: "blocked", messageKey: "handoff.runInProgress" });
  });

  it("可交回 → 走 handback 再 resume", () => {
    const outcome = resolveHandBackOutcome({
      sessionId: "s1",
      canHandOff: false,
      canHandBack: true,
      handedOffAt: "2026-10-25T03:00:00.000Z",
      reason: "OK",
    });
    expect(outcome).toEqual({ kind: "proceed" });
  });

  it("查不到结论（服务没开 / 未索引）→ 仍允许本地 resume", () => {
    // 本地 resume 不依赖 CloudCLI 的标记。服务没开时不该把用户锁在 handed_off 里。
    expect(resolveHandBackOutcome(null)).toEqual({ kind: "proceed" });
  });

  it("对方已经交回（handedOffAt 为 null）→ 直接 resume，不再打 handback", () => {
    const outcome = resolveHandBackOutcome({
      sessionId: "s1",
      canHandOff: true,
      canHandBack: false,
      handedOffAt: null,
      reason: "OK",
    });
    expect(outcome).toEqual({ kind: "proceed-without-handback" });
  });
});

describe("外部浏览器链接", () => {
  it("拼成 CloudCLI 的 SPA 会话路由", () => {
    expect(buildCloudCliSessionUrl("http://localhost:3001", "abc")).toBe(
      "http://localhost:3001/session/abc",
    );
  });

  it("base 带尾斜杠也不出双斜杠", () => {
    expect(buildCloudCliSessionUrl("http://localhost:3001/", "abc")).toBe(
      "http://localhost:3001/session/abc",
    );
  });

  it("缺 sessionId 时返回 null，不拼出 /session/undefined", () => {
    expect(buildCloudCliSessionUrl("http://localhost:3001", undefined)).toBeNull();
    expect(buildCloudCliSessionUrl("", "abc")).toBeNull();
  });
});

describe("对 CloudCLI 说话用哪个 session id", () => {
  // 导入的任务两个 id 分叉，接管端点只认 cloudcliSessionId——拿 claudeSessionId
  // 去问得到 200 + SESSION_NOT_FOUND（实测），不报错，只是永远接不回来。
  it("导入的任务用 cloudcliSessionId", () => {
    expect(
      cloudCliSessionIdFor({ cloudcliSessionId: "app-id", claudeSessionId: "disk-id" }),
    ).toBe("app-id");
  });

  // 灵妙自己起的任务两列同值，CloudCLI 不会写 cloudcliSessionId，必须回落。
  it("灵妙自己起的任务回落 claudeSessionId", () => {
    expect(cloudCliSessionIdFor({ claudeSessionId: "disk-id" })).toBe("disk-id");
    expect(cloudCliSessionIdFor({ cloudcliSessionId: "  ", claudeSessionId: "disk-id" })).toBe(
      "disk-id",
    );
  });

  it("两个都没有时为 undefined，由调用方禁用按钮", () => {
    expect(cloudCliSessionIdFor({})).toBeUndefined();
  });
});

describe("HandedOffPane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("渲染占位文案与两个动作，且不说「已取消」", () => {
    render(
      <HandedOffPane
        task={task()}
        baseUrl="http://localhost:3001"
        handBackBlockedReason={null}
        onHandBack={() => {}}
      />,
    );
    expect(screen.getByText("handoff.paneTitle")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /handoff.handBack/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /handoff.openInBrowser/ })).toBeInTheDocument();
    expect(screen.queryByText(/status.cancelled/)).not.toBeInTheDocument();
  });

  it("对方正在跑时「接管回来」禁用并给出原因", () => {
    render(
      <HandedOffPane
        task={task()}
        baseUrl="http://localhost:3001"
        handBackBlockedReason="handoff.runInProgress"
        onHandBack={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /handoff.handBack/ })).toBeDisabled();
  });

  it("没有 sessionId 时「在浏览器中打开」禁用，不拼坏链接", () => {
    render(
      <HandedOffPane
        task={task({ claudeSessionId: undefined })}
        baseUrl="http://localhost:3001"
        handBackBlockedReason={null}
        onHandBack={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /handoff.openInBrowser/ })).toBeDisabled();
  });

  it("不使用行内样式（AGENTS.md 硬要求）", () => {
    const { container } = render(
      <HandedOffPane
        task={task()}
        baseUrl="http://localhost:3001"
        handBackBlockedReason={null}
        onHandBack={() => {}}
      />,
    );
    // 样式走 s.* 对象注入是允许的（仓库既有做法），这里断言没有裸字符串 style 属性
    // 带 hardcode 颜色——那是 AGENTS.md 明令禁止的回退写法。
    const withStyle = container.querySelectorAll("[style]");
    for (const el of withStyle) {
      const css = el.getAttribute("style") ?? "";
      expect(css).not.toMatch(/#[0-9a-f]{3,6}/i);
      expect(css).not.toMatch(/rgb\(/i);
    }
  });
});
