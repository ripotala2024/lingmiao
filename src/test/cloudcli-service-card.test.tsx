import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ServiceCard } from "../components/app-settings/cloudcli/ServiceCard";
import {
  canStopService,
  serviceStateLabelKey,
  type CloudCliServiceStatus,
} from "../components/app-settings/cloudcli/types";
import { translations } from "../i18n";

vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

const STOPPED: CloudCliServiceStatus = {
  running: false,
  pid: null,
  host: null,
  port: null,
  url: null,
  lanUrls: [],
  ownedByUs: false,
  version: null,
};

const EXTERNAL: CloudCliServiceStatus = {
  running: true,
  pid: 61058,
  host: "0.0.0.0",
  port: 3001,
  url: "http://localhost:3001",
  lanUrls: ["http://192.168.5.21:3001"],
  ownedByUs: false,
  version: "1.37.5.4",
};

const OURS: CloudCliServiceStatus = { ...EXTERNAL, pid: 77700, ownedByUs: true };

const LOOPBACK: CloudCliServiceStatus = {
  ...OURS,
  host: "127.0.0.1",
  lanUrls: [],
};

function renderCard(status: CloudCliServiceStatus, overrides = {}) {
  const props = {
    status,
    busy: false,
    error: "",
    onStart: vi.fn(),
    onStop: vi.fn(),
    onRefresh: vi.fn(),
    ...overrides,
  };
  render(<ServiceCard {...props} />);
  return props;
}

describe("服务状态卡片", () => {
  it("服务没跑时显示未运行与启动按钮，不显示错误", () => {
    // Review Focus 1：服务没跑是常态，不是错误态
    renderCard(STOPPED);
    expect(screen.getByText("cloudcli.service.stopped")).toBeTruthy();
    expect(screen.getByText("cloudcli.service.start")).toBeTruthy();
    expect(screen.queryByText("cloudcli.service.stop")).toBeNull();
  });

  it("外部启动的服务：显示运行中但停止按钮禁用，并说明原因", () => {
    // Review Focus 5 + Spec A §3.8
    expect(canStopService(EXTERNAL)).toBe(false);
    renderCard(EXTERNAL);
    expect(screen.getByText("cloudcli.service.runningExternal")).toBeTruthy();
    const stop = screen.getByText("cloudcli.service.stop").closest("button")!;
    expect(stop.disabled).toBe(true);
    // 禁用必须给出原因，否则用户只看到一个点不动的按钮
    expect(stop.title).toBe("cloudcli.service.notOursHint");
  });

  it("我们起的服务：给可用的停止按钮", () => {
    expect(canStopService(OURS)).toBe(true);
    const props = renderCard(OURS);
    const stop = screen.getByText("cloudcli.service.stop").closest("button")!;
    expect(stop.disabled).toBe(false);
    fireEvent.click(stop);
    expect(props.onStop).toHaveBeenCalledTimes(1);
  });

  it("停掉的服务点启动会调用 onStart", () => {
    const props = renderCard(STOPPED);
    fireEvent.click(screen.getByText("cloudcli.service.start").closest("button")!);
    expect(props.onStart).toHaveBeenCalledTimes(1);
  });

  it("绑 0.0.0.0 时显示局域网地址与安全警示", () => {
    // Spec A §3.7/§5.1：必须让用户知情，局域网内任何设备都能读到全部会话历史
    renderCard(EXTERNAL);
    expect(screen.getByText("http://192.168.5.21:3001")).toBeTruthy();
    expect(screen.getByText("cloudcli.service.lanWarning")).toBeTruthy();
  });

  it("绑 127.0.0.1 时不显示局域网地址与警示（手机连不上，给了是误导）", () => {
    renderCard(LOOPBACK);
    expect(screen.queryByText("cloudcli.service.lanWarning")).toBeNull();
    expect(screen.queryByText(/192\.168/)).toBeNull();
  });

  it("busy 时启停按钮都禁用，避免重复下发", () => {
    renderCard(OURS, { busy: true });
    expect(screen.getByText("cloudcli.service.stop").closest("button")!.disabled).toBe(true);
  });

  it("展示版本与端口，便于用户确认连的是哪个实例", () => {
    renderCard(EXTERNAL);
    expect(screen.getByText(/cloudcli\.service\.version/)).toBeTruthy();
    expect(screen.getByText(/cloudcli\.service\.address/)).toBeTruthy();
  });

  it("刷新按钮调用 onRefresh", () => {
    const props = renderCard(STOPPED);
    fireEvent.click(screen.getByText("cloudcli.service.refresh").closest("button")!);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it("启停失败的原因显示在这张卡片里，不在面板底部", () => {
    // 真实缺陷：启停错误原先只渲染在 `CloudCliPanel` 底部，而那一行排在六张卡片
    // 之后（远程服务器卡片下面），设置对话框里要往下滚才看得到。用户点的按钮在
    // 第三张卡片上、眼睛盯着第三张卡片，那里毫无变化 ——「点了没反应」与成功
    // 无法区分。与 AccountCard / RemoteCard「每张卡片都要有自己的错误行」同形状。
    renderCard(STOPPED, { error: "cloudcli.service.startTimeout" });
    expect(screen.getByText("cloudcli.service.startTimeout")).toBeTruthy();
  });

  it("没有错误时不占位渲染空的错误行", () => {
    const { container } = render(
      <ServiceCard
        status={STOPPED}
        busy={false}
        error=""
        onStart={() => {}}
        onStop={() => {}}
        onRefresh={() => {}}
      />,
    );
    // 空串不能渲染成一个空的红色行——那看起来像「出错了但说不出原因」。
    expect(container.textContent).not.toMatch(/cloudcli\.service\.(start|stop)[A-Z]/);
  });

  it("后端返回的每个启停错误 key 都有中英文案", () => {
    // 这些 key 来自 `service.rs` 的 Err 分支。缺文案的表现是卡片上显示一个
    // 原始 key（`cloudcli.service.startExited`），用户读不懂也搜不到。
    for (const key of [
      "cloudcli.service.alreadyRunning",
      "cloudcli.service.externalRunning",
      "cloudcli.service.notInstalled",
      "cloudcli.service.startExited",
      "cloudcli.service.startTimeout",
    ]) {
      expect(translations.zh[key as keyof typeof translations.zh], `zh 缺 ${key}`).toBeTruthy();
      expect(translations.en[key as keyof typeof translations.en], `en 缺 ${key}`).toBeTruthy();
    }
  });

  it("不使用 hardcode 颜色的行内样式", () => {
    // AGENTS.md：样式进 src/styles/，颜色走 var(--name)
    const { container } = render(
      <ServiceCard
        status={EXTERNAL}
        busy={false}
        error="cloudcli.service.startTimeout"
        onStart={() => {}}
        onStop={() => {}}
        onRefresh={() => {}}
      />,
    );
    for (const el of container.querySelectorAll<HTMLElement>("[style]")) {
      const style = el.getAttribute("style") ?? "";
      expect(style).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(style).not.toMatch(/\brgba?\(/i);
    }
  });
});

describe("服务状态三态", () => {
  it("未运行 / 运行中（我方） / 运行中（外部）各有独立文案", () => {
    // 三态合成两态会让用户分不清「为什么没有停止按钮」
    const keys = [
      serviceStateLabelKey(STOPPED),
      serviceStateLabelKey(OURS),
      serviceStateLabelKey(EXTERNAL),
    ];
    expect(new Set(keys).size).toBe(3);
    expect(keys[0]).toBe("cloudcli.service.stopped");
    expect(keys[1]).toBe("cloudcli.service.running");
    expect(keys[2]).toBe("cloudcli.service.runningExternal");
  });
});

describe("安全警示文案", () => {
  it("中英文案都说明了能读到全部项目的会话历史", () => {
    // Spec A §2 反目标：不得静默把会话历史暴露到局域网。
    // 文案目的是让用户知情，不是劝其绑回环。
    expect(translations.zh["cloudcli.service.lanWarning"]).toMatch(/会话历史|对话记录/);
    expect(translations.en["cloudcli.service.lanWarning"]).toMatch(
      /session history|conversation/i,
    );
  });

  it("文案说明了范围是全部项目，不是当前项目", () => {
    expect(translations.zh["cloudcli.service.lanWarning"]).toMatch(/全部|所有/);
    expect(translations.en["cloudcli.service.lanWarning"]).toMatch(/all |every /i);
  });
});
