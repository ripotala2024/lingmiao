import { describe, expect, it } from "vitest";
import { reconcileTask, shouldReconcileTask } from "../hooks/useHandoffReconciliation";
import type { Task } from "../types";

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "x",
    agent: "claude",
    permissionMode: "ask",
    status: "running",
    createdAt: 1,
    claudeSessionId: "6a904af3-21c0-4ad7-b723-06fdc43e8e4e",
    ...over,
  };
}

const HELD = { handedOffAt: "2026-10-25T03:00:00.000Z" };
const FREE = { handedOffAt: null };

describe("对账谓词", () => {
  // 本次最关键的一条：CloudCLI 不杀进程就抢走时，registry 文件好好地在，
  // 「registry 不存在 && handedOffAt 非空」那个谓词永不成立。只看归属，不看进程。
  it("handedOffAt 非空 + 任务仍活跃 → hand-off（无论进程是否还在）", () => {
    for (const status of ["pending", "running", "input_required", "awaiting_review", "detached"] as const) {
      expect(reconcileTask(task({ status }), HELD)).toBe("hand-off");
    }
  });

  it("handedOffAt 非空 + 任务是 interrupted → hand-off（没进程也要改归属）", () => {
    expect(reconcileTask(task({ status: "interrupted" }), HELD)).toBe("hand-off");
  });

  it("handedOffAt 变回 null + 任务是 handed_off → interrupt", () => {
    expect(reconcileTask(task({ status: "handed_off" }), FREE)).toBe("interrupt");
  });

  it("handedOffAt 非空 + 任务已是 handed_off → none（幂等，不重复杀进程）", () => {
    expect(reconcileTask(task({ status: "handed_off" }), HELD)).toBe("none");
  });

  it("eligibility 为 null（服务不可达 / 404 / 未配置）→ none，保留原状态", () => {
    expect(reconcileTask(task({ status: "handed_off" }), null)).toBe("none");
    expect(reconcileTask(task({ status: "running" }), null)).toBe("none");
  });

  it("终态任务不对账（done / failed / cancelled / todo）", () => {
    for (const status of ["done", "failed", "cancelled", "todo"] as const) {
      expect(reconcileTask(task({ status }), HELD)).toBe("none");
      expect(reconcileTask(task({ status }), FREE)).toBe("none");
    }
  });

  it("handedOffAt 为 null 且任务不是 handed_off → none（没人抢，没什么要做）", () => {
    expect(reconcileTask(task({ status: "running" }), FREE)).toBe("none");
  });
});

// 终审 Issue 5：interrupted 是长期沉积状态（历史任务会一直是 interrupted），
// 不设时间窗的话候选集随使用时间线性增长。对账是串行 + 10s 超时，服务挂起时
// 单轮最坏耗时 = 候选数 × 10s，期间 inFlightRef 一直为真，后续 focus 全被吞掉。
describe("对账候选集的时间窗", () => {
  const NOW = 1792900000000;
  const DAY = 86400_000;

  it("活跃态不受时间窗限制——正在跑的任务无论多久都要对账", () => {
    const old = task({ status: "running", updatedAt: NOW - 90 * DAY });
    expect(shouldReconcileTask(old, NOW)).toBe(true);
  });

  it("handed_off 不受时间窗限制——归属信息必须一直跟踪", () => {
    const old = task({ status: "handed_off", updatedAt: NOW - 90 * DAY });
    expect(shouldReconcileTask(old, NOW)).toBe(true);
  });

  it("近期的 interrupted 进候选", () => {
    expect(shouldReconcileTask(task({ status: "interrupted", updatedAt: NOW - 2 * DAY }), NOW)).toBe(
      true,
    );
  });

  it("陈旧的 interrupted 不进候选（不为历史任务付 HTTP 代价）", () => {
    expect(
      shouldReconcileTask(task({ status: "interrupted", updatedAt: NOW - 30 * DAY }), NOW),
    ).toBe(false);
  });

  it("interrupted 缺 updatedAt 时回落 createdAt", () => {
    expect(
      shouldReconcileTask(
        task({ status: "interrupted", updatedAt: undefined, createdAt: NOW - 30 * DAY }),
        NOW,
      ),
    ).toBe(false);
    expect(
      shouldReconcileTask(
        task({ status: "interrupted", updatedAt: undefined, createdAt: NOW - DAY }),
        NOW,
      ),
    ).toBe(true);
  });
});

describe("对账候选集", () => {
  it("跳过没有 claudeSessionId 的任务（会话未发现，拿 undefined 拼不出 URL）", () => {
    expect(shouldReconcileTask(task({ claudeSessionId: undefined }))).toBe(false);
  });

  it("跳过非 claude agent（codex / happy 没有对应的接管端点）", () => {
    expect(shouldReconcileTask(task({ agent: "codex", codexSessionId: "c1" }))).toBe(false);
    expect(shouldReconcileTask(task({ agent: "happy" }))).toBe(false);
  });

  it("活跃态 claude 任务进候选", () => {
    for (const status of ["pending", "running", "input_required", "awaiting_review", "detached"] as const) {
      expect(shouldReconcileTask(task({ status }))).toBe(true);
    }
  });

  it("handed_off 与近期 interrupted 进候选（要能发现对方交回 / 被抢）", () => {
    expect(shouldReconcileTask(task({ status: "handed_off" }))).toBe(true);
    // interrupted 受 7 天时间窗限制，所以这里显式给一个「刚刚」的时间戳
    expect(shouldReconcileTask(task({ status: "interrupted", updatedAt: Date.now() }))).toBe(true);
  });

  it("终态任务不进候选", () => {
    for (const status of ["done", "failed", "cancelled", "todo"] as const) {
      expect(shouldReconcileTask(task({ status }))).toBe(false);
    }
  });
});
