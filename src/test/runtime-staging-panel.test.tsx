import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RuntimeStagingPanel } from "../components/app-settings/RuntimeStagingPanel";
const invokeMock = vi.fn();
const dialogMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => dialogMock(...args) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
describe("runtime staging", () => {
  it("prepares only the selected staged archive and shows the observed ABI", async () => {
    const row = { id: "c1", state: "staged-only", channel: "stable", version: "1.37.8.10",
      platform: "mac", arch: "arm64", nodeVersion: "v22.16.0", nodeAbi: "127", sourceCommit: "a".repeat(40),
      sha256: "b".repeat(64), bytes: 42, stagedAt: "2026-11-30T00:00:00Z" };
    let prepared = false;
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => {
      if (command === "prepare_cloudcli_bundle") { prepared = true; return Promise.resolve({}); }
      return Promise.resolve([prepared ? { ...row, prepared: { state: "prepared-only", unpackedBytes: 100,
        entries: 5, preparedAt: row.stagedAt, node: { status: "abi-match", version: "v22.16.0", abi: "127" } } } : row]);
    });
    render(<RuntimeStagingPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "runtime.staging.prepare" }));
    await screen.findByText("runtime.staging.node.abi-match");
    expect(invokeMock).toHaveBeenCalledWith("prepare_cloudcli_bundle", { id: "c1", expectedSha256: row.sha256 });
    expect(invokeMock.mock.calls.every(([name]) => ["list_staged_cloudcli_bundles", "prepare_cloudcli_bundle"].includes(name))).toBe(true);
  });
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
