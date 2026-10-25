import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { OpenModeCard } from "../components/app-settings/cloudcli/OpenModeCard";
import { DEFAULT_APP_SETTINGS } from "../components/app-settings/types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

function renderCard({
  cloudcli_open_in_webview,
  busy = false,
}: {
  cloudcli_open_in_webview: boolean;
  busy?: boolean;
}) {
  invokeMock.mockImplementation((cmd: string, args?: { enabled?: boolean }) => {
    if (cmd === "load_app_settings")
      return Promise.resolve({ ...DEFAULT_APP_SETTINGS, cloudcli_open_in_webview });
    if (cmd === "save_cloudcli_open_in_webview")
      return Promise.resolve({
        ...DEFAULT_APP_SETTINGS,
        cloudcli_open_in_webview: args?.enabled ?? false,
      });
    return Promise.reject(new Error(`unexpected ${cmd}`));
  });
  return render(<OpenModeCard busy={busy} />);
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("打开方式卡片", () => {
  it("默认是 webview（自动登录）", async () => {
    renderCard({ cloudcli_open_in_webview: true });
    const toggle = (await screen.findByRole("switch")) as HTMLElement;
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });

  it("关掉后保存 false，并说明代价是要手动登录", async () => {
    // §7.1 的退路：代价是首次手动登录，但 JWT 7 天有效，实际是 7 天一次。
    // 不写清代价，用户关掉后会把「要登录」当成 bug 报回来。
    renderCard({ cloudcli_open_in_webview: true });
    const toggle = await screen.findByRole("switch");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_cloudcli_open_in_webview", { enabled: false }),
    );
    expect(screen.getByText("cloudcli.openMode.externalHint")).toBeTruthy();
  });

  it("保存失败时回滚显示，不留下一个假的已生效状态", async () => {
    renderCard({ cloudcli_open_in_webview: true });
    const toggle = await screen.findByRole("switch");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    invokeMock.mockRejectedValueOnce("boom");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("始终展示「这个页面是可写的」说明，与开关状态无关", async () => {
    // Spec A §5.8：CloudCLI 能新建/resume 会话、能 commit/push、能读写文件，
    // 第一项项目就是整个 $HOME。两种打开方式下能力都一样，所以说明不随开关变。
    renderCard({ cloudcli_open_in_webview: false });
    expect(await screen.findByText("cloudcli.openMode.writableWarning")).toBeTruthy();
  });

  it("切换中禁用开关，避免连点发出两次保存", async () => {
    // 禁用表达沿用 GeneralPanel 的既有写法：disabled 属性 + data-disabled
    // （`GeneralPanel.tsx` 的 copy-on-select 开关），不是 aria-disabled。
    renderCard({ cloudcli_open_in_webview: true, busy: true });
    const toggle = (await screen.findByRole("switch")) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
  });
});
