import { useEffect, useSyncExternalStore } from "react";
import { OPEN_AGENT_UPGRADE_EVENT, OPEN_HAPPY_LOGIN_EVENT, type AgentUpgradeDetail } from "./types";

/**
 * 「把一条 shell 命令送进内嵌终端」这条通路的两端（agent 升级 / happy 登录 /
 * CloudCLI 安装共用）。
 *
 * 接收方是 `ProjectPage`，而它为**每个**打开过的项目常驻挂载（`App.tsx` 的
 * `mountedProjects.map`，用 `visible` prop 切 CSS 显隐，并不卸载）。裸派发 window
 * 事件因此有两个具体后果：
 *
 * - 冷启动后没打开过任何项目时 `mountedProjectIds` 是空数组，一个接收方都没有，
 *   命令派发出去无人执行、**完全静默**。而项目选择页自己有设置入口
 *   （`WelcomePage` 的 `SidebarFooterActions`），这条路用户真能走到。
 * - 开了多个项目时每个实例各收一遍：`npm install -g` 在几个终端里并发跑、抢同一个
 *   全局目录（CloudCLI 那条还要编译 10 分钟），不可见的项目也被强行打开 shell 面板。
 *
 * 两条分别由这里的两件东西挡住：
 *
 * 1. **接收端只在 `enabled`（= 宿主的 `visible`）时监听**，所以同一时刻最多一个
 *    接收方——用户正看着的那个。
 * 2. **接收端在挂载期间把自己登记进注册表**，派发方据此提前知道「有没有人能接」，
 *    没有就把按钮禁掉并说明原因，而不是派发出去等一个不会来的结果。
 *
 * 为什么用注册表而不是让派发方去判断「现在有没有活动项目」：后者是在第二个地方
 * 重新推导同一个事实，接收端条件一改就会错位。注册表问的是真正的监听者。
 *
 * **只能送单行命令**：`ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")`
 * 把字节写进 PTY，不做任何转义。多行文本会被 shell 逐行当命令执行，其中的反引号还会
 * 触发命令替换。多行内容（如诊断提示词）走剪贴板，不要走这条通路。
 */

/** 当前在监听的接收端。元素是每个接收端的身份令牌，内容无意义，只数个数。 */
const receivers = new Set<object>();
const subscribers = new Set<() => void>();

function notifySubscribers() {
  for (const fn of subscribers) fn();
}

/** 是否存在能执行命令的接收端。界面据此禁用会派发命令的按钮。 */
export function hasShellCommandReceiver(): boolean {
  return receivers.size > 0;
}

function subscribeShellCommandReceivers(onChange: () => void): () => void {
  subscribers.add(onChange);
  return () => subscribers.delete(onChange);
}

/**
 * 响应式读取接收端是否存在。
 *
 * 用 `useSyncExternalStore` 而非自己 `useEffect` + `useState`：注册表的变更可能发生在
 * 订阅者首次渲染与 effect 之间（接收端与面板的挂载顺序不由这里决定），那个窗口里
 * 自己写的版本会读到过期值。
 */
export function useShellCommandReceiverAvailable(): boolean {
  return useSyncExternalStore(
    subscribeShellCommandReceivers,
    hasShellCommandReceiver,
    () => false,
  );
}

/**
 * 派发一条升级/安装命令。返回是否真有接收端——调用方在界面上已经禁用过按钮时可以
 * 忽略，但不要假定它恒为 true。
 */
export function dispatchShellCommand(command: string): boolean {
  if (!command) return false;
  const delivered = hasShellCommandReceiver();
  window.dispatchEvent(
    new CustomEvent<AgentUpgradeDetail>(OPEN_AGENT_UPGRADE_EVENT, { detail: { command } }),
  );
  return delivered;
}

/** 派发 happy 登录。返回值含义同 `dispatchShellCommand`。 */
export function dispatchHappyLogin(force: boolean): boolean {
  const delivered = hasShellCommandReceiver();
  window.dispatchEvent(new CustomEvent(OPEN_HAPPY_LOGIN_EVENT, { detail: { force } }));
  return delivered;
}

/**
 * 接收端：把命令交给宿主的内嵌 shell。
 *
 * `enabled` 必须是宿主的 `visible`，且必须进依赖数组——漏掉的话闭包里拿到的是初次
 * 挂载时的旧值，守卫形同不存在（这正是原先那两个 `useEffect` 的毛病）。
 */
export function useShellCommandReceiver({
  enabled,
  onCommand,
}: {
  enabled: boolean;
  onCommand: (command: string) => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    const onUpgrade = (e: Event) => {
      const command = (e as CustomEvent<AgentUpgradeDetail>).detail?.command;
      if (!command) return;
      onCommand(command);
    };
    const onLogin = (e: Event) => {
      const force = (e as CustomEvent<{ force?: boolean }>).detail?.force;
      onCommand(force ? "happy auth login --force" : "happy auth login");
    };
    const token = {};
    receivers.add(token);
    notifySubscribers();
    window.addEventListener(OPEN_AGENT_UPGRADE_EVENT, onUpgrade);
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, onLogin);
    return () => {
      receivers.delete(token);
      notifySubscribers();
      window.removeEventListener(OPEN_AGENT_UPGRADE_EVENT, onUpgrade);
      window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, onLogin);
    };
  }, [enabled, onCommand]);
}
