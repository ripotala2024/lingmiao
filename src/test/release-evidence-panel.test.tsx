import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReleaseEvidencePanel } from "../components/app-settings/ReleaseEvidencePanel";
const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

describe("release evidence", () => {
  it("inspects only the explicitly selected preview component and does not execute an update", async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ action: "update", channel: "preview", component: "cloudcli-server",
      currentVersion: "1.37.8.2", candidateVersion: "1.37.8.10", metadataPresent: true,
      runtime: "node", platform: "mac", arch: "arm64", nodeAbi: "127" });
    render(<ReleaseEvidencePanel />);
    fireEvent.change(screen.getByLabelText("environment.evidence.kind"), { target: { value: "plan" } });
    fireEvent.change(screen.getByLabelText("environment.evidence.channel"), { target: { value: "preview" } });
    fireEvent.change(screen.getByLabelText("environment.evidence.component"), { target: { value: "cloudcli-server" } });
    fireEvent.change(screen.getByLabelText("environment.evidence.payload"), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "environment.evidence.inspect" }));
    await screen.findByText("environment.evidence.liveUnverified");
    expect(invokeMock.mock.calls).toEqual([["inspect_cloudcli_release_plan",
      { payload: "{}", channel: "preview", component: "cloudcli-server" }]]);
    expect(screen.getByText("environment.evidence.blocked")).toBeTruthy();
  });

  it("does not render evidence on invalid host observation", async () => {
    invokeMock.mockReset();
    invokeMock.mockRejectedValue("invalid");
    render(<ReleaseEvidencePanel />);
    fireEvent.change(screen.getByLabelText("environment.evidence.payload"), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "environment.evidence.inspect" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByText("environment.evidence.result")).toBeNull();
  });
});
