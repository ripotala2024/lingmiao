import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AgentPathSection } from "../components/app-settings/AgentPathSection";
import { OPEN_AGENT_UPGRADE_EVENT } from "../components/app-settings/types";
import { ShellReceiverHarness } from "./shellReceiverHarness";

/**
 * claude / codex 的「升级到 x.y.z」按钮：命令要在内嵌终端里跑，没有项目在前台时跑不了
 * （见 `shellCommandEvent.ts`）。这是最常走的那条路径，缺陷 A 在这里同样命中。
 */

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return {
    ...actual,
    useI18n: () => ({
      t: (k: string, p?: Record<string, string | number>) =>
        p ? `${k} ${Object.values(p).join(" ")}` : k,
    }),
  };
});

/** 本地 0.140.0 对 npm 0.144.4 → 有更新，升级按钮出现。 */
function wire() {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "load_app_settings":
        return Promise.resolve({ codex_path: "/usr/local/bin/codex" });
      case "detect_agent_versions_for_settings":
        return Promise.resolve({ codex_version: "0.140.0" });
      case "fetch_latest_agent_version":
        return Promise.resolve("0.144.4");
      default:
        return Promise.resolve();
    }
  });
}

const UPGRADE_LABEL = /appSettings\.upgradeToVersion/;

async function upgradeButton() {
  return waitFor(() => screen.getByText(UPGRADE_LABEL).closest("button")!);
}

describe("agent 升级按钮对「有没有项目在前台」的处理", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    wire();
  });

  it("没有项目在前台时禁用并给出可见原因", async () => {
    const spy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
    render(<AgentPathSection agentKey="codex" />);

    const btn = await upgradeButton();
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("shellCommand.needsOpenProject");
    // 禁用按钮的 title 多数浏览器不触发，原因必须另有一行可见文案
    expect(screen.getByText("shellCommand.needsOpenProject")).toBeTruthy();

    fireEvent.click(btn);
    expect(spy).not.toHaveBeenCalled();
    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, spy);
  });

  it("有项目在前台时可点，命令送达该项目", async () => {
    const received: string[] = [];
    render(
      <ShellReceiverHarness onCommand={(c) => received.push(c)}>
        <AgentPathSection agentKey="codex" />
      </ShellReceiverHarness>,
    );

    const btn = await upgradeButton();
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText("shellCommand.needsOpenProject")).toBeNull();

    fireEvent.click(btn);
    expect(received).toEqual(["npm install -g @openai/codex@latest"]);
  });
});
