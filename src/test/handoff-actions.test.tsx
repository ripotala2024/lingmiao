import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { translations } from "../i18n";
import {
  buildHandoffConfirmPoints,
  buildCloudCliSessionUrl,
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

describe("切走的执行顺序", () => {
  // 进程还活着时标记归属会开双写窗口——两个活写者指向同一条转录，
  // CloudCLI 的 dropSupersededPromptBranches 会静默丢一支。
  it("先终止本地进程，再标记归属", () => {
    expect(handOffSequence()).toEqual(["hand_off_task", "mark_handed_off", "cloudcli_handoff"]);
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
