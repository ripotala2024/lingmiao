import { describe, expect, it } from "vitest";
import { isActiveTaskStatus, STATUS_LABEL, type Task } from "../types";
import {
  normalizeInterruptedTasksOnStartup,
  shouldIgnoreTaskStatusTransition,
} from "../taskNormalize";

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "x",
    agent: "claude",
    permissionMode: "ask",
    status: "handed_off",
    createdAt: 1,
    ...over,
  };
}

describe("handed_off 状态", () => {
  it("不是活跃态——进了会被启动归一化吃掉", () => {
    expect(isActiveTaskStatus("handed_off")).toBe(false);
  });

  it("有 STATUS_LABEL 文案，且不是「已取消」", () => {
    expect(STATUS_LABEL.handed_off).toBeTruthy();
    expect(STATUS_LABEL.handed_off).not.toBe(STATUS_LABEL.cancelled);
  });

  it("启动归一化原样保留 handed_off（无活子进程时也不改成 interrupted）", () => {
    const { tasks, changedProjectIds } = normalizeInterruptedTasksOnStartup(
      [task()],
      new Set<string>(),
    );
    expect(tasks[0].status).toBe("handed_off");
    expect(changedProjectIds.size).toBe(0);
  });

  it("有活子进程时也保留 handed_off（不改成 detached）", () => {
    const { tasks } = normalizeInterruptedTasksOnStartup([task()], new Set(["t1"]));
    expect(tasks[0].status).toBe("handed_off");
  });
});

// 终审 Issue 2：转走后子进程还要跑 ~0.5s cleanup，期间 child_handles 仍持有句柄
// （这是刻意的——不摘 pty 才能让 cleanup 写完），于是 event_watcher 的 emit_active_status
// 守卫仍为真，一个迟到的 hook 事件就能把 handed_off 覆盖回活跃态，并把 handedOffAt
// 擦成 undefined（updateTaskStatus 的三元只在 status==="handed_off" 时保留它）。
describe("handed_off 抵抗迟到的活跃态事件（Issue 2）", () => {
  it("忽略 cleanup 期间迟到的一切活跃态 emit", () => {
    for (const next of [
      "pending",
      "running",
      "input_required",
      "awaiting_review",
      "detached",
    ] as const) {
      expect(shouldIgnoreTaskStatusTransition("handed_off", next)).toBe(true);
    }
  });

  it("不挡住 handed_off 的三个合法出口", () => {
    // 接回走 resume（直接 setTasks 不经此守卫），但对账置 interrupted 必须放过；
    // 用户也可能在转走后把任务标记完成 / 取消。
    for (const next of ["interrupted", "done", "failed", "cancelled"] as const) {
      expect(shouldIgnoreTaskStatusTransition("handed_off", next)).toBe(false);
    }
  });

  it("detached 的既有守卫不变（回归）", () => {
    expect(shouldIgnoreTaskStatusTransition("detached", "running")).toBe(true);
    expect(shouldIgnoreTaskStatusTransition("detached", "input_required")).toBe(true);
    expect(shouldIgnoreTaskStatusTransition("detached", "awaiting_review")).toBe(true);
    expect(shouldIgnoreTaskStatusTransition("detached", "interrupted")).toBe(false);
    expect(shouldIgnoreTaskStatusTransition("detached", "done")).toBe(false);
  });

  it("其他来源状态一律放过（回归）", () => {
    expect(shouldIgnoreTaskStatusTransition("running", "input_required")).toBe(false);
    expect(shouldIgnoreTaskStatusTransition("interrupted", "running")).toBe(false);
  });
});

// 归一化的既有行为必须保持——handed_off 的早退不能把别的状态一起放过。
describe("启动归一化的既有行为（回归）", () => {
  it("活跃态 + 无活子进程 → interrupted", () => {
    const { tasks, changedProjectIds } = normalizeInterruptedTasksOnStartup(
      [task({ status: "running" })],
      new Set<string>(),
    );
    expect(tasks[0].status).toBe("interrupted");
    expect(changedProjectIds.has("p1")).toBe(true);
  });

  it("活跃态 + 有活子进程 → detached", () => {
    const { tasks } = normalizeInterruptedTasksOnStartup(
      [task({ status: "running" })],
      new Set(["t1"]),
    );
    expect(tasks[0].status).toBe("detached");
  });

  it("终态任务原样不动", () => {
    const { tasks, changedProjectIds } = normalizeInterruptedTasksOnStartup(
      [task({ status: "done" })],
      new Set<string>(),
    );
    expect(tasks[0].status).toBe("done");
    expect(changedProjectIds.size).toBe(0);
  });
});
