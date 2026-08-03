import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QuickSkillDialog } from "../components/new-task/QuickSkillDialog";
import { QUICK_SKILLS } from "../config/quickSkills";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

const brainstorm = QUICK_SKILLS.find((s) => s.id === "brainstorm")!;
const draw = QUICK_SKILLS.find((s) => s.id === "draw")!;

describe("QuickSkillDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("渲染所有字段标签", () => {
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("想解决的问题/想法 *")).toBeTruthy();
    expect(screen.getByText("约束条件")).toBeTruthy();
  });

  it("静态下拉字段默认选中推荐值", () => {
    render(<QuickSkillDialog skill={draw} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    // draw 的风格/比例/模型有 defaultValue，初始即填入对应输入框
    const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
    const vals = inputs.map((i) => i.value);
    expect(vals).toContain("写实");
    expect(vals).toContain("1:1");
    expect(vals).toContain("gpt-image-2");
  });

  it("点击取消触发 onClose", () => {
    const onClose = vi.fn();
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByText("取消"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("必填未填时填入按钮禁用，填后启用", () => {
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    const btn = screen.getByText("填入任务") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("想解决的问题/想法 *"), { target: { value: "做个工具" } });
    expect(btn.disabled).toBe(false);
  });

  it("填入回调收到含 slashName 的完整提示词", () => {
    const onSubmit = vi.fn();
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={onSubmit} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("想解决的问题/想法 *"), { target: { value: "做个工具" } });
    fireEvent.click(screen.getByText("填入任务"));
    const arg = onSubmit.mock.calls[0][0] as string;
    expect(arg).toContain("做个工具");
    expect(arg.trim().startsWith("/superpowers-brainstorming")).toBe(true);
  });

  // 智能路由开启时头部留给 /aib:go，dialog 只产出结构化正文；预览须与提交一致
  it("autoRoute 开启时预览与回调都不带 slashName", () => {
    const onSubmit = vi.fn();
    render(
      <QuickSkillDialog
        skill={brainstorm}
        projectPath="/p"
        autoRoute
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("想解决的问题/想法 *"), { target: { value: "做个工具" } });
    expect(screen.queryByText(/\/superpowers-brainstorming/)).toBeNull();
    fireEvent.click(screen.getByText("填入任务"));
    const arg = onSubmit.mock.calls[0][0] as string;
    expect(arg).toContain("做个工具");
    expect(arg.trim().startsWith("/")).toBe(false);
  });
});
