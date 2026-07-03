import { describe, it, expect } from "vitest";
import { interleaveSkillsBySource } from "../utils";
import type { ClaudeSkillInfo } from "../types";

function plugin(ns: string, name: string): ClaudeSkillInfo {
  return { name, slashName: `/${ns}:${name}`, source: "plugin" };
}
function user(name: string): ClaudeSkillInfo {
  return { name, slashName: `/${name}`, source: "user" };
}
function project(name: string): ClaudeSkillInfo {
  return { name, slashName: `/${name}`, source: "project" };
}

describe("interleaveSkillsBySource", () => {
  it("空数组 / 单元素原样返回", () => {
    expect(interleaveSkillsBySource([])).toEqual([]);
    const one = [user("solo")];
    expect(interleaveSkillsBySource(one)).toEqual(one);
  });

  it("不丢不重：交错后元素集合与输入完全一致", () => {
    const input = [
      ...Array.from({ length: 100 }, (_, i) => plugin("aib", `a${i}`)),
      plugin("codex", "c1"),
      plugin("docs", "d1"),
      user("u1"),
      project("p1"),
    ];
    const out = interleaveSkillsBySource(input);
    expect(out.length).toBe(input.length);
    expect(new Set(out.map((s) => s.slashName)).size).toBe(input.length);
    // 每个输入元素都在输出里
    for (const s of input) {
      expect(out.find((o) => o.slashName === s.slashName)).toBeTruthy();
    }
  });

  it("aib 数量碾压时，前 8 项不再被 aib 独占（覆盖多来源）", () => {
    // 复刻真实场景：124 个 aib + 少量其他来源，字母序下 aib 本会霸占前排
    const input = [
      ...Array.from({ length: 124 }, (_, i) =>
        plugin("aib", `skill-${String(i).padStart(3, "0")}`),
      ),
      plugin("codex", "codex-skill"),
      plugin("docs", "doc-skill"),
      user("happy-relocate"),
    ];
    const top8 = interleaveSkillsBySource(input).slice(0, 8);
    const sources = new Set(top8.map((s) => s.slashName.replace(/^\/+/, "").split(":")[0]));
    // 前 8 至少覆盖 aib 之外的来源
    expect(sources.size).toBeGreaterThan(1);
    // user 来源应出现在最前（优先级最高）
    expect(top8[0].source).toBe("user");
  });

  it("来源优先级：user 先于 project 先于 plugin", () => {
    const input = [plugin("aib", "a1"), project("p1"), user("u1")];
    const out = interleaveSkillsBySource(input);
    expect(out[0].source).toBe("user");
    expect(out[1].source).toBe("project");
    expect(out[2].source).toBe("plugin");
  });

  it("同一来源多桶时轮转交错（相邻不总是同一命名空间）", () => {
    const input = [
      plugin("aib", "a1"),
      plugin("aib", "a2"),
      plugin("aib", "a3"),
      plugin("codex", "c1"),
      plugin("docs", "d1"),
    ];
    const out = interleaveSkillsBySource(input);
    // 第一轮应各命名空间取一个：aib、codex、docs（字母序）
    const firstRoundNs = out.slice(0, 3).map((s) => s.slashName.replace(/^\/+/, "").split(":")[0]);
    expect(new Set(firstRoundNs)).toEqual(new Set(["aib", "codex", "docs"]));
  });

  it("结果稳定：同输入多次调用输出一致", () => {
    const input = [plugin("aib", "a1"), plugin("codex", "c1"), user("u1"), project("p1")];
    const a = interleaveSkillsBySource(input);
    const b = interleaveSkillsBySource(input);
    expect(a.map((s) => s.slashName)).toEqual(b.map((s) => s.slashName));
  });
});
