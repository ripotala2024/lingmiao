import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { LingmiaoUsagePanel } from "../components/LingmiaoUsagePanel";
import { I18nProvider } from "../i18n";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

function renderPanel() {
  return render(
    <I18nProvider>
      <LingmiaoUsagePanel />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("lingmiao:language", "zh");
  vi.mocked(invoke).mockReset();
});

describe("LingmiaoUsagePanel", () => {
  it("injected=true → iframe 指向 my-usage", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      injected: true,
      fallbackReason: null,
      iframeUrl: "https://api.nexus.lingmiaoai.com/zh-CN/my-usage",
    });
    renderPanel();
    const iframe = await waitFor(() => screen.getByTitle("我的用量") as HTMLIFrameElement);
    expect(iframe.src).toContain("/zh-CN/my-usage");
    expect(screen.queryByText(/自动登录失败/)).not.toBeInTheDocument();
  });

  it("injected=false → 显示 fallback Banner + iframe 指向 login", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      injected: false,
      fallbackReason: "Tauri 当前版本不支持跨域 HttpOnly cookie 注入",
      iframeUrl: "https://api.nexus.lingmiaoai.com/zh-CN/login?from=%2Fmy-usage",
    });
    renderPanel();
    await waitFor(() => screen.getByText(/自动登录失败/));
    const iframe = screen.getByTitle("我的用量") as HTMLIFrameElement;
    expect(iframe.src).toContain("/zh-CN/login");
    expect(screen.getByText("打开灵妙设置")).toBeInTheDocument();
  });

  it("ensure 失败 → 显示错误", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("API Key 无效或已过期");
    renderPanel();
    await waitFor(() => screen.getByText("API Key 无效或已过期"));
  });
});
