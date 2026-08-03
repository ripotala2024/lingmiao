import { describe, it, expect } from "vitest";
import {
  QUICK_SKILLS,
  buildFullPrompt,
  withAutoRoutePrefix,
  stripAutoRoutePrefix,
  AUTO_ROUTE_SLASH,
} from "../config/quickSkills";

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

  // 智能路由开启时 chip 必须让出 slash 头，否则 `/aib:go` 与 `/draw` 双头堆叠，
  // 第二个只会被当纯文本，绕一层才回到同一目标技能。
  it("autoRoute 开启时省略 slashName，只留正文", () => {
    const full = buildFullPrompt(draw, { desc: "橘猫" }, { autoRoute: true });
    expect(full.startsWith("/")).toBe(false);
    expect(full).toContain("橘猫");
  });

  it("autoRoute 开启且正文为空时仍返回空串", () => {
    expect(buildFullPrompt(draw, {}, { autoRoute: true })).toBe("");
  });
});

// badge 让 /aib:go 直接进入输入区，serialize() 会还原成头部，于是「只勾开关没打字」
// 也序列化出非空文本。空输入判定必须剥掉头部看真实正文，否则空任务能提交出去。
describe("stripAutoRoutePrefix", () => {
  it("剥掉路由头留正文", () => {
    expect(stripAutoRoutePrefix(`${AUTO_ROUTE_SLASH}\n\n加个复选框`)).toBe("加个复选框");
  });

  it("只有路由头没正文 → 空串（据此拦住空提交）", () => {
    expect(stripAutoRoutePrefix(`${AUTO_ROUTE_SLASH}`)).toBe("");
    expect(stripAutoRoutePrefix(`${AUTO_ROUTE_SLASH}\n\n`)).toBe("");
    expect(stripAutoRoutePrefix(`  ${AUTO_ROUTE_SLASH}  \n\n  `)).toBe("");
  });

  it("无路由头时原样返回（trim 后）", () => {
    expect(stripAutoRoutePrefix("  加个复选框  ")).toBe("加个复选框");
  });

  it("正文里另有 slash 命令时不误剥", () => {
    expect(stripAutoRoutePrefix("/superpowers-brainstorming\n\n想法")).toBe(
      "/superpowers-brainstorming\n\n想法",
    );
  });

  it("只剥开头一个，正文中间出现同名字符串不动", () => {
    const out = stripAutoRoutePrefix(`${AUTO_ROUTE_SLASH}\n\n讲讲 ${AUTO_ROUTE_SLASH} 是什么`);
    expect(out).toBe(`讲讲 ${AUTO_ROUTE_SLASH} 是什么`);
  });
});

describe("withAutoRoutePrefix", () => {
  it("关闭时原样返回", () => {
    expect(withAutoRoutePrefix("加个复选框", false)).toBe("加个复选框");
  });

  it("开启且是普通正文 → 加上路由头", () => {
    const out = withAutoRoutePrefix("加个复选框", true);
    expect(out.startsWith(`${AUTO_ROUTE_SLASH}\n\n`)).toBe(true);
    expect(out).toContain("加个复选框");
  });

  it("正文已以 slash 命令开头 → 不加（显式选择优先于自动路由）", () => {
    const explicit = "/superpowers-brainstorming\n\n想做个功能";
    expect(withAutoRoutePrefix(explicit, true)).toBe(explicit);
  });

  it("正文已是 /aib:go → 不重复加", () => {
    const already = `${AUTO_ROUTE_SLASH}\n\n改个显示`;
    expect(withAutoRoutePrefix(already, true)).toBe(already);
  });

  it("正文为空 → 不加孤立路由头（只带图片/附件的场景）", () => {
    expect(withAutoRoutePrefix("", true)).toBe("");
    expect(withAutoRoutePrefix("   \n ", true)).toBe("   \n ");
  });

  it("前导空白后才是 slash 命令 → 同样识别为显式选择", () => {
    const explicit = "  /gstack-review\n\n看下这个分支";
    expect(withAutoRoutePrefix(explicit, true)).toBe(explicit);
  });
});

describe("chip 分组：常驻 + 更多", () => {
  it("常驻 5 个，其余收进更多，且总数不变", () => {
    const primary = QUICK_SKILLS.filter((s) => s.primary);
    const overflow = QUICK_SKILLS.filter((s) => !s.primary);
    expect(primary).toHaveLength(5);
    expect(overflow.length).toBeGreaterThan(0);
    expect(primary.length + overflow.length).toBe(QUICK_SKILLS.length);
  });

  it("常驻项是高频五项", () => {
    const ids = QUICK_SKILLS.filter((s) => s.primary).map((s) => s.id);
    expect(new Set(ids)).toEqual(
      new Set(["brainstorm", "writing-plans", "debugging", "draw", "review"]),
    );
  });
});
