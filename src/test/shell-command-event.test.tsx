import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, renderHook, act } from "@testing-library/react";
import { useCallback } from "react";
import {
  OPEN_AGENT_UPGRADE_EVENT,
  OPEN_HAPPY_LOGIN_EVENT,
  type AgentUpgradeDetail,
} from "../components/app-settings/types";
import {
  dispatchHappyLogin,
  dispatchShellCommand,
  hasShellCommandReceiver,
  useShellCommandReceiver,
  useShellCommandReceiverAvailable,
} from "../components/app-settings/shellCommandEvent";

/**
 * 「送一条命令进内嵌终端」通路的回归测试。
 *
 * 钉住的两个缺陷（都来自接收方 `ProjectPage` 为每个打开过的项目常驻挂载）：
 * - B：多项目全员接收 → 命令在每个终端各跑一遍
 * - A：冷启动无项目时无人接收 → 完全静默
 */

/**
 * 模拟一个 ProjectPage：按 visible 决定是否接收，收到就记一笔。`children` 用来还原
 * 「消费者是接收端后代」这个真实层级。
 */
function Host({
  name,
  visible,
  sink,
  children,
}: {
  name: string;
  visible: boolean;
  sink: string[];
  children?: React.ReactNode;
}) {
  const onCommand = useCallback((cmd: string) => sink.push(`${name}:${cmd}`), [name, sink]);
  useShellCommandReceiver({ enabled: visible, onCommand });
  return <>{children}</>;
}

describe("shell 命令事件通路", () => {
  let sink: string[];

  beforeEach(() => {
    sink = [];
  });

  it("多项目挂载时只有可见的那个执行命令（缺陷 B）", () => {
    render(
      <>
        <Host name="a" visible={false} sink={sink} />
        <Host name="b" visible sink={sink} />
        <Host name="c" visible={false} sink={sink} />
      </>,
    );

    act(() => {
      dispatchShellCommand("npm install -g @openai/codex@latest");
    });

    expect(sink).toEqual(["b:npm install -g @openai/codex@latest"]);
  });

  it("happy 登录同样只投给可见的那个（缺陷 B · 第二个事件）", () => {
    render(
      <>
        <Host name="a" visible={false} sink={sink} />
        <Host name="b" visible sink={sink} />
      </>,
    );

    act(() => {
      dispatchHappyLogin(true);
    });

    expect(sink).toEqual(["b:happy auth login --force"]);
  });

  it("force=false 时不带 --force", () => {
    render(<Host name="b" visible sink={sink} />);
    act(() => {
      dispatchHappyLogin(false);
    });
    expect(sink).toEqual(["b:happy auth login"]);
  });

  it("没有任何接收端时派发方得知未送达（缺陷 A）", () => {
    expect(hasShellCommandReceiver()).toBe(false);
    expect(dispatchShellCommand("npm install -g happy-coder@latest")).toBe(false);
    expect(dispatchHappyLogin(false)).toBe(false);
    expect(sink).toEqual([]);
  });

  it("所有项目都不可见时也算没有接收端", () => {
    render(
      <>
        <Host name="a" visible={false} sink={sink} />
        <Host name="b" visible={false} sink={sink} />
      </>,
    );
    expect(hasShellCommandReceiver()).toBe(false);
    expect(dispatchShellCommand("claude install")).toBe(false);
  });

  it("有可见接收端时派发方得知已送达", () => {
    render(<Host name="b" visible sink={sink} />);
    expect(dispatchShellCommand("claude install")).toBe(true);
    expect(sink).toEqual(["b:claude install"]);
  });

  it("接收端卸载后注册表回空（切回欢迎页不残留）", () => {
    const view = render(<Host name="b" visible sink={sink} />);
    expect(hasShellCommandReceiver()).toBe(true);
    view.unmount();
    expect(hasShellCommandReceiver()).toBe(false);
  });

  it("visible 翻转即时生效，不被旧闭包锁住", () => {
    const view = render(<Host name="a" visible={false} sink={sink} />);
    act(() => {
      dispatchShellCommand("first");
    });
    expect(sink).toEqual([]);

    view.rerender(<Host name="a" visible sink={sink} />);
    act(() => {
      dispatchShellCommand("second");
    });
    expect(sink).toEqual(["a:second"]);
  });

  it("空命令不派发", () => {
    render(<Host name="b" visible sink={sink} />);
    expect(dispatchShellCommand("")).toBe(false);
    expect(sink).toEqual([]);
  });

  /**
   * 真实结构里消费者（设置对话框里的按钮）是接收端（`ProjectPage`）的后代，子组件的
   * effect 先跑——于是消费者先订阅、接收端后注册。这个顺序下读到的必须是注册后的值。
   */
  it("消费者先挂载、接收端后注册时也能读到可用（挂载顺序无关）", () => {
    function Consumer({ seen }: { seen: boolean[] }) {
      seen.push(useShellCommandReceiverAvailable());
      return null;
    }
    const seen: boolean[] = [];
    render(
      <Host name="b" visible sink={sink}>
        <Consumer seen={seen} />
      </Host>,
    );
    expect(seen.at(-1)).toBe(true);
  });

  it("useShellCommandReceiverAvailable 跟随接收端增减", () => {
    const probe = renderHook(() => useShellCommandReceiverAvailable());
    expect(probe.result.current).toBe(false);

    const host = render(<Host name="b" visible sink={sink} />);
    expect(probe.result.current).toBe(true);

    host.unmount();
    expect(probe.result.current).toBe(false);
  });

  it("事件 detail 形状不变（派发方契约）", () => {
    const upgradeSpy = vi.fn();
    const loginSpy = vi.fn();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, upgradeSpy);
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, loginSpy);

    dispatchShellCommand("claude install");
    dispatchHappyLogin(true);

    const up = upgradeSpy.mock.calls[0][0] as CustomEvent<AgentUpgradeDetail>;
    expect(up.detail.command).toBe("claude install");
    const login = loginSpy.mock.calls[0][0] as CustomEvent<{ force?: boolean }>;
    expect(login.detail.force).toBe(true);

    window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, upgradeSpy);
    window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, loginSpy);
  });
});
