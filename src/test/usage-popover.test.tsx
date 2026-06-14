import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { UsagePopover, OPEN_LINGMIAO_USAGE_PANEL } from "../components/UsagePopover";
import { I18nProvider } from "../i18n";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

function renderPopover() {
  return render(
    <I18nProvider>
      <UsagePopover />
    </I18nProvider>,
  );
}

const mockSnapshot = {
  quota: {
    keyCurrent5hUsd: 68.28, keyCurrentDailyUsd: 81.5, keyCurrentWeeklyUsd: 873.79,
    keyCurrentMonthlyUsd: 6950.23, keyCurrentTotalUsd: 23098.9, keyCurrentConcurrentSessions: 2,
    userCurrent5hUsd: 0, userCurrentDailyUsd: 0, userCurrentWeeklyUsd: 0,
    userCurrentMonthlyUsd: 0, userCurrentTotalUsd: 0, userCurrentConcurrentSessions: 0,
    keyLimit5hUsd: null, keyLimitDailyUsd: null, keyLimitWeeklyUsd: null,
    keyLimitMonthlyUsd: null, keyLimitTotalUsd: null, keyLimitConcurrentSessions: null,
    userLimit5hUsd: null, userLimitDailyUsd: null, userLimitWeeklyUsd: null,
    userLimitMonthlyUsd: null, userLimitTotalUsd: null, userLimitConcurrentSessions: null,
    userRpmLimit: null,
  },
  metadata: {
    keyName: "chb", keyProviderGroup: "灵妙", keyExpiresAt: null, keyIsEnabled: true,
    userName: "陈鸿斌", userProviderGroup: "灵妙", userExpiresAt: null, userIsEnabled: true,
    dailyResetMode: "fixed", dailyResetTime: "00:00",
    currencyCode: "CNY", billingModelSource: "redirected",
  },
  fetchedAt: Math.floor(Date.now() / 1000),
};

beforeEach(() => {
  localStorage.setItem("lingmiao:language", "zh");
  vi.mocked(invoke).mockReset();
});

describe("UsagePopover", () => {
  it("打开时拉数据并展示", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockSnapshot);
    renderPopover();
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    expect(invoke).toHaveBeenCalledWith("read_lingmiao_usage_snapshot");
  });

  it("错误态显示按钮", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("API Key 无效或已过期");
    renderPopover();
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("API Key 无效或已过期"));
    expect(screen.getByText(/打开灵妙设置/)).toBeInTheDocument();
  });

  it("30 秒缓存：连续打开不重复请求", async () => {
    vi.mocked(invoke).mockResolvedValue(mockSnapshot);
    renderPopover();
    const trigger = screen.getByRole("button");
    fireEvent.click(trigger);
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    fireEvent.click(trigger); // 关
    fireEvent.click(trigger); // 再开
    await waitFor(() => screen.getByText("$68.28 / 无限"));
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("查看完整页面派发事件", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockSnapshot);
    const handler = vi.fn();
    window.addEventListener(OPEN_LINGMIAO_USAGE_PANEL, handler);
    renderPopover();
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => screen.getByText("查看完整页面 →"));
    fireEvent.click(screen.getByText("查看完整页面 →"));
    expect(handler).toHaveBeenCalled();
    window.removeEventListener(OPEN_LINGMIAO_USAGE_PANEL, handler);
  });
});
