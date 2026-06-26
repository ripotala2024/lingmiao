import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ComboBox } from "../components/new-task/ComboBox";

describe("ComboBox", () => {
  it("聚焦后展示预置选项", () => {
    render(<ComboBox value="" options={["写实", "动漫"]} onChange={vi.fn()} />);
    fireEvent.focus(screen.getByRole("textbox"));
    expect(screen.getByText("写实")).toBeTruthy();
    expect(screen.getByText("动漫")).toBeTruthy();
  });

  it("点选选项回填值", () => {
    const onChange = vi.fn();
    render(<ComboBox value="" options={["写实", "动漫"]} onChange={onChange} />);
    fireEvent.focus(screen.getByRole("textbox"));
    fireEvent.mouseDown(screen.getByText("动漫"));
    expect(onChange).toHaveBeenCalledWith("动漫");
  });

  it("自由输入非候选值照常上报，不被清除", () => {
    const onChange = vi.fn();
    render(<ComboBox value="" options={["写实"]} onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "蒸汽朋克" } });
    expect(onChange).toHaveBeenCalledWith("蒸汽朋克");
  });
});
