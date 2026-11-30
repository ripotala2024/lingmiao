import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RuntimeStagingPanel } from "../components/app-settings/RuntimeStagingPanel";
const invokeMock = vi.fn();
const dialogMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => dialogMock(...args) }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
describe("runtime staging", () => {
  it("changes only the selected candidate slot with exact expected revision and explicit approval", async () => {
    const row = { id:"c2", state:"staged-only", channel:"stable", version:"1.37.8.10", platform:"mac", arch:"arm64",
      nodeVersion:"v22.16.0", nodeAbi:"127", sourceCommit:"a".repeat(40), sha256:"b".repeat(64),
      bytes:42, stagedAt:"2026-11-30T00:00:00Z", prepared:{ state:"prepared-only", unpackedBytes:100,
        entries:5, preparedAt:"2026-11-30T00:00:00Z", node:{status:"abi-match"} } };
    let selected = false;
    invokeMock.mockReset();
    invokeMock.mockImplementation((name: string) => {
      if (name === "cloudcli_candidate_smoke_available") return Promise.resolve(true);
      if (name === "list_staged_cloudcli_bundles") return Promise.resolve([row]);
      if (name === "select_cloudcli_candidate") { selected = true; return Promise.resolve({}); }
      if (name === "cloudcli_candidate_selections") return Promise.resolve([{
        state:"selected-only", channel:"stable", operationId:selected?"op2":"op1", action:"select",
        current:selected?{id:row.id,sha256:row.sha256,version:row.version}:{id:"c1",sha256:"c".repeat(64),version:"1.37.8.2"},
        previous:selected?{id:"c1",sha256:"c".repeat(64),version:"1.37.8.2"}:null,
        selectedAt:row.stagedAt,
      }]);
      return Promise.reject("unexpected command");
    });
    render(<RuntimeStagingPanel />);
    const button = await screen.findByRole("button", { name:"runtime.selection.select" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("runtime.selection.confirm"));
    fireEvent.click(button);
    await screen.findByText("runtime.selection.current: 1.37.8.10");
    expect(invokeMock).toHaveBeenCalledWith("select_cloudcli_candidate", {
      id:"c2", expectedSha256:row.sha256, channel:"stable", expectedOperationId:"op1", approved:true,
    });
    expect(invokeMock.mock.calls.every(([name]) => ["list_staged_cloudcli_bundles", "cloudcli_candidate_smoke_available",
      "cloudcli_candidate_selections", "select_cloudcli_candidate"].includes(name))).toBe(true);
  });
  it("requires per-candidate execution consent and explicit platform support", async () => {
    const row = { id: "c1", state: "staged-only", channel: "stable", version: "1.37.8.10",
      platform: "mac", arch: "arm64", nodeVersion: "v22.16.0", nodeAbi: "127",
      sourceCommit: "a".repeat(40), sha256: "b".repeat(64), bytes: 42, stagedAt: "2026-11-30T00:00:00Z",
      prepared: { state: "prepared-only", unpackedBytes: 100, entries: 5,
        preparedAt: "2026-11-30T00:00:00Z", node: { status: "abi-match" } } };
    let tested = false;
    invokeMock.mockReset();
    invokeMock.mockImplementation((name: string) => {
      if (name === "cloudcli_candidate_smoke_available") return Promise.resolve(true);
      if (name === "cloudcli_candidate_selections") return Promise.resolve([]);
      if (name === "smoke_cloudcli_bundle") { tested = true; return Promise.resolve({}); }
      return Promise.resolve([tested ? { ...row, smoke: { result: "PASS", nativeModules: "PASS", health: "PASS",
        protectedApi: "PASS", cleanup: "PASS", observedAt: row.stagedAt, node: { status: "abi-match" } } } : row]);
    });
    render(<RuntimeStagingPanel />);
    const run = await screen.findByRole("button", { name: "runtime.smoke.run" });
    expect((run as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("runtime.smoke.confirm"));
    fireEvent.click(run);
    await screen.findByText("runtime.smoke.receipt: PASS");
    expect(invokeMock).toHaveBeenCalledWith("smoke_cloudcli_bundle", { id: "c1", expectedSha256: row.sha256, approved: true });
    expect(invokeMock.mock.calls.every(([name]) =>
      ["list_staged_cloudcli_bundles", "cloudcli_candidate_smoke_available", "cloudcli_candidate_selections", "smoke_cloudcli_bundle"].includes(name))).toBe(true);
  });
  it("prepares only the selected staged archive and shows the observed ABI", async () => {
    const row = { id: "c1", state: "staged-only", channel: "stable", version: "1.37.8.10",
      platform: "mac", arch: "arm64", nodeVersion: "v22.16.0", nodeAbi: "127", sourceCommit: "a".repeat(40),
      sha256: "b".repeat(64), bytes: 42, stagedAt: "2026-11-30T00:00:00Z" };
    let prepared = false;
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => {
      if (command === "cloudcli_candidate_selections") return Promise.resolve([]);
      if (command === "prepare_cloudcli_bundle") { prepared = true; return Promise.resolve({}); }
      return Promise.resolve([prepared ? { ...row, prepared: { state: "prepared-only", unpackedBytes: 100,
        entries: 5, preparedAt: row.stagedAt, node: { status: "abi-match", version: "v22.16.0", abi: "127" } } } : row]);
    });
    render(<RuntimeStagingPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "runtime.staging.prepare" }));
    await screen.findByText("runtime.staging.nodeStatus: runtime.staging.node.abi-match");
    expect(invokeMock).toHaveBeenCalledWith("prepare_cloudcli_bundle", { id: "c1", expectedSha256: row.sha256 });
    expect(invokeMock.mock.calls.every(([name]) => ["list_staged_cloudcli_bundles", "prepare_cloudcli_bundle", "cloudcli_candidate_smoke_available", "cloudcli_candidate_selections"].includes(name))).toBe(true);
  });
  it("requires independent expected identity and confirmation; never activates a candidate", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) => Promise.resolve(["list_staged_cloudcli_bundles", "cloudcli_candidate_selections"].includes(command) ? [] : {}));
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
    expect(invokeMock.mock.calls.every(([name]) => ["list_staged_cloudcli_bundles", "stage_cloudcli_bundle", "cloudcli_candidate_smoke_available", "cloudcli_candidate_selections"].includes(name))).toBe(true);
  });
});
