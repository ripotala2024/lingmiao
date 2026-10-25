/**
 * 会话驱动权切换的纯判定逻辑。
 *
 * 抽成独立模块是为了让「顺序」「拼 URL」「能不能接回」这三件会出 bug 的事可以单测——
 * 它们各自都有一个错法会静默损坏用户数据或静默失效，而三者都不需要 DOM。
 */

/** CloudCLI `GET /handoff-eligibility` 的 payload（经 cloudcli.rs 解包后的形状）。 */
export interface HandoffEligibility {
  sessionId: string;
  canHandOff: boolean;
  canHandBack: boolean;
  /** ISO 字符串（CloudCLI 侧），`null` = 对方不持有。注意与 `Task.handedOffAt`（epoch ms）区分。 */
  handedOffAt: string | null;
  reason: string;
}

/**
 * 二次确认必须说清的点。
 *
 * 设计文档反目标第 3 条：「不可逆操作没有提示」本身就算失败。切走会终止本地进程、
 * 丢掉当前这一轮，这两件事必须在点之前说清。第三条提示检查 git diff，来自地基
 * 第 4 条的附带结论——agent 写文件中途被终止，文件可能半完成。
 */
export function buildHandoffConfirmPoints(): string[] {
  return ["handoff.confirmWillTerminate", "handoff.confirmTurnLost", "handoff.confirmCheckDiff"];
}

/**
 * 切走的步骤顺序。
 *
 * 顺序不能反：进程还活着时就标记归属，会让灵妙的 PTY 与 CloudCLI 同时成为
 * 这条转录的活写者——父子链分叉，CloudCLI 的 `dropSupersededPromptBranches`
 * 静默丢弃其中一支（设计文档反目标第 1 条）。
 */
export function handOffSequence(): ["hand_off_task", "mark_handed_off", "cloudcli_handoff"] {
  return ["hand_off_task", "mark_handed_off", "cloudcli_handoff"];
}

/** 「接管回来」这一次该怎么走。 */
export type HandBackOutcome =
  | { kind: "proceed" }
  | { kind: "proceed-without-handback" }
  | { kind: "blocked"; messageKey: string };

/**
 * 根据对方的 eligibility 决定接回方式。
 *
 * - 对方正在跑一轮 → 等，不抢。CloudCLI 那边是用户自己在手机上操作的，
 *   而它的 run 是进程内的，强行打断比终止一个外部进程麻烦得多。
 * - 查不到结论（服务没开 / 会话未索引）→ 仍允许 resume。本地 resume 不依赖
 *   对方的标记，服务没开时不该把用户锁死在 handed_off 里。
 * - 对方已经交回 → 直接 resume，不必再打 handback（会撞 NOT_HANDED_OFF）。
 */
export function resolveHandBackOutcome(
  eligibility: HandoffEligibility | null,
): HandBackOutcome {
  if (!eligibility) return { kind: "proceed" };
  if (eligibility.handedOffAt === null) return { kind: "proceed-without-handback" };
  if (!eligibility.canHandBack) {
    return {
      kind: "blocked",
      messageKey:
        eligibility.reason === "RUN_IN_PROGRESS"
          ? "handoff.runInProgress"
          : "handoff.handBackUnavailable",
    };
  }
  return { kind: "proceed" };
}

/**
 * CloudCLI 的会话页地址。路由形式 `/session/:sessionId` 已核实（SPA 路由表）。
 *
 * 缺 base 或 sessionId 时返回 `null`，调用方据此禁用按钮——拼出
 * `/session/undefined` 会把用户送到一个空会话页，比禁用按钮更费解。
 */
export function buildCloudCliSessionUrl(
  baseUrl: string | undefined,
  sessionId: string | undefined,
): string | null {
  if (!baseUrl?.trim() || !sessionId?.trim()) return null;
  return `${baseUrl.trim().replace(/\/+$/, "")}/session/${sessionId.trim()}`;
}
