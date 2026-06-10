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
});
