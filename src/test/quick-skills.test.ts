import { describe, it, expect } from "vitest";
import {
  QUICK_SKILLS,
  buildSkillTemplate,
  splitSkillHead,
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

  it("带候选值的字段都配了推荐默认值，且默认值在候选里", () => {
    for (const s of QUICK_SKILLS) {
      for (const f of s.fields) {
        if (f.options && f.options.length > 0) {
          expect(f.defaultValue, `${s.id}.${f.label} 缺少 defaultValue`).toBeTruthy();
          expect(f.options).toContain(f.defaultValue);
        }
      }
    }
  });

  it("必填字段不预填默认值（预填会让人以为已填好直接发出去）", () => {
    for (const s of QUICK_SKILLS) {
      for (const f of s.fields) {
        if (f.required && f.label !== "对比基础分支") {
          expect(f.defaultValue, `${s.id}.${f.label}`).toBeUndefined();
        }
      }
    }
  });
});

// 模板直接落进编辑区，用户就地补内容——不再经过二次表单
describe("buildSkillTemplate", () => {
  const draw = QUICK_SKILLS.find((s) => s.id === "draw")!;

  it("一行一个字段，标签在前冒号在后", () => {
    const lines = buildSkillTemplate(draw).split("\n");
    expect(lines).toHaveLength(draw.fields.length);
    expect(lines[0]).toBe("画面描述：");
  });

  it("有默认值的字段预填上默认值，省掉一次输入", () => {
    const tpl = buildSkillTemplate(draw);
    expect(tpl).toContain("风格：写实");
    expect(tpl).toContain("尺寸比例：1:1");
  });

  it("每个技能的模板都非空且覆盖全部字段标签", () => {
    for (const s of QUICK_SKILLS) {
      const tpl = buildSkillTemplate(s);
      expect(tpl.trim(), s.id).not.toBe("");
      for (const f of s.fields) expect(tpl, `${s.id}.${f.label}`).toContain(f.label);
    }
  });
});

// 优化提示词只能改正文，slash 头要原样留住，否则命令会被模型改写掉
describe("splitSkillHead", () => {
  it("独占一行的 slash 头被拆出来", () => {
    expect(splitSkillHead("/draw\n\n画面描述：橘猫")).toEqual({
      head: "/draw",
      body: "画面描述：橘猫",
    });
  });

  it("无 slash 头时 head 为空、body 保留全文", () => {
    expect(splitSkillHead("画面描述：橘猫")).toEqual({ head: "", body: "画面描述：橘猫" });
  });

  it("首行是 `/draw 橘猫` 混排时整体算正文，不腰斩用户的一行提示词", () => {
    expect(splitSkillHead("/draw 橘猫")).toEqual({ head: "", body: "/draw 橘猫" });
  });

  it("只有 slash 头没正文 → body 为空", () => {
    expect(splitSkillHead("/gstack-review")).toEqual({ head: "/gstack-review", body: "" });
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
    expect(stripAutoRoutePrefix("/aib:superpowers-brainstorming\n\n想法")).toBe(
      "/aib:superpowers-brainstorming\n\n想法",
    );
  });

  // 技能头与路由头同以 `/aib:` 开头，裸 startsWith 会把 `/aib:go-deep` 腰斩成 `-deep`
  it("只认完整的 /aib:go 一段，同前缀的技能名不被腰斩", () => {
    expect(stripAutoRoutePrefix("/aib:go-deep\n\n正文")).toBe("/aib:go-deep\n\n正文");
    expect(stripAutoRoutePrefix("/aib:gostack\n\n正文")).toBe("/aib:gostack\n\n正文");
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

// chip 栏全量平铺（窄窗口靠 CSS flex-wrap 折行），配置侧不再有分组字段
describe("chip 不再分组", () => {
  it("配置里没有残留的 primary 分组字段", () => {
    for (const s of QUICK_SKILLS) {
      expect(s, s.id).not.toHaveProperty("primary");
    }
  });

  it("每个 chip 都有图标名与中文标签（平铺后全部直接可见，缺一个就会露出来）", () => {
    for (const s of QUICK_SKILLS) {
      expect(s.icon.trim(), s.id).not.toBe("");
      expect(s.label.trim(), s.id).not.toBe("");
    }
  });
});
