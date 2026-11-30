import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RuntimeStagingPanel } from "../components/app-settings/RuntimeStagingPanel";
const invokeMock = vi.fn();
const dialogMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => dialogMock(...args) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
describe("runtime staging", () => {
  it("requires independent expected identity and confirmation; never activates a candidate", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => Promise.resolve(command === "list_staged_cloudcli_bundles" ? [] : {}));
    dialogMock.mockResolvedValue("/tmp/cloudcli.tar.gz");
    render(<RuntimeStagingPanel />);
    const stage = screen.getByRole("button", { name: "runtime.staging.stage" });
    expect((stage as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "runtime.staging.choose" }));
    await screen.findByText("/tmp/cloudcli.tar.gz");
    fireEvent.change(screen.getByLabelText("runtime.staging.version"), { target: { value: "1.37.8.10" } });
    fireEvent.change(screen.getByLabelText("runtime.staging.revision"), { target: { value: "a".repeat(40) } });
    fireEvent.change(screen.getByLabelText("runtime.staging.digest"), { target: { value: "b".repeat(64) } });
    expect((stage as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(stage);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("stage_cloudcli_bundle", { request: {
      archivePath: "/tmp/cloudcli.tar.gz", expectedVersion: "1.37.8.10", expectedRevision: "a".repeat(40),
      expectedSha256: "b".repeat(64), channel: "stable",
    }}));
    expect(invokeMock.mock.calls.every(([name]) => ["list_staged_cloudcli_bundles", "stage_cloudcli_bundle"].includes(name))).toBe(true);
  });
});
