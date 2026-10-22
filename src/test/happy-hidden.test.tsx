import { describe, it, expect } from "vitest";
import { visibleAgents } from "../components/new-task/AgentPermSelector";
import { HAPPY_ENABLED } from "../featureFlags";

describe("happy 下线开关", () => {
  it("开关默认关闭", () => {
    expect(HAPPY_ENABLED).toBe(false);
  });

  it("开关关闭时 happy 不在可选 agent 里（即使已安装）", () => {
    expect(visibleAgents(true, false)).toEqual(["claude", "codex"]);
  });

  it("开关开启且 happy 可用时恢复三项", () => {
    expect(visibleAgents(true, true)).toEqual(["claude", "codex", "happy"]);
  });

  it("开关开启但 happy 未安装时仍然隐藏", () => {
    expect(visibleAgents(false, true)).toEqual(["claude", "codex"]);
  });
});
