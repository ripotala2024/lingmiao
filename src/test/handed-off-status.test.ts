import { describe, expect, it } from "vitest";
import { isActiveTaskStatus, STATUS_LABEL, type Task } from "../types";
import { normalizeInterruptedTasksOnStartup } from "../taskNormalize";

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
