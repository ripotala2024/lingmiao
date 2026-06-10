import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { SkillsPanel } from "../components/app-settings/SkillsPanel";
import { I18nProvider } from "../i18n";

describe("SkillsPanel 智能定位", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_skill_hub_config") return Promise.resolve(null);
      if (cmd === "detect_aib_skills_path")
        return Promise.resolve({
          path: "/x/aib/2.4.16/skills",
          pluginVersion: "2.4.16",
          exists: true,
          source: "installed_plugins.json",
        });
      return Promise.resolve(null);
    });
  });

  it("展示探测到的路径与版本", async () => {
    render(
      <I18nProvider>
        <SkillsPanel />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByText("/x/aib/2.4.16/skills")).toBeTruthy());
    expect(screen.getByText(/检测到 aib 技能目录（v2.4.16）/)).toBeTruthy();
    expect(screen.getByText("使用此目录")).toBeTruthy();
  });
});
