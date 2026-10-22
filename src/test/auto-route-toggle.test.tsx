import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AutoRouteToggle } from "../components/new-task/AutoRouteToggle";
import { QuickSkillBar } from "../components/new-task/QuickSkillBar";
import { QUICK_SKILLS, AUTO_ROUTE_SLASH } from "../config/quickSkills";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("../i18n", () => ({
  useI18n: () => ({
    t: (k: string) =>
      ({
        "newTask.autoRoute": "智能路由",
        "newTask.autoRouteHint": "hint",
      })[k] ?? k,
  }),
}));

describe("AutoRouteToggle", () => {
  it("以 checkbox 语义暴露状态，便于键盘与读屏访问", () => {
    render(<AutoRouteToggle checked onToggle={vi.fn()} />);
    const box = screen.getByRole("checkbox");
    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(box.getAttribute("aria-label")).toBe("智能路由");
  });

  it("选中态由 data-checked 表达（hover 配色靠 CSS 选择器，不用内联 style）", () => {
    const { rerender } = render(<AutoRouteToggle checked={false} onToggle={vi.fn()} />);
    expect(screen.getByRole("checkbox").getAttribute("data-checked")).toBe("false");
    rerender(<AutoRouteToggle checked onToggle={vi.fn()} />);
    expect(screen.getByRole("checkbox").getAttribute("data-checked")).toBe("true");
  });

  it("点击回传取反后的值", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<AutoRouteToggle checked onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onToggle).toHaveBeenLastCalledWith(false);

    rerender(<AutoRouteToggle checked={false} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onToggle).toHaveBeenLastCalledWith(true);
  });
});

describe("QuickSkillBar 全量平铺", () => {
  const props = {
    onApplyTemplate: vi.fn(),
  };
  beforeEach(() => vi.clearAllMocks());

  // 不再分「常驻 / 更多」：全部 chip 一次平铺，窄窗口靠 flex-wrap 折行
  it("全部技能都平铺可见，没有「更多」收纳入口", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    for (const sk of QUICK_SKILLS) {
      expect(screen.getByText(sk.label), sk.id).toBeTruthy();
    }
    expect(screen.queryByText("更多")).toBeNull();
  });

  it("原先收在「更多」里的技能现在可直接点击填模板", () => {
    const onApplyTemplate = vi.fn();
    render(<QuickSkillBar agent="claude" {...props} onApplyTemplate={onApplyTemplate} />);
    fireEvent.click(screen.getByText("深度搜索"));
    const [head, body] = onApplyTemplate.mock.calls[0] as [string, string];
    expect(head).toBe("/aib:aib-deep-search");
    expect(body).toContain("搜索主题：");
  });

  it("codex 不渲染 chip 栏（技能是 claude 侧能力）", () => {
    const { container } = render(<QuickSkillBar agent="codex" {...props} />);
    expect(container.firstChild).toBeNull();
  });

  // 点 chip 不再弹二次框，直接把技能名 + 模板写进编辑区
  it("chip 回传自身 slashName 与模板正文", () => {
    const onApplyTemplate = vi.fn();
    render(<QuickSkillBar agent="claude" {...props} onApplyTemplate={onApplyTemplate} />);
    fireEvent.click(screen.getByText("头脑风暴"));
    const [slashName, body] = onApplyTemplate.mock.calls[0] as [string, string];
    expect(slashName).toBe("/aib:superpowers-brainstorming");
    expect(body).toContain("想解决的问题/想法：");
  });

  // 回归：此前智能路由开启时 chip 让出 slash 头，于是输入区头部仍是 `/aib:go`,
  // 用户看不出自己选了哪个技能。点 chip 是显式选择，必须给出真实技能名。
  it("无论智能路由开关如何，chip 都给出真实技能名（不让位给 /aib:go）", () => {
    const onApplyTemplate = vi.fn();
    render(<QuickSkillBar agent="claude" {...props} onApplyTemplate={onApplyTemplate} />);
    fireEvent.click(screen.getByText("写计划"));
    const [slashName] = onApplyTemplate.mock.calls[0] as [string, string];
    expect(slashName).toBe("/aib:superpowers-writing-plans");
    expect(slashName).not.toBe(AUTO_ROUTE_SLASH);
  });

  it("点 chip 不再出现二次确认弹窗（没有「填入任务」按钮）", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    fireEvent.click(screen.getByText("绘图"));
    expect(screen.queryByText("填入任务")).toBeNull();
  });

  it("悬停 chip 弹出填法气泡，列出字段与候选值", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    fireEvent.mouseEnter(screen.getByText("绘图"));
    expect(screen.getByText("/aib:draw")).toBeTruthy();
    expect(screen.getByText(/可选 写实 \/ 动漫/)).toBeTruthy();
  });

  it("移出 chip 后气泡收起", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    const chip = screen.getByText("绘图");
    fireEvent.mouseEnter(chip);
    expect(screen.queryByText("/aib:draw")).toBeTruthy();
    fireEvent.mouseLeave(chip);
    expect(screen.queryByText("/aib:draw")).toBeNull();
  });
});

describe("智能路由 slash 名与 aib 插件实际形态一致", () => {
  // skills.rs 按 `/{plugin}:{name}` 拼 slashName，aib 插件目录名为 aib、skill 名为 go
  it("AUTO_ROUTE_SLASH 是 /aib:go", () => {
    expect(AUTO_ROUTE_SLASH).toBe("/aib:go");
  });

  // go 的意图路由表覆盖了这些目标技能，chip 的 slashName 必须仍是合法 slash 命令，
  // 这样关闭智能路由时仍可直接命中
  //
  // 回归：此前只校验「以 / 开头、不含空格」，漏掉了 `aib:` 插件前缀——
  // `/superpowers-brainstorming` 过了测试却匹配不到任何技能，点了没反应。
  it("每个 chip 的 slashName 都带 aib: 插件前缀", () => {
    for (const sk of QUICK_SKILLS) {
      expect(sk.slashName, `${sk.id}`).toMatch(/^\/aib:[a-z0-9-]+$/);
    }
  });
});
