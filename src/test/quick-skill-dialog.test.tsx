import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QuickSkillDialog } from "../components/new-task/QuickSkillDialog";
import { QUICK_SKILLS } from "../config/quickSkills";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

const brainstorm = QUICK_SKILLS.find((s) => s.id === "brainstorm")!;

describe("QuickSkillDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("渲染所有字段标签", () => {
    render(<QuickSkillDialog skill={brainstorm} projectPath="/p" onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("想解决的问题/想法 *")).toBeTruthy();
    expect(screen.getByText("约束条件")).toBeTruthy();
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
    expect(arg.trim().endsWith("/superpowers-brainstorming")).toBe(true);
  });
});
