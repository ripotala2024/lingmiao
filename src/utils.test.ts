import { describe, it, expect } from "vitest";
import { resolveResumeTarget } from "./utils";
import type { Task } from "./types";

function makeTask(partial: Partial<Task>): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "hi",
    agent: "claude",
    permissionMode: "ask",
    status: "done",
    createdAt: 0,
    ...partial,
  } as Task;
}

describe("resolveResumeTarget", () => {
  it("happy 任务有 claudeSessionId → 以 claude 身份 resume", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "claude-uuid", happySessionId: "cuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: "claude-uuid" });
  });

  it("happy 任务无 claudeSessionId → sessionId undefined（UI 置灰）", () => {
    const task = makeTask({ agent: "happy", happySessionId: "cuid" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: undefined });
  });

  it("codex 任务 → 用 codexSessionId", () => {
    const task = makeTask({ agent: "codex", codexSessionId: "codex-id" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "codex", sessionId: "codex-id" });
  });

  it("claude 任务 → 用 claudeSessionId", () => {
    const task = makeTask({ agent: "claude", claudeSessionId: "claude-id" });
    expect(resolveResumeTarget(task)).toEqual({ agent: "claude", sessionId: "claude-id" });
  });
});
