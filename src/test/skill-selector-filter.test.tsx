import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { SkillSelector } from "../components/new-task/SkillSelector";
import type { ClaudeSkillInfo } from "../types";

const skills: ClaudeSkillInfo[] = [
  {
    name: "happy-control",
    slashName: "/aib:happy-control",
    description: "happy 双向会话总控",
    source: "plugin",
  },
  {
    name: "happy-relocate-session",
    slashName: "/happy-relocate-session",
    description: "修复 happy CLI 会话索引",
    source: "user",
  },
];

function open() {
  render(<SkillSelector skills={skills} onPick={vi.fn()} />);
  fireEvent.click(screen.getByTitle("插入技能引用"));
}

describe("SkillSelector 搜索", () => {
  it("用户键入带前导 / 的查询时，plugin 命名空间技能也应命中", () => {
    open();
    const input = screen.getByPlaceholderText("搜索技能...");
    // 用户习惯性敲 "/ha"，前导 / 不应阻断对 /aib:happy-control 的匹配
    fireEvent.change(input, { target: { value: "/ha" } });

    expect(screen.getByText("/aib:happy-control")).toBeTruthy();
    expect(screen.getByText("/happy-relocate-session")).toBeTruthy();
  });

  it("不带前导 / 的查询仍按名称子串匹配", () => {
    open();
    const input = screen.getByPlaceholderText("搜索技能...");
    fireEvent.change(input, { target: { value: "happy-control" } });

    expect(screen.getByText("/aib:happy-control")).toBeTruthy();
    expect(screen.queryByText("/happy-relocate-session")).toBeNull();
  });
});
