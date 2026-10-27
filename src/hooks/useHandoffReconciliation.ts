import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isActiveTaskStatus, type Task } from "../types";
import {
  cloudCliSessionIdFor,
  deriveHandBackBlockedReason,
  type HandoffEligibility,
} from "../components/running-view/handoffActions";

/** 一个任务这一轮对账该做什么。 */
export type ReconcileAction = "hand-off" | "interrupt" | "none";

/**
 * 对账谓词：**只看归属，不看进程。**
 *
 * 设计文档里原本的谓词是「registry 文件不存在 且 handedOffAt 非空」，那是错的——
 * CloudCLI 的 `handOffSession()` 只写一条 DB 标记再广播，**不动任何进程**
 * （`session-handoff.service.ts`）。所以「不杀进程就抢走」时 registry 文件好好地在，
 * 那个条件永不成立，而双写窗口已经开了：两个活写者指向同一条转录，
 * `dropSupersededPromptBranches` 会静默丢弃其中一支。
 *
 * 所以判据只有一条：对方说它持有，而我这边还认为任务是自己的 → 放手。
 */
export function reconcileTask(
  task: Task,
  eligibility: Pick<HandoffEligibility, "handedOffAt"> | null,
): ReconcileAction {
  // 无结论（服务不可达 / 404 未索引 / 未配置凭据）：保留原状态，下次 focus 再试。
  if (!eligibility) return "none";

  const mine = isActiveTaskStatus(task.status) || task.status === "interrupted";

  if (eligibility.handedOffAt !== null) {
    // 对方持有。我还当成自己的 → 放手；已经是 handed_off 则幂等不动。
    return mine ? "hand-off" : "none";
  }

  // 对方不持有了。可能是用户在 CloudCLI 上点了「交回」，也可能是那边任务跑完了——
  // 灵妙无法区分，两者都收敛到 interrupted：「没人在驱动，等你接」。
  return task.status === "handed_off" ? "interrupt" : "none";
}

/**
 * `interrupted` 任务多久以内才值得对账。
 *
 * `interrupted` 是长期沉积状态——历史任务会一直停在这里。不设窗的话候选集随
 * 使用时间线性增长，而对账是串行 + 10s 超时：服务挂起时单轮最坏耗时 =
 * 候选数 × 10s，期间 in-flight 守卫一直为真，后续 focus 全被吞掉。
 *
 * 活跃态与 `handed_off` **不**受此限：前者正在跑，后者的归属信息必须一直跟踪。
 */
const INTERRUPTED_RECONCILE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 这个任务值不值得去查一次 eligibility。
 *
 * 排除 codex / happy：接管端点只认 claude（`requireHandoffSession` 校验
 * `row.provider === 'claude'`）。排除无 sessionId：拿 undefined 拼 URL 只会打出 404。
 */
export function shouldReconcileTask(task: Task, now: number = Date.now()): boolean {
  if (task.agent !== "claude") return false;
  if (!task.claudeSessionId) return false;
  if (isActiveTaskStatus(task.status) || task.status === "handed_off") return true;
  if (task.status !== "interrupted") return false;
  const touchedAt = task.updatedAt ?? task.createdAt;
  return now - touchedAt < INTERRUPTED_RECONCILE_WINDOW_MS;
}

/**
 * 窗口重新获得焦点时，与 CloudCLI 对一次账。
 *
 * 为什么是 focus 而不是常驻轮询：对账要回答的是「我离开这段时间里归属变了吗」，
 * 人不在的时候查没有意义，而每轮要为每条会话打一次 HTTP。
 *
 * 自动放手**不询问**：接管是用户自己在手机上点的，灵妙这边没有需要保护的用户意图，
 * 而双写窗口每多开一秒都有丢对话的风险。代价是用户可能正对着终端打字然后进程突然
 * 终止——可接受，因为触发条件就是用户自己在另一端点了接管。但要 toast 告知。
 */
export function useHandoffReconciliation({
  tasks,
  onHandOff,
  onInterrupt,
  onHandBackBlockedReason,
}: {
  tasks: Task[];
  /** 本地放手：SIGTERM 自己的子进程并置 handed_off。不要再 POST /handoff。 */
  onHandOff: (taskId: string) => Promise<void> | void;
  onInterrupt: (taskId: string) => void;
  /**
   * 顺带回报「接回此刻受阻的原因」，供 UI 预先禁用按钮。
   *
   * 对账本来就为每个候选任务查了一次 eligibility，顺手把结论带出来比让面板
   * 再查一遍便宜。值为 i18n key，`null` 表示不受阻。
   */
  onHandBackBlockedReason?: (taskId: string, reasonKey: string | null) => void;
}): void {
  // tasks 在 App.tsx 里高频变化。放进 ref，避免每次变化都重注册 focus 监听。
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const handlersRef = useRef({ onHandOff, onInterrupt, onHandBackBlockedReason });
  handlersRef.current = { onHandOff, onInterrupt, onHandBackBlockedReason };

  // focus 抖动（来回切窗口）不该并发打出多轮请求。
  const inFlightRef = useRef(false);

  useEffect(() => {
    let disposed = false;

    async function reconcileOnce() {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const candidates = tasksRef.current.filter(shouldReconcileTask);
        // 串行：对账是后台动作，没必要为它并发压一串请求。
        for (const task of candidates) {
          if (disposed) return;
          let eligibility: HandoffEligibility | null;
          try {
            eligibility = await invoke<HandoffEligibility | null>(
              "cloudcli_handoff_eligibility",
              { sessionId: cloudCliSessionIdFor(task) },
            );
          } catch {
            // 单条查询失败不影响其他任务，也不弹错误——服务没开是常态。
            continue;
          }
          if (disposed) return;
          // 顺带把「接回受阻」结论回报，供 HandedOffPane 预先禁用按钮。
          handlersRef.current.onHandBackBlockedReason?.(
            task.id,
            deriveHandBackBlockedReason(eligibility),
          );
          switch (reconcileTask(task, eligibility)) {
            case "hand-off":
              await handlersRef.current.onHandOff(task.id);
              break;
            case "interrupt":
              handlersRef.current.onInterrupt(task.id);
              break;
            case "none":
              break;
          }
        }
      } finally {
        inFlightRef.current = false;
      }
    }

    const unlistenPromise = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) void reconcileOnce();
    });

    return () => {
      disposed = true;
      void unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
}
