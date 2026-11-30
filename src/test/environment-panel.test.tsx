import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EnvironmentPanel } from "../components/app-settings/EnvironmentPanel";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

describe("EnvironmentPanel", () => {
  it("shows detected, missing and unverified independently without launching installers", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => Promise.resolve(["list_staged_cloudcli_bundles", "cloudcli_candidate_selections"].includes(command) ? [] :
      command === "cloudcli_candidate_smoke_available" ? false : {
      schemaVersion: 1, platform: "macos", architecture: "aarch64", generatedAt: new Date().toISOString(),
      components: [
        { id: "node", displayName: "Node.js", state: "detected", version: "22", source: "system",
          executablePath: "/bin/node", compatibility: "unverified" },
        { id: "cloudcli", displayName: "CloudCLI", state: "missing", version: null, source: "unknown",
          executablePath: null, compatibility: "unknown" },
      ],
    }));
    const navigate = vi.fn(), proceed = vi.fn();
    render(<EnvironmentPanel onNavigate={navigate} onContinue={proceed} />);
    await screen.findByText("Node.js");
    expect(screen.getByText("environment.unverified")).toBeTruthy();
    expect(screen.getByText("environment.missing")).toBeTruthy();
    expect(screen.getByText("environment.doctorNotRun")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "environment.openClaude" }));
    expect(navigate).toHaveBeenCalledWith("claude");
    fireEvent.click(screen.getByRole("button", { name: "environment.continue" }));
    expect(proceed).toHaveBeenCalledOnce();
    expect(invokeMock.mock.calls.map(([name]) => name).sort()).toEqual(["cloudcli_candidate_selections", "cloudcli_candidate_smoke_available", "list_staged_cloudcli_bundles", "probe_component_registry"]);
  });

  it("reports unsupported registry rather than claiming readiness", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => Promise.resolve(["list_staged_cloudcli_bundles", "cloudcli_candidate_selections"].includes(command) ? [] :
      command === "cloudcli_candidate_smoke_available" ? false : { schemaVersion: 99 }));
    render(<EnvironmentPanel />);
    await screen.findByText("environment.failed");
    expect(screen.queryByText("environment.compatible")).toBeNull();
  });
});
