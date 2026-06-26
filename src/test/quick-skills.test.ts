import { describe, it, expect } from "vitest";
import { QUICK_SKILLS, buildFullPrompt } from "../config/quickSkills";

describe("QUICK_SKILLS 配置", () => {
  it("八个技能且 id/slashName 唯一", () => {
    expect(QUICK_SKILLS).toHaveLength(8);
    const ids = QUICK_SKILLS.map((s) => s.id);
    const slashes = QUICK_SKILLS.map((s) => s.slashName);
    expect(new Set(ids).size).toBe(8);
    expect(new Set(slashes).size).toBe(8);
  });

  it("每个技能至少一个必填字段", () => {
    for (const s of QUICK_SKILLS) {
      expect(s.fields.some((f) => f.required)).toBe(true);
    }
  });

  it("静态下拉字段（有 options）都配了推荐默认值", () => {
    for (const s of QUICK_SKILLS) {
      for (const f of s.fields) {
        if (f.type === "combobox" && f.options && f.options.length > 0) {
          expect(f.defaultValue, `${s.id}.${f.key} 缺少 defaultValue`).toBeTruthy();
          // 默认值必须是候选之一
          expect(f.options).toContain(f.defaultValue);
        }
      }
    }
  });
});

describe("buildFullPrompt", () => {
  const draw = QUICK_SKILLS.find((s) => s.id === "draw")!;

  it("空字段跳过，仅拼非空", () => {
    const body = draw.buildPrompt({ desc: "橘猫", style: "", ratio: "16:9" });
    expect(body).toContain("橘猫");
    expect(body).toContain("16:9");
    expect(body).not.toContain("风格");
  });

  it("正文非空时开头是 slashName", () => {
    const full = buildFullPrompt(draw, { desc: "橘猫" });
    expect(full.startsWith("/draw")).toBe(true);
    expect(full).toContain("橘猫");
  });

  it("正文为空时返回空串（不残留孤立 slashName）", () => {
    expect(buildFullPrompt(draw, {})).toBe("");
  });
});
