import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { visibleAgents } from "../components/new-task/AgentPermSelector";
import { visibleNavItems } from "../components/AppSettingsDialog";
import { RightToolbar } from "../components/RightToolbar";
import { HAPPY_ENABLED } from "../featureFlags";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
// 右栏现在挂着 CloudCLI 入口，它会自行探测服务/认证状态（CloudCliLaunchButton）。
// 这里只关心 happy 按钮的显隐，所以给探测一个最小的降级返回。
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.reject(new Error("no backend")) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../components/Toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));

// 断言一律与 HAPPY_ENABLED 联动，不把「当前是关闭态」本身锁进测试——
// 否则恢复开关的那个 PR 会在 CI 里红，而「改一个常量即恢复」是本功能的核心承诺。
describe("happy 下线开关", () => {
  it("可选 agent 里是否有 happy 跟随开关（happy 已安装时）", () => {
    expect(visibleAgents(true).includes("happy")).toBe(HAPPY_ENABLED);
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

  it("右栏工具栏的 Happy 会话按钮跟随开关，其他按钮不受影响", () => {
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
        visible
      />,
    );
    expect(screen.queryByTitle("toolbar.happySessions") !== null).toBe(HAPPY_ENABLED);
    expect(screen.getByTitle("toolbar.gitChanges")).toBeTruthy();
    expect(screen.getByTitle("toolbar.runScripts")).toBeTruthy();
  });
});
