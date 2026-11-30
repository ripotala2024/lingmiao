import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

  it("设置导航不再暴露旧维护入口", () => {
    const keys = visibleNavItems().map((i) => i.key);
    expect(keys).not.toContain("happy");
    expect(keys).not.toContain("hooks");
    expect(keys).not.toContain("skills");
    expect(keys).not.toContain("lingmiao-init");
    expect(keys).not.toContain("lingmiao-market");
    expect(keys).not.toContain("lingmiao-settings");
    expect(keys).toContain("environment");
    expect(keys).toContain("cloudcli");
    expect(keys).toContain("claude");
    expect(keys).toContain("codex");
  });

  it("CloudCLI 模式右栏不调用本机文件、Git 或搜索入口", () => {
    const onToggle = vi.fn(), onOpenSearch = vi.fn(), onToggleTerminal = vi.fn(), onOpenCloudTool = vi.fn();
    render(<RightToolbar activePanel="cloudcli" onToggle={onToggle}
      terminalActive={false} onToggleTerminal={onToggleTerminal} onOpenCloudTool={onOpenCloudTool}
      onOpenSearch={onOpenSearch} onOpenSettings={() => {}} visible />);
    fireEvent.click(screen.getByTitle("cloudcli.workspace.filesTool"));
    fireEvent.click(screen.getByTitle("cloudcli.workspace.gitTool"));
    fireEvent.click(screen.getByTitle("cloudcli.workspace.filesSearchTool"));
    fireEvent.click(screen.getByTitle("cloudcli.workspace.shellTool"));
    expect(onOpenCloudTool.mock.calls).toEqual([["files"], ["git"], ["files"], ["shell"]]);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onOpenSearch).not.toHaveBeenCalled();
    expect(screen.queryByTitle("toolbar.gitHistory")).toBeNull();
    fireEvent.click(screen.getByTitle("cloudcli.workspace.localTerminal"));
    expect(onToggleTerminal).toHaveBeenCalledOnce();
  });

  it("右栏只保留项目文件、Git、终端和 CloudCLI 入口", () => {
    const onToggle = vi.fn();
    render(
      <RightToolbar
        activePanel={null}
        onToggle={onToggle}
        terminalActive={false}
        onToggleTerminal={() => {}}
        onOpenSearch={() => {}}
        onOpenSettings={() => {}}
        visible
      />,
    );
    expect(screen.queryByTitle("toolbar.happySessions")).toBeNull();
    expect(screen.queryByTitle("toolbar.runScripts")).toBeNull();
    expect(screen.queryByTitle("toolbar.skillStore")).toBeNull();
    expect(screen.getByTitle("toolbar.gitChanges")).toBeTruthy();
    fireEvent.click(screen.getByTitle("toolbar.cloudcliWorkspace"));
    expect(onToggle).toHaveBeenCalledWith("cloudcli");
    expect(screen.getByTitle("terminal.title")).toBeTruthy();
  });
});
