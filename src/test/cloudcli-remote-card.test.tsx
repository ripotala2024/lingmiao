import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RemoteCard } from "../components/app-settings/cloudcli/RemoteCard";
import type { CloudCliRemote } from "../components/app-settings/cloudcli/remoteState";

vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const R1: CloudCliRemote = {
  id: "r1",
  name: "box",
  baseUrl: "https://box.example.com",
  username: "me",
};

/** 探测挂起不 resolve：用来观察「探测中」这个中间态。 */
const PENDING = new Promise(() => {});

const HEALTH_ONLINE = { reachable: true, version: "1.37.5", installMode: "npm" };

function mockBackend({
  remotes = [R1],
  health = { reachable: true, version: "1.37.5", installMode: "npm" } as unknown,
}: { remotes?: CloudCliRemote[]; health?: unknown } = {}) {
  invoke.mockImplementation((cmd: string) => {
    switch (cmd) {
      case "cloudcli_list_remotes":
        return Promise.resolve(remotes);
      case "cloudcli_remote_health":
        return health === PENDING ? PENDING : Promise.resolve(health);
      default:
        return Promise.resolve(undefined);
    }
  });
}

beforeEach(() => {
  invoke.mockReset();
});

describe("远程服务器卡片", () => {
  it("says why install, update, start and reset are unavailable for remote entries", async () => {
    // §5.4：不能做的动作要「禁用并说明原因，而不是隐藏」——隐藏会让用户以为功能
    // 缺失。但我们也不渲染四个灰按钮：四个点不动的按钮比一句话更让人困惑，
    // 而且会把远程卡片撑到和本机面板一样长。所以判据是「那句说明在」。
    mockBackend();
    render(<RemoteCard busy={false} />);
    expect(await screen.findByText("cloudcli.remote.localOnlyActions")).toBeTruthy();
  });

  it("shows probing first and then the probe result", async () => {
    // 探测是异步的。先 offline 再跳 online 会让指示器失去可信度，所以
    // 「还没探完」必须有自己的状态，不能复用 offline。
    mockBackend({ health: PENDING });
    render(<RemoteCard busy={false} />);
    expect(await screen.findByText("cloudcli.remote.probing")).toBeTruthy();
    expect(screen.queryByText("cloudcli.remote.offline")).toBeNull();
  });

  it("marks an unreachable entry offline without erroring the whole card", async () => {
    // Review Focus 5：远程机关机是常态。整张卡片变错误态会把别的条目一起藏掉。
    mockBackend({
      remotes: [R1, { ...R1, id: "r2", name: "vps" }],
      health: { reachable: false, version: null, installMode: null },
    });
    render(<RemoteCard busy={false} />);
    await waitFor(() => {
      expect(screen.getAllByText("cloudcli.remote.offline").length).toBe(2);
    });
    expect(screen.getByText("box")).toBeTruthy();
    expect(screen.getByText("vps")).toBeTruthy();
  });

  it("keeps an offline entry unopenable and says why", async () => {
    mockBackend({ health: { reachable: false, version: null, installMode: null } });
    render(<RemoteCard busy={false} />);
    const open = await screen.findByRole("button", { name: "cloudcli.remote.open" });
    expect(open).toBeDisabled();
    fireEvent.click(open);
    expect(invoke).not.toHaveBeenCalledWith("cloudcli_open_window", expect.anything());
  });

  it("closes the window of an entry it deletes", async () => {
    // Review Focus 6：窗口里是一个持有 token 的 webview，而它的凭据刚被删掉。
    // 不关窗口的话用户以为撤销了访问而那个页面还活着。
    mockBackend();
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.delete" }));
    // 删除要二次确认——删掉就要重新输密码。
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.confirmDelete" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("cloudcli_delete_remote", { id: "r1" });
    });
    expect(invoke).toHaveBeenCalledWith("cloudcli_close_window", { target: "r1" });
  });

  it("opens an entry with its own target rather than the local one", async () => {
    // target 是可选参数（Task 3），所以漏传不会报错——会静默打开本机。
    mockBackend();
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.open" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("cloudcli_open_window", { target: "r1" });
    });
  });

  it("refuses to submit a draft the pure check rejects, without calling the backend", async () => {
    // 前端校验的意义是「在用户还看着表单时说清哪里不对」。它放过的话后端会拒，
    // 但那时的报错没有字段指向。
    mockBackend({ remotes: [] });
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.add" }));
    fireEvent.change(screen.getByLabelText("cloudcli.remote.name"), {
      target: { value: "box" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.remote.baseUrl"), {
      target: { value: "box.example.com" }, // 无 scheme
    });
    fireEvent.change(screen.getByLabelText("cloudcli.remote.username"), {
      target: { value: "me" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.remote.password"), {
      target: { value: "pw" },
    });
    expect(screen.getByText("cloudcli.remote.badAddress")).toBeTruthy();
    expect(screen.getByRole("button", { name: "cloudcli.remote.save" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("cloudcli_save_remote", expect.anything());
  });

  it("gives an empty list a way in rather than an empty table", async () => {
    mockBackend({ remotes: [] });
    render(<RemoteCard busy={false} />);
    expect(await screen.findByText("cloudcli.remote.empty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "cloudcli.remote.add" })).toBeTruthy();
  });

  it("survives a backend that answers the list with nothing", async () => {
    // 这张卡片挂在整个 CloudCLI 面板里。列表不是数组时（命令没注册、IPC 形状变了）
    // 一个 `list.map` 的 TypeError 会被 ErrorBoundary 捕获成整页空白——用户丢掉的是
    // node / 安装 / 服务 / 账号四张卡片，而根因只是远程列表读不到。
    invoke.mockImplementation((cmd: string) =>
      cmd === "cloudcli_list_remotes" ? Promise.resolve(undefined) : Promise.resolve(undefined),
    );
    render(<RemoteCard busy={false} />);
    expect(await screen.findByText("cloudcli.remote.empty")).toBeTruthy();
  });

  it("reseeds the form when switching from one entry to another", async () => {
    // RemoteForm 用 useState(entry?.name ?? "") 播种草稿，那只在挂载时跑一次。
    // 不给 <RemoteForm> 一个随条目变化的 key，换条目编辑时表单仍显示上一条的值——
    // 而提交带的是**新条目的 id**。后果是 r2 被 r1 的名字/地址/用户名整体覆盖：
    // 两行指向同一台机器，用户的第二台服务器登记被销毁。
    //
    // 更糟的是空密码走「沿用原密码」分支，于是 r2 保留自己的密码却穿着 r1 的
    // 地址和用户名——一组用户从没输入过的凭据配对，打开时 401 而卡片仍说它没问题。
    mockBackend({ remotes: [R1, { ...R1, id: "r2", name: "vps", baseUrl: "http://10.0.0.9:3001" }] });
    render(<RemoteCard busy={false} />);
    const edits = await screen.findAllByRole("button", { name: "cloudcli.remote.edit" });
    fireEvent.click(edits[0]);
    expect((screen.getByLabelText("cloudcli.remote.name") as HTMLInputElement).value).toBe("box");
    // 不点取消，直接换编辑第二条——用户完全会这么做。
    fireEvent.click(screen.getAllByRole("button", { name: "cloudcli.remote.edit" })[1]);
    expect((screen.getByLabelText("cloudcli.remote.name") as HTMLInputElement).value).toBe("vps");
    expect((screen.getByLabelText("cloudcli.remote.baseUrl") as HTMLInputElement).value).toBe(
      "http://10.0.0.9:3001",
    );
  });

  it("says why an open failed instead of doing nothing visible", async () => {
    // 后端为这条路径专门产出了 i18n key（webview.rs 把 launch_token_for 的错误
    // 原样冒泡，auth.rs 把它分类成 badCredentials / unreachable）。丢掉那个字符串
    // 的后果是：用户点一台「在线」机器的打开，密码是错的 —— 没有窗口、没有提示、
    // 状态行还写着在线。整个界面与「点了什么都没发生」无法区分。
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "cloudcli_list_remotes") return Promise.resolve([R1]);
      if (cmd === "cloudcli_remote_health") return Promise.resolve(HEALTH_ONLINE);
      if (cmd === "cloudcli_open_window")
        return Promise.reject("cloudcli.login.badCredentials");
      return Promise.resolve(undefined);
    });
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.open" }));
    expect(await screen.findByText("cloudcli.login.badCredentials")).toBeTruthy();
  });

  it("says why a save failed and keeps the form open", async () => {
    // Rust 的 normalize_remote_address 与前端 addressUsable 是两份独立实现
    // （tauri::Url vs new URL）。它们现在对所有用例一致，而这行错误正是「哪天
    // 分叉了」唯一会显示出来的地方。没有它，用户看到的是一个按了没反应的保存键。
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "cloudcli_list_remotes") return Promise.resolve([]);
      if (cmd === "cloudcli_save_remote") return Promise.reject("cloudcli.remote.badAddress");
      return Promise.resolve(undefined);
    });
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.add" }));
    for (const [label, value] of [
      ["cloudcli.remote.name", "box"],
      ["cloudcli.remote.baseUrl", "https://box.example.com"],
      ["cloudcli.remote.username", "me"],
      ["cloudcli.remote.password", "pw"],
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "cloudcli.remote.save" }));
    expect(await screen.findByText("cloudcli.remote.badAddress")).toBeTruthy();
    // 表单不许在失败后关掉——关了用户就得从头再填一遍。
    expect(screen.getByRole("button", { name: "cloudcli.remote.save" })).toBeTruthy();
  });

  it("closes the window even when the delete itself fails, and says so", async () => {
    // Review Focus 6 的失败分支：用户点了「确认删除」。删除失败（磁盘满、权限）时
    // 若把关窗口挂在删除成功之后，那个持有 7 天 JWT 的窗口会继续活着，而用户以为
    // 访问已被撤销 —— 且没有任何提示告诉他删除其实没成功。
    //
    // 关窗口不该依赖删除成功：两件事的目标都是「别再让那个页面用着这份凭据」。
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "cloudcli_list_remotes") return Promise.resolve([R1]);
      if (cmd === "cloudcli_remote_health") return Promise.resolve(HEALTH_ONLINE);
      if (cmd === "cloudcli_delete_remote") return Promise.reject("cloudcli.remote.deleteFailed");
      return Promise.resolve(undefined);
    });
    render(<RemoteCard busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "cloudcli.remote.confirmDelete" }));
    expect(await screen.findByText("cloudcli.remote.deleteFailed")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("cloudcli_close_window", { target: "r1" });
  });

  it("probes every entry in parallel so one dead machine cannot stall the rest", async () => {
    // N 台机器串行探测在有一台关机时要等 N×4 秒。并行是 Promise.allSettled，
    // 判据是「两条的探测请求都发出去了」而不是等到结果。
    mockBackend({ remotes: [R1, { ...R1, id: "r2", name: "vps" }], health: PENDING });
    render(<RemoteCard busy={false} />);
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("cloudcli_remote_health", { id: "r1" });
      expect(invoke).toHaveBeenCalledWith("cloudcli_remote_health", { id: "r2" });
    });
  });
});
