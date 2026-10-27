/**
 * 右栏 CloudCLI 入口的纯判定：能不能点、不能点时说什么。
 *
 * 为什么不放进 `app-settings/cloudcli/types.ts`：那是面板卡片的判定集中地，
 * 入口按钮的判据（服务在不在 + 凭据配没配）与卡片的判据（能不能停服务 / 能不能
 * 注册）不是同一组事实。
 */
import type { CloudCliAuthStatus, CloudCliServiceStatus } from "../app-settings/cloudcli/types";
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
  /**
   * 本机还是远程。**不用 `target === "local"` 现场判断**：那个字符串同时是后端的
   * 协议值，拿它当渲染分支的依据会让「换一个协议值」连带改掉图标。
   */
  kind: LaunchTargetKind;
  /** 远程项的登记序号（从 1 起），本机项为 null。 */
  ordinal: number | null;
  /** 远程项的探测态，本机项为 null。平铺时的视觉态靠它，不靠解析 `blockedKey`。 */
  probe: RemoteProbeState | null;
  /** 本机项用它，远程项为 null。 */
  nameKey: string | null;
  /** 远程项用它（用户填的名字），本机项为空串。 */
  name: string;
  /** 不能打开时的原因 key，可打开时为 null。**每项各自一个**。 */
  blockedKey: string | null;
  /** 外部浏览器模式下要打开的地址。 */
  url: string;
}

export type LaunchTargetKind = "local" | "remote";

/** 远程项的阻塞原因。与卡片共用 `canOpenRemote`，不各自推导能不能开。 */
function remoteBlockedKey(state: RemoteProbeState): string | null {
  if (canOpenRemote(state)) return null;
  return state === "probing" ? "cloudcli.remote.probing" : "cloudcli.remote.offline";
}

/**
 * 可打开的目标列表：本机在首位，远程按登记顺序。顺序同时是右栏平铺时的上下顺序，
 * 所以它必须稳定——`ordinal` 的全部意义就是让用户能说「右栏第 2 个云朵」。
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
    kind: "local",
    // 本机不编号：它不是「第 0 台远程」，序号的用途只是把多台远程彼此分开。
    ordinal: null,
    probe: null,
    nameKey: "cloudcli.launch.localName",
    name: "",
    blockedKey: launchBlockedReasonKey(localState),
    // 两条打开路径必须解析到同一个地址（见组件注释）：`auth.baseUrl` 经
    // `resolve_base_url` 算出，与 webview 路径同源；`service.url` 只是服务 marker。
    url: auth.baseUrl.trim() || service.url || "",
  };
  return [
    local,
    ...remotes.map((r, i) => ({
      target: r.id,
      kind: "remote" as const,
      // 序号跟登记顺序，**不跟 id、不跟名字**：用户看到的是右栏从上到下第几个云朵，
      // 这个数只在「指着屏幕上第 2 个」这件事上有意义。
      ordinal: i + 1,
      // 缺省读作 probing：列表刚回来、health 还没发出去的那一帧不该显示「离线」。
      probe: probes[r.id] ?? "probing",
      nameKey: null,
      name: r.name,
      blockedKey: remoteBlockedKey(probes[r.id] ?? "probing"),
      url: r.baseUrl,
    })),
  ];
}

/**
 * 平铺到右栏的台数上限。超过就整组收回下拉菜单。
 *
 * **Why 有上限**：右栏（`s.rightToolbar`，`overflow: hidden`）是纵向固定宽度条，
 * 下面还排着搜索与设置按钮。登记十台远程机时平铺会把设置按钮挤出可见区——
 * 那不是「挤一点」，是 `overflow: hidden` 直接裁掉，用户再也点不到设置，
 * 而设置正是删掉多余远程机的唯一入口。
 */
export const MAX_INLINE_TARGETS = 6;

/**
 * 平铺还是收进菜单。
 *
 * **只有两种形态，不做「平铺前 N 个 + 更多」的混合**：两套路径同时在屏上时，
 * 用户要在两个地方找同一类东西，而代码里也会有两份「这一项能不能点」的渲染。
 */
export function shouldInlineTargets(items: LaunchTargetItem[]): boolean {
  return items.length <= MAX_INLINE_TARGETS;
}

/** 多于一项且装不下时才弹下拉。为单元素列表弹菜单是多一次点击换零信息。 */
export function shouldShowMenu(items: LaunchTargetItem[]): boolean {
  return items.length > 1 && !shouldInlineTargets(items);
}
