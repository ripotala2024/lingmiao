import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NameSyncCard } from "../components/app-settings/cloudcli/NameSyncCard";
import {
  describeNameSyncReport,
  nameSyncFailed,
  type NameSyncReport,
} from "../components/app-settings/cloudcli/nameSync";
import { translations } from "../i18n";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

// `t` 返回 key 本身，但**保留参数**——「同步了几条」这条测的就是条数有没有到 DOM。
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return {
    ...actual,
    useI18n: () => ({
      t: (k: string, p?: Record<string, string | number>) =>
        p && Object.keys(p).length > 0 ? `${k} ${Object.values(p).join(" ")}` : k,
    }),
  };
});

function report(over: Partial<NameSyncReport> = {}): NameSyncReport {
  return { total: 0, renamed: 0, skipped: 0, failed: 0, firstError: null, ...over };
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("同步报告的说法", () => {
  it("没有可同步的任务与「同步了 0 条」不是同一句话", () => {
    // 「完成 0 条」在用户还没跑过 claude 任务时看起来像出了错。
    expect(describeNameSyncReport(report()).key).toBe("cloudcli.names.nothingToSync");
    expect(describeNameSyncReport(report({ total: 3, renamed: 0, skipped: 3 })).key).not.toBe(
      "cloudcli.names.nothingToSync",
    );
  });

  it("跳过的条数单独说，不混进成功数", () => {
    // 跳过 = CloudCLI 还没索引到。把它算进成功会让用户以为都对齐了，
    // 算进失败会让他去排查一个不存在的问题。
    const d = describeNameSyncReport(report({ total: 100, renamed: 95, skipped: 5 }));
    expect(d.key).toBe("cloudcli.names.doneWithSkips");
    expect(d.params).toEqual({ renamed: 95, skipped: 5 });
    expect(nameSyncFailed(report({ total: 100, renamed: 95, skipped: 5 }))).toBe(false);
  });

  it("有失败时必须带上第一条原因", () => {
    // 吞掉错误时用户看到的是「点了什么都没发生」，与成功无法区分。
    const d = describeNameSyncReport(
      report({ total: 10, renamed: 4, failed: 6, firstError: "HTTP 500" }),
    );
    expect(d.key).toBe("cloudcli.names.partialFailure");
    expect(d.params.error).toBe("HTTP 500");
    expect(nameSyncFailed(report({ total: 1, failed: 1 }))).toBe(true);
  });

  it("全部成功只报条数", () => {
    const d = describeNameSyncReport(report({ total: 805, renamed: 805 }));
    expect(d.key).toBe("cloudcli.names.done");
    expect(d.params).toEqual({ renamed: 805 });
  });
});

describe("NameSyncCard", () => {
  it("没凭据时按钮禁用，并且另给一行可见的原因", async () => {
    // 禁用按钮的 title 多数浏览器不触发（鼠标事件被吞），所以原因必须是正文。
    render(<NameSyncCard busy={false} canSync={false} />);
    const btn = screen.getByRole("button", { name: /cloudcli\.names\.sync/ });
    expect(btn).toBeDisabled();
    expect(screen.getByText("cloudcli.names.needsAccount")).toBeTruthy();
  });

  it("点一次只发一个命令，且不带 items（由后端扫盘）", async () => {
    // items 传了就只同步那些。设置面板这条路径必须让后端自己扫——前端的 tasks
    // 只含已加载项目的任务，冷启动后那是空数组而磁盘上有八百条。
    invokeMock.mockResolvedValue(report({ total: 805, renamed: 805 }));
    render(<NameSyncCard busy={false} canSync />);
    fireEvent.click(screen.getByRole("button", { name: /cloudcli\.names\.sync/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("cloudcli_sync_session_names", { items: null });
    await screen.findByText(/cloudcli\.names\.done 805/);
  });

  it("后端抛的纯 i18n key 要过一道 t()，不裸着显示给用户", async () => {
    // `cloudcli.names.notConfigured` 经 cached_or_fresh_token 到 fetch_token 那一路
    // 返回的是纯 key。裸着插进界面用户会看到一串点号分隔的英文标识符。
    invokeMock.mockRejectedValue("cloudcli.names.notConfigured");
    render(<NameSyncCard busy={false} canSync />);
    fireEvent.click(screen.getByRole("button", { name: /cloudcli\.names\.sync/ }));
    // mock 的 t 返回 key 本身，所以这里只能验「走了 t」——真实 t 会查到中文。
    await screen.findByText("cloudcli.names.notConfigured");
    // 而那个 key 在两种语言里都必须有翻译，否则上面那道 t() 是空转。
    expect(translations.zh["cloudcli.names.notConfigured"]).toBeTruthy();
    expect(translations.en["cloudcli.names.notConfigured"]).toBeTruthy();
  });

  it("同步中按钮禁用，防止重复发八百条请求", async () => {
    let release: (v: unknown) => void = () => {};
    invokeMock.mockReturnValue(new Promise((r) => (release = r)));
    render(<NameSyncCard busy={false} canSync />);
    const btn = screen.getByRole("button", { name: /cloudcli\.names\.sync/ });
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    fireEvent.click(btn);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    release(report({ total: 1, renamed: 1 }));
  });

  it("面板忙时也禁用——它与其它卡片共用一个 busy", () => {
    render(<NameSyncCard busy canSync />);
    expect(screen.getByRole("button", { name: /cloudcli\.names\.sync/ })).toBeDisabled();
  });
});

describe("i18n 完整性", () => {
  it("新增的 key 中英都有", () => {
    // 缺一侧的后果是用户切语言后看到一串 key。
    const keys = Object.keys(translations.en).filter((k) => k.startsWith("cloudcli.names."));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(translations.zh[k], `zh 缺 ${k}`).toBeTruthy();
    }
  });
});
