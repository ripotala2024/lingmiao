/**
 * 会话驱动权切换的纯判定逻辑。
 *
 * 抽成独立模块是为了让「顺序」「拼 URL」「能不能接回」这三件会出 bug 的事可以单测——
 * 它们各自都有一个错法会静默损坏用户数据或静默失效，而三者都不需要 DOM。
 */

import type { Task } from "../../types";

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

/**
 * 能不能开始切走。**在杀本地进程之前问。**
 *
 * 本次没有配置 UI（设置面板归 Spec A），所以默认安装下 `~/.lingmiao/cloudcli.json`
 * 不存在。此时若照常走流程，结果是「进程被杀 + 状态置 handed_off + CloudCLI 从未
 * 被标记」——用户的工作停在半空，而且不可逆。`POST /handoff` 失败不回滚是设计
 * 文档授权的取舍，但那针对的是「真的试过而失败」，不是「明知道不可能成功还去杀」。
 *
 * 查不到状态也拒绝：宁可让用户点不动，也不要杀完才发现转交不出去。
 */
export function canStartHandOff(
  status: { configured: boolean } | null,
): { ok: true } | { ok: false; messageKey: string } {
  return status?.configured ? { ok: true } : { ok: false, messageKey: "handoff.notConfigured" };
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
 * 「接管回来」此刻是否受阻，受阻则返回提示用的 i18n key。
 *
 * 与 `resolveHandBackOutcome` 同源但用途不同：这个供 UI 预先禁用按钮（用户不必
 * 点一次才知道对方在忙），那个供点击后的实际分流。无结论时**不**禁用——本地
 * resume 不依赖对方的标记，服务没开时把按钮锁死等于把用户关在 handed_off 里。
 */
export function deriveHandBackBlockedReason(
  eligibility: HandoffEligibility | null,
): string | null {
  const outcome = resolveHandBackOutcome(eligibility);
  return outcome.kind === "blocked" ? outcome.messageKey : null;
}

/**
 * 对 CloudCLI 说话时该用哪个 session id。
 *
 * **不要在调用点现场写 `??`**：会话页地址、接管三端点、改名端点三处都要回答同一个
 * 问题，各写一遍的后果是其中一处漏了 `cloudcliSessionId`，而那条路径的失败**不报错**
 * ——`handoff-eligibility` 对 provider id 返回 200 + `SESSION_NOT_FOUND`（实测），
 * 会话页则给一个空白页面。
 *
 * `cloudcliSessionId` 只有 `cloudcli_discover_sessions` 导入的任务才有（那种会话两个
 * id 分叉）；灵妙自己起的任务两列同值，回落 `claudeSessionId` 即正确。
 */
export function cloudCliSessionIdFor(
  task: Pick<Task, "cloudcliSessionId" | "claudeSessionId">,
): string | undefined {
  return task.cloudcliSessionId?.trim() || task.claudeSessionId;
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

/**
 * 把后端抛上来的归属标记错误转成人话，供 `handoff.markFailed` 的 `{error}` 插值。
 *
 * `cloudcli` 模块的错误串**两种形状混用**：`cloudcli_hand_off_session` 自己的分支
 * 返回中文散文（`"CloudCLI 服务不可达"`），而它经 `cached_or_fresh_token` 走到的
 * `fetch_token` 返回纯 i18n key（`"cloudcli.login.unreachable"`）。直接 `String(e)`
 * 插进句子，后者会让用户看到「本地已放手，但 CloudCLI 没记上归属：
 * cloudcli.login.unreachable」。
 *
 * 所以这里统一过一道 `t()`——它查不到 key 时原样返回（`i18n.tsx` 的 `?? key`），
 * 对中文散文那条是恒等变换。
 */
export function describeHandoffError(
  error: unknown,
  t: (key: string) => string,
): string {
  return t(String(error));
}
