import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { visibleAgents } from "../components/new-task/AgentPermSelector";
import { visibleNavItems } from "../components/AppSettingsDialog";
import { RightToolbar } from "../components/RightToolbar";
import { HAPPY_ENABLED } from "../featureFlags";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

describe("happy 下线开关", () => {
  it("开关默认关闭", () => {
    expect(HAPPY_ENABLED).toBe(false);
  });

  it("开关关闭时 happy 不在可选 agent 里（即使已安装）", () => {
    expect(visibleAgents(true, false)).toEqual(["claude", "codex"]);
  });

  it("开关开启且 happy 可用时恢复三项", () => {
    expect(visibleAgents(true, true)).toEqual(["claude", "codex", "happy"]);
  });

  it("开关开启但 happy 未安装时仍然隐藏", () => {
    expect(visibleAgents(false, true)).toEqual(["claude", "codex"]);
  });

  it("开关关闭时设置导航无 happy 项", () => {
    expect(visibleNavItems(false).map((i) => i.key)).not.toContain("happy");
  });

  it("开关开启时设置导航恢复 happy 项", () => {
    expect(visibleNavItems(true).map((i) => i.key)).toContain("happy");
  });

  it("开关关闭时右栏工具栏无 Happy 会话按钮", () => {
    render(
      <RightToolbar
        activePanel={null}
        activeTool={null}
        onToggle={() => {}}
        onToggleTool={() => {}}
        terminalActive={false}
        onToggleTerminal={() => {}}
        onOpenSearch={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.queryByTitle("toolbar.happySessions")).toBeNull();
    expect(screen.getByTitle("toolbar.gitChanges")).toBeTruthy();
  });
});
