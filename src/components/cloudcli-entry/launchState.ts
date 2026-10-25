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
