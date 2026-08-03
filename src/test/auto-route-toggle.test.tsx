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
        "newTask.quickSkillMore": "更多",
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

describe("QuickSkillBar 常驻 + 更多", () => {
  const props = {
    projectPath: "/p",
    autoRoute: false,
    onPickPrompt: vi.fn(),
  };
  beforeEach(() => vi.clearAllMocks());

  it("chip 栏只平铺常驻项，非常驻项收进「更多」下拉", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    // 常驻项直接可见
    expect(screen.getByText("头脑风暴")).toBeTruthy();
    expect(screen.getByText("代码评审")).toBeTruthy();
    // 非常驻项默认不在文档里
    expect(screen.queryByText("深度搜索")).toBeNull();
    expect(screen.getByText("更多")).toBeTruthy();
  });

  it("展开「更多」后可见非常驻项", () => {
    render(<QuickSkillBar agent="claude" {...props} />);
    fireEvent.click(screen.getByText("更多"));
    expect(screen.getByText("深度搜索")).toBeTruthy();
    expect(screen.getByText("画技术图")).toBeTruthy();
  });

  it("codex 不渲染 chip 栏（技能是 claude 侧能力）", () => {
    const { container } = render(<QuickSkillBar agent="codex" {...props} />);
    expect(container.firstChild).toBeNull();
  });

  it("autoRoute 关闭时 chip 产出的提示词带自身 slashName", () => {
    const onPickPrompt = vi.fn();
    render(<QuickSkillBar agent="claude" {...props} onPickPrompt={onPickPrompt} />);
    fireEvent.click(screen.getByText("头脑风暴"));
    fireEvent.change(screen.getByLabelText("想解决的问题/想法 *"), {
      target: { value: "做个工具" },
    });
    fireEvent.click(screen.getByText("填入任务"));
    const arg = onPickPrompt.mock.calls[0][0] as string;
    expect(arg.trim().startsWith("/superpowers-brainstorming")).toBe(true);
  });

  it("autoRoute 开启时 chip 让出头部，只产出正文", () => {
    const onPickPrompt = vi.fn();
    render(<QuickSkillBar agent="claude" {...props} autoRoute onPickPrompt={onPickPrompt} />);
    fireEvent.click(screen.getByText("头脑风暴"));
    fireEvent.change(screen.getByLabelText("想解决的问题/想法 *"), {
      target: { value: "做个工具" },
    });
    fireEvent.click(screen.getByText("填入任务"));
    const arg = onPickPrompt.mock.calls[0][0] as string;
    expect(arg.trim().startsWith("/")).toBe(false);
    expect(arg).toContain("做个工具");
  });
});

describe("智能路由 slash 名与 aib 插件实际形态一致", () => {
  // skills.rs 按 `/{plugin}:{name}` 拼 slashName，aib 插件目录名为 aib、skill 名为 go
  it("AUTO_ROUTE_SLASH 是 /aib:go", () => {
    expect(AUTO_ROUTE_SLASH).toBe("/aib:go");
  });

  // go 的意图路由表覆盖了这些目标技能，chip 的 slashName 必须仍是合法 slash 命令，
  // 这样关闭智能路由时仍可直接命中
  it("每个 chip 的 slashName 都是合法 slash 命令", () => {
    for (const sk of QUICK_SKILLS) {
      expect(sk.slashName.startsWith("/"), `${sk.id}`).toBe(true);
      expect(sk.slashName.includes(" "), `${sk.id}`).toBe(false);
    }
  });
});
