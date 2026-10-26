/**
 * 远程服务器卡片的纯判定：表单哪里不对、状态怎么显示、能不能打开。
 *
 * 抽成函数而不是写在 JSX 条件里的理由与 `types.ts` 相同——这些规则决定用户填错地址
 * 时能不能看出哪里错、离线的机器会不会被点开成一个白窗口。
 */

/** 与 Rust `RemoteEntryView` 对应。**不含密码**——密码永不出 Rust。 */
export interface CloudCliRemote {
  id: string;
  name: string;
  baseUrl: string;
  username: string;
}

/** 与 Rust `RemoteHealth` 对应。 */
export interface RemoteHealth {
  reachable: boolean;
  version: string | null;
  installMode: string | null;
}

/**
 * 探测的三态。**`probing` 与 `offline` 不许合并**：合并的话用户在慢网络下会看到
 * 「离线」然后跳成「在线」，于是不再信这个指示器。
 */
export type RemoteProbeState = "probing" | "online" | "offline";

/** 表单草稿。密码在编辑态可以为空（含义是「不改密码」）。 */
export interface RemoteDraft {
  name: string;
  baseUrl: string;
  username: string;
  password: string;
}

/**
 * 地址是否是一个能打开的 http(s) 地址。
 *
 * 与 Rust 的 `normalize_remote_address` 同口径（走 `URL` 解析而不是正则）——
 * 前端放过、后端拒绝的话，用户看到的是一个没有字段指向的提交失败。
 * 这一层挡在 Rust 校验之前只为「在用户还看着表单时就说清哪里不对」，
 * **不取代** Rust 侧的校验（前端校验可以被绕过，而那是写盘路径）。
 */
function addressUsable(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * 提交前的本地校验。可提交时返回 `null`，否则返回该说的那条 i18n key。
 *
 * **判定顺序与表单字段的上下顺序一致**（名字 → 地址 → 用户名 → 密码），
 * 否则用户填完第一个字段看到的报错指向最后一个字段。
 */
export function remoteFormErrorKey(draft: RemoteDraft, isNew: boolean): string | null {
  if (draft.name.trim().length === 0) return "cloudcli.remote.nameRequired";
  if (!addressUsable(draft.baseUrl)) return "cloudcli.remote.badAddress";
  if (draft.username.trim().length === 0) return "cloudcli.remote.usernameRequired";
  // 编辑态的空密码表示「不改密码」——我们从不把密码回传给前端，所以编辑时密码框
  // 本来就是空的。当成错误会让用户只为改个名字就得重新输一遍密码。
  if (isNew && draft.password.length === 0) return "cloudcli.remote.passwordRequired";
  return null;
}

/** 状态行的 i18n key。`health` 目前只参与「在线」分支的将来扩展，故接受 null。 */
export function remoteStatusLabelKey(
  state: RemoteProbeState,
  _health: RemoteHealth | null,
): string {
  switch (state) {
    case "probing":
      return "cloudcli.remote.probing";
    case "online":
      return "cloudcli.remote.online";
    case "offline":
      return "cloudcli.remote.offline";
  }
}

/**
 * 能不能打开。**只有探到在线才允许**——离线时点开会得到一个白窗口（导航失败），
 * 比禁用更糟；`probing` 时点下去会用一个还没探到的地址去建窗口。
 *
 * 右栏入口的菜单项（`launchState.ts`）**import 这个函数**而不是重写：两处都要回答
 * 「这台机器现在能不能打开」，各写一遍的后果是其中一处漏了 `probing` 态。
 */
export function canOpenRemote(state: RemoteProbeState): boolean {
  return state === "online";
}
