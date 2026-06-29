import { describe, it, expect } from "vitest";
import { downgradeHappyOnTerminal, resolveResumeTarget } from "./utils";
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

describe("downgradeHappyOnTerminal", () => {
  it("happy 任务终态 done + 有 claudeSessionId → 降级为 claude", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "uuid", happySessionId: "cuid" });
    expect(downgradeHappyOnTerminal(task, "done")).toEqual({ agent: "claude" });
  });

  it("happy 任务终态 failed + 有 claudeSessionId → 降级为 claude", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "uuid" });
    expect(downgradeHappyOnTerminal(task, "failed")).toEqual({ agent: "claude" });
  });

  it("happy 任务终态 cancelled + 有 claudeSessionId → 降级为 claude", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "uuid" });
    expect(downgradeHappyOnTerminal(task, "cancelled")).toEqual({ agent: "claude" });
  });

  it("happy 任务终态但无 claudeSessionId → 不转（保留 happy）", () => {
    const task = makeTask({ agent: "happy", happySessionId: "cuid" });
    expect(downgradeHappyOnTerminal(task, "done")).toBeNull();
  });

  it("happy 任务非终态（running）→ 不转", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "uuid" });
    expect(downgradeHappyOnTerminal(task, "running")).toBeNull();
  });

  it("happy 任务 interrupted（可恢复）→ 不转", () => {
    const task = makeTask({ agent: "happy", claudeSessionId: "uuid" });
    expect(downgradeHappyOnTerminal(task, "interrupted")).toBeNull();
  });

  it("claude 任务 → 永不转", () => {
    const task = makeTask({ agent: "claude", claudeSessionId: "uuid" });
    expect(downgradeHappyOnTerminal(task, "done")).toBeNull();
  });

  it("codex 任务 → 永不转", () => {
    const task = makeTask({ agent: "codex", codexSessionId: "cid" });
    expect(downgradeHappyOnTerminal(task, "done")).toBeNull();
  });
});
