/**
 * CloudCLI 设置面板的类型与纯判定函数。
 *
 * 判定抽成函数而不是写在 JSX 条件里，是为了让「什么时候能停服务」「什么动作在
 * 哪种状态下可用」这类规则可测——它们决定用户会不会误杀别人的进程、或在中间态
 * 里找不到出路。
 */

/** 与 Rust `CloudCliServiceStatus` 对应（serde rename 后的形状）。 */
export interface CloudCliServiceStatus {
  running: boolean;
  pid: number | null;
  host: string | null;
  port: number | null;
  url: string | null;
  /** 绑 0.0.0.0 时的局域网可访问地址；绑回环时为空数组。 */
  lanUrls: string[];
  /** 是否由灵妙启动。false 时不得提供停止按钮。 */
  ownedByUs: boolean;
  version: string | null;
}

/** 与 Rust `CloudCliAuthStatus` 对应。服务不可达时除 credentialsSaved 外全为 null。 */
export interface CloudCliAuthStatus {
  reachable: boolean;
  needsSetup: boolean | null;
  credentialsSaved: boolean;
  loginOk: boolean | null;
  baseUrl: string;
}

/**
 * 能否停止服务。
 *
 * 外部启动的服务（用户自己在终端起的、或官方桌面版起的）一律不能停——
 * 那不是灵妙的进程，停它属于越界（Spec A §3.8）。
 */
export function canStopService(status: CloudCliServiceStatus): boolean {
  return status.running && status.ownedByUs;
}

/**
 * 服务状态的文案 key。三态而非两态：
 * 「运行中（外部启动）」必须与「运行中」区分，否则用户看到一个点不动的停止按钮
 * 却不知道为什么。
 */
export function serviceStateLabelKey(status: CloudCliServiceStatus): string {
  if (!status.running) return "cloudcli.service.stopped";
  return status.ownedByUs ? "cloudcli.service.running" : "cloudcli.service.runningExternal";
}

/** 绑定地址是否面向所有网卡——决定是否呈现局域网地址与安全警示。 */
export function bindsAllInterfaces(host: string | null): boolean {
  if (!host) return false;
  return ["0.0.0.0", "::", "[::]", "*"].includes(host.trim());
}
