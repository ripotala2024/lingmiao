import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { LingmiaoMarketplacePanel } from "../components/app-settings/LingmiaoMarketplacePanel";

describe("LingmiaoMarketplacePanel 状态", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [
            { name: "aib@lingmiaoai", installed: true, enabled: true, version: "2.4.16", lastUpdated: "", isDefault: true },
            { name: "codex@openai-codex", installed: false, enabled: false, version: "", lastUpdated: "", isDefault: true },
          ],
        });
      // refresh 命令返回成功结果
      if (cmd === "lingmiao_marketplace_refresh" || cmd === "lingmiao_plugin_refresh")
        return Promise.resolve({ ok: true, stderr: "" });
      return Promise.resolve(null);
    });
  });

  it("已启用插件显示禁用按钮，未安装插件显示安装按钮", async () => {
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("aib@lingmiaoai")).toBeTruthy());
    expect(screen.getByText("已启用")).toBeTruthy();
    expect(screen.getByText("禁用")).toBeTruthy();
    expect(screen.getByText("安装")).toBeTruthy();
  });

  it("claude-mem@thedotmack 已内置，市场列表中不展示", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [
            { name: "aib@lingmiaoai", installed: true, enabled: true, version: "2.4.16", lastUpdated: "", isDefault: true },
            { name: "claude-mem@thedotmack", installed: false, enabled: false, version: "", lastUpdated: "", isDefault: true },
          ],
        });
      return Promise.resolve(null);
    });
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("aib@lingmiaoai")).toBeTruthy());
    expect(screen.queryByText("claude-mem@thedotmack")).toBeNull();
  });

  it("市场行更新调 lingmiao_marketplace_refresh hard=false", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    const updateBtns = screen.getAllByText("更新");
    await userEvent.click(updateBtns[0]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("lingmiao_marketplace_refresh", { name: "lingmiaoai", hard: false }),
    );
  });

  it("插件硬重置经 confirm 后调 lingmiao_plugin_refresh hard=true", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("aib@lingmiaoai")).toBeTruthy());
    // 已安装插件 aib 行才有硬重置按钮
    const resetBtns = screen.getAllByText("硬重置");
    await userEvent.click(resetBtns[resetBtns.length - 1]); // 最后一个属插件行
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("lingmiao_plugin_refresh", { plugin: "aib@lingmiaoai", hard: true }),
    );
    confirmSpy.mockRestore();
  });

  it("市场更新成功后自动应用灵妙设置", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    const updateBtns = screen.getAllByText("更新");
    await userEvent.click(updateBtns[0]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("apply_lingmiao_claude_config_auto"),
    );
  });

  it("市场更新成功后校正 statusLine 到当前 aib 版本", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    await userEvent.click(screen.getAllByText("更新")[0]);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("repair_aib_statusline"));
  });

  it("凭证缺失导致跳过应用灵妙设置时，statusLine 仍要校正", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [],
        });
      if (cmd === "lingmiao_marketplace_refresh") return Promise.resolve({ ok: true, stderr: "" });
      // 凭证缺失 → auto 返回 false（已跳过）
      if (cmd === "apply_lingmiao_claude_config_auto") return Promise.resolve(false);
      if (cmd === "repair_aib_statusline")
        return Promise.resolve({ changed: true, pluginVersion: "2.4.41", command: "node x" });
      return Promise.resolve(null);
    });
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    await userEvent.click(screen.getAllByText("更新")[0]);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("repair_aib_statusline"));
    // 校正结果写进日志，用户能看到切到了哪个版本
    await waitFor(() => expect(screen.getByText(/状态栏已切到 aib 2\.4\.41/)).toBeTruthy());
  });

  it("statusLine 校正失败不打断流程、不弹错误 toast", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [],
        });
      if (cmd === "lingmiao_marketplace_refresh") return Promise.resolve({ ok: true, stderr: "" });
      if (cmd === "repair_aib_statusline") return Promise.reject("未找到 aib 插件缓存目录");
      return Promise.resolve(null);
    });
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    await userEvent.click(screen.getAllByText("更新")[0]);
    await waitFor(() => expect(screen.getByText(/状态栏版本校正失败/)).toBeTruthy());
  });

  it("市场更新失败时不应触发自动应用灵妙设置", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "lingmiao_plugin_status")
        return Promise.resolve({
          marketplaces: [{ name: "lingmiaoai", url: "https://cnb.cool/x.git" }],
          plugins: [],
        });
      if (cmd === "lingmiao_marketplace_refresh")
        return Promise.resolve({ ok: false, stderr: "boom" });
      return Promise.resolve(null);
    });
    render(<LingmiaoMarketplacePanel />);
    await waitFor(() => expect(screen.getByText("lingmiaoai")).toBeTruthy());
    const updateBtns = screen.getAllByText("更新");
    await userEvent.click(updateBtns[0]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("lingmiao_marketplace_refresh", { name: "lingmiaoai", hard: false }),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("apply_lingmiao_claude_config_auto");
    // 更新失败 = 版本没变，不该动 statusLine
    expect(invokeMock).not.toHaveBeenCalledWith("repair_aib_statusline");
  });
});
