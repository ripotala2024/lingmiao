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
  supervised?: boolean;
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
 * 与 Rust `ToolProbe` 对应。**三态**，不许合并：
 * - `path = null` → 没装
 * - `path` 有值、`version = null` → `probeFailed`，探测失败
 * - 两者都有 → 正常
 *
 * 把「探测失败」显示成「没装」会让用户去装一个其实已经存在的环境。
 */
export interface ToolProbe {
  path: string | null;
  version: string | null;
  probeFailed: boolean;
}

/** 与 Rust `CloudCliEnvStatus` 对应。 */
export interface CloudCliEnvStatus {
  node: ToolProbe;
  cloudcli: ToolProbe;
  nodeSatisfied: boolean;
  minNodeMajor: number;
  packageManagers: string[];
}

/** 与 Rust `InstallCommand` 对应。`label` 是 i18n key。 */
export interface InstallCommand {
  label: string;
  command: string;
}

/** 与 Rust `CloudCliInstallPlan` 对应。 */
export interface CloudCliInstallPlan {
  nodeCommands: InstallCommand[];
  cloudcliCommand: InstallCommand;
  updateCommand: InstallCommand;
  diagnosticPrompt: string;
  docsUrl: string;
}

export type NodeCardState = "missing" | "outdated" | "ok" | "probeFailed";

/**
 * Node 卡片的四态。
 *
 * **判定顺序要紧**：先看 `probeFailed`（有路径但版本读不出来），再看路径是否为空
 * （missing），最后才看 `nodeSatisfied`。顺序反了会把 `probeFailed` 吃进 `outdated`，
 * 于是界面显示「版本不够」而实际上我们根本不知道版本是多少。
 */
export function nodeCardState(env: CloudCliEnvStatus): NodeCardState {
  if (env.node.probeFailed) return "probeFailed";
  if (!env.node.path) return "missing";
  return env.nodeSatisfied ? "ok" : "outdated";
}

/**
 * 能否提供「自动安装 node」的按钮。
 *
 * **只有 `missing` 才允许**（Review Focus 4）。`outdated` 一律 false：点下去 nvm 会切
 * 版本，用户当前版本下的全局包（codex / bun / claude-mem worker / cloudcli 自己）集体
 * 「消失」。这是难以撤销的连带伤害，不该由一个「装 CloudCLI」的动作触发
 * （Spec A §5.1 卡片一）。`probeFailed` 同样 false——状态未知时不该动环境。
 *
 * 还要求 `plan.nodeCommands` 非空：一个包管理器都没探到时给按钮，点下去什么都不会
 * 发生（Review Focus 5），该落到第三层的手动命令 + 文档链接。
 */
export function canAutoInstallNode(
  env: CloudCliEnvStatus,
  plan: CloudCliInstallPlan,
): boolean {
  return nodeCardState(env) === "missing" && plan.nodeCommands.length > 0;
}

export type InstallCardState = "missing" | "installed" | "probeFailed";

/** 卡片二的三态，与 `nodeCardState` 同一套判据（只是没有「版本不够」这一档）。 */
export function installCardState(env: CloudCliEnvStatus): InstallCardState {
  if (env.cloudcli.probeFailed) return "probeFailed";
  return env.cloudcli.path ? "installed" : "missing";
}

/**
 * 本机 CloudCLI 是否落后于发布清单里的 latest。
 *
 * **比全部四段**，与 Rust 的 `cloudcli::env::needs_update` 同语义。两侧共用同一组
 * 测试用例（`version-cases.json`）。
 *
 * 曾经只比前三段（照上游 `isNewerVersion` 的 `partIndex < 3`），因为那时 latest 来自
 * npm registry、是三段，而本机是四段——段数不同，第四段无从比较。**那个前提已经不成立**：
 * latest 改从灵妙 OSS 的 `versions.json` 读，两边都是四段。继续只比前三段会让
 * `1.37.5.4` → `1.37.5.5` 静默判为无更新，而灵妙分支的迭代恰好都在第四段上。
 *
 * 为什么判定在前端：latest 由前端查（走 `fetch_latest_agent_version` 的 15 分钟
 * 缓存），Rust 侧拿不到 latest。
 *
 * 任一侧缺失或非法 → `false`：谎称有更新等于让用户跑一次 10 分钟的安装换来什么都没变。
 */
export function cloudcliUpdateAvailable(
  local: string | null,
  latest: string | null,
): boolean {
  const seg = (v: string | null, i: number): number | null => {
    const raw = v?.trim().split(".")[i];
    if (raw === undefined || raw === "" || !/^\d+$/.test(raw)) return null;
    return Number(raw);
  };
  // 首段必须两边都解析成功，否则版本未知。
  if (seg(local, 0) === null || seg(latest, 0) === null) return false;
  for (let i = 0; i < 4; i += 1) {
    // 缺段补 0：`1.37.5` 与 `1.37.5.0` 应判为相等。
    const l = seg(local, i) ?? 0;
    const r = seg(latest, i) ?? 0;
    if (r !== l) return r > l;
  }
  return false;
}

/**
 * 能否停止服务。
 *
 * 外部启动的服务（用户自己在终端起的、或官方桌面版起的）一律不能停——
 * 那不是灵妙的进程，停它属于越界（Spec A §3.8）。
 */
export function canStopService(status: CloudCliServiceStatus): boolean {
  return status.running ? status.ownedByUs : status.supervised === true;
}

/**
 * 服务状态的文案 key。三态而非两态：
 * 「运行中（外部启动）」必须与「运行中」区分，否则用户看到一个点不动的停止按钮
 * 却不知道为什么。
 */
export function serviceStateLabelKey(status: CloudCliServiceStatus): string {
  if (!status.running) return status.supervised ? "cloudcli.service.supervisorWaiting" : "cloudcli.service.stopped";
  if (status.supervised && status.ownedByUs) return "cloudcli.service.supervisorRunning";
  return status.ownedByUs ? "cloudcli.service.running" : "cloudcli.service.runningExternal";
}

/** 绑定地址是否面向所有网卡——决定是否呈现局域网地址与安全警示。 */
export function bindsAllInterfaces(host: string | null): boolean {
  if (!host) return false;
  return ["0.0.0.0", "::", "[::]", "*"].includes(host.trim());
}

export interface AccountActionAvailability {
  canRegister: boolean;
  canHandFill: boolean;
  canCreateApiKey: boolean;
  canReset: boolean;
}

/**
 * 卡片四四个动作的可用性。
 *
 * 两条不直观的规则：
 * - **手填在服务不可达时仍允许**：用户可能先配好凭据再起服务；而且这是改错密码的
 *   唯一入口，关掉它用户只剩清空重置一条路（会毁掉已有账号与会话索引）。
 * - **canReset 要求服务可达**：重置流程要先停服务再删库，服务状态未知时不该开始。
 */
export function accountActionAvailability(
  status: CloudCliAuthStatus,
): AccountActionAvailability {
  const { reachable, needsSetup, credentialsSaved, loginOk } = status;
  // 没注册过才给注册——已注册时点注册必然撞 403（单用户硬锁）。
  const canRegister = reachable && needsSetup === true;
  // 已注册（或注册态未知）时手填才有意义；未注册时没有账号可填。
  const canHandFill = !reachable || needsSetup !== true;
  // 签发 key 要带 JWT，凭据登不上去必然 401，不给注定失败的按钮。
  const canCreateApiKey = reachable && credentialsSaved && loginOk === true;
  const canReset = reachable && needsSetup === false;
  return { canRegister, canHandFill, canCreateApiKey, canReset };
}

/**
 * 一键注册用的强密码。
 *
 * 服务端只要求 >=6（`AUTH_CREDENTIALS_TOO_SHORT`），但这个密码会明文存进
 * `~/.lingmiao/cloudcli.json` 且保护着一个能读写整机会话历史的服务，所以取 24 位。
 * 四类字符各保证至少一个——不是服务端要求，而是避免随机出一串纯小写让用户以为我们
 * 在偷工减料。
 */
export function generateStrongPassword(): string {
  const LOWER = "abcdefghijkmnopqrstuvwxyz";
  const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const DIGIT = "23456789";
  const SYMBOL = "!@#$%^&*-_=+";
  const ALL = LOWER + UPPER + DIGIT + SYMBOL;
  const LENGTH = 24;

  const bytes = new Uint32Array(LENGTH);
  crypto.getRandomValues(bytes);
  const pick = (set: string, i: number) => set[bytes[i] % set.length];

  const chars = [pick(LOWER, 0), pick(UPPER, 1), pick(DIGIT, 2), pick(SYMBOL, 3)];
  for (let i = chars.length; i < LENGTH; i += 1) chars.push(pick(ALL, i));

  // 洗牌，否则前四位的字符类别固定可猜。
  const shuffle = new Uint32Array(LENGTH);
  crypto.getRandomValues(shuffle);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = shuffle[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
