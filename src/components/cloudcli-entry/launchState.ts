/**
 * 右栏 CloudCLI 入口的纯判定：能不能点、不能点时说什么。
 *
 * 为什么不放进 `app-settings/cloudcli/types.ts`：那是面板卡片的判定集中地，
 * 入口按钮的判据（服务在不在 + 凭据配没配）与卡片的判据（能不能停服务 / 能不能
 * 注册）不是同一组事实。
 */
import type {
  CloudCliAuthStatus,
  CloudCliServiceStatus,
} from "../app-settings/cloudcli/types";
import {
  canOpenRemote,
  type CloudCliRemote,
  type RemoteProbeState,
} from "../app-settings/cloudcli/remoteState";

export type CloudCliLaunchState = "ready" | "serviceDown" | "noCredentials";

/**
 * 判定顺序 `serviceDown` → `noCredentials` → `ready`，**不可调换**：
 * 两者都缺时只能说一件事，而服务是上游依赖——凭据状态在服务不可达时本来就探不准
 * （`reachable=false` 时 `needsSetup` / `loginOk` 都是 null）。
 */
export function cloudCliLaunchState(
  service: CloudCliServiceStatus,
  auth: CloudCliAuthStatus,
): CloudCliLaunchState {
  // `url` 为空同样算 serviceDown：marker 的 url 字段是 Option（service.rs），
  // 所以 `running && url === null` 可达。用 DEFAULT_BASE_URL 兜底会打开一个猜出来
  // 的地址，而面板上显示的是另一个——与「localhost / 127.0.0.1 错配」同一类问题。
  if (!service.running || !service.url) return "serviceDown";
  // `ownedByUs=false` 只限制「能不能停」，不限制「能不能看」。把它一起挡掉会让用
  // 自己终端起服务的用户完全用不上这个入口。
  if (!auth.credentialsSaved || auth.loginOk !== true) return "noCredentials";
  return "ready";
}

/** 不能点时的原因 key（纯 key，调用方自己 `t()`）。可点时为 `null`。 */
export function launchBlockedReasonKey(state: CloudCliLaunchState): string | null {
  switch (state) {
    case "ready":
      return null;
    case "serviceDown":
      return "cloudcli.launch.serviceDown";
    case "noCredentials":
      return "cloudcli.launch.noCredentials";
  }
}

/**
 * 一个菜单项该有的全部信息。
 *
 * **`nameKey` 与 `name` 是两个字段**，不是一个「可能是 key 也可能是名字」的串：
 * 本机项的显示名是 i18n key，远程项是用户填的名字。组件里判断
 * `name.startsWith("cloudcli.")` 来决定要不要 `t()` 太脆——用户完全可以把机器
 * 命名成 `cloudcli.box`。
 */
export interface LaunchTargetItem {
  /** 传给 `cloudcli_open_window` 的 target。本机是 `"local"`。 */
  target: string;
  /** 本机项用它，远程项为 null。 */
  nameKey: string | null;
  /** 远程项用它（用户填的名字），本机项为空串。 */
  name: string;
  /** 不能打开时的原因 key，可打开时为 null。**每项各自一个**。 */
  blockedKey: string | null;
  /** 外部浏览器模式下要打开的地址。 */
  url: string;
}

/** 远程项的阻塞原因。与卡片共用 `canOpenRemote`，不各自推导能不能开。 */
function remoteBlockedKey(state: RemoteProbeState): string | null {
  if (canOpenRemote(state)) return null;
  return state === "probing" ? "cloudcli.remote.probing" : "cloudcli.remote.offline";
}

/**
 * 可打开的目标列表：本机在首位，远程按登记顺序。
 *
 * **每项各自带 `blockedKey`**：用一个全局 blocked 判据会让「本机没起服务」把能用的
 * 远程机也禁掉，而远程机根本不依赖本机服务。
 *
 * **离线的远程条目留在列表里**（禁用 + 原因），不从列表里消失——用户登记过的东西
 * 不见了会以为配置丢了，而真相只是那台机器关着。
 */
export function launchTargets(
  service: CloudCliServiceStatus,
  auth: CloudCliAuthStatus,
  remotes: CloudCliRemote[],
  probes: Record<string, RemoteProbeState>,
): LaunchTargetItem[] {
  const localState = cloudCliLaunchState(service, auth);
  const local: LaunchTargetItem = {
    target: "local",
    nameKey: "cloudcli.launch.localName",
    name: "",
    blockedKey: launchBlockedReasonKey(localState),
    // 两条打开路径必须解析到同一个地址（见组件注释）：`auth.baseUrl` 经
    // `resolve_base_url` 算出，与 webview 路径同源；`service.url` 只是服务 marker。
    url: auth.baseUrl.trim() || service.url || "",
  };
  return [
    local,
    ...remotes.map((r) => ({
      target: r.id,
      nameKey: null,
      name: r.name,
      // 缺省读作 probing：列表刚回来、health 还没发出去的那一帧不该显示「离线」。
      blockedKey: remoteBlockedKey(probes[r.id] ?? "probing"),
      url: r.baseUrl,
    })),
  ];
}

/** 多于一项时才弹下拉（Spec A §5.2）。为单元素列表弹菜单是多一次点击换零信息。 */
export function shouldShowMenu(items: LaunchTargetItem[]): boolean {
  return items.length > 1;
}
