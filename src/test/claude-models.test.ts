import { describe, expect, it } from "vitest";
import {
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_MODELS,
  CLAUDE_REASONING_EFFORTS,
} from "../config/claudeModels";

describe("CLAUDE_MODELS", () => {
  it("covers every line the gateway actually serves", () => {
    expect(CLAUDE_MODELS.map((option) => option.model)).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-haiku-4-5",
      "grok-4.7",
      "grok-4.6",
      "gpt-6.1-sol",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "glm-5.3",
      "glm-5.3-flash",
    ]);
  });

  it("allows 1M everywhere except the haiku tier", () => {
    const no1m = CLAUDE_MODELS.filter((option) => !option.supports1m).map((o) => o.model);
    expect(no1m).toEqual(["claude-haiku-5-5", "claude-haiku-4-5"]);
  });

  it("defaults to opus 5.5, and that default is a real entry in the list", () => {
    expect(CLAUDE_DEFAULT_MODEL).toBe("claude-opus-5-5");
    expect(CLAUDE_MODELS.some((option) => option.model === CLAUDE_DEFAULT_MODEL)).toBe(true);
  });

  it("offers the full CLI effort ladder on every model", () => {
    expect(CLAUDE_REASONING_EFFORTS).toEqual(["low", "medium", "high", "xhigh", "max"]);
    for (const option of CLAUDE_MODELS) {
      expect(option.reasoningEfforts).toEqual(CLAUDE_REASONING_EFFORTS);
    }
  });

  it("gives every model a unique id and a display label", () => {
    const ids = CLAUDE_MODELS.map((option) => option.model);
    expect(new Set(ids).size).toBe(ids.length);
    for (const option of CLAUDE_MODELS) {
      expect(option.label?.trim()).toBeTruthy();
      // 后缀由选择器按 1M 开关拼接，表里不能自带
      expect(option.model).not.toContain("[1m]");
    }
  });
});
