import { isActiveTaskStatus, type Task, type TaskStatus } from "./types";

/** 活跃态集合，用于判断一条迟到的状态事件是否该被当前状态挡掉。 */
const LIVE_STATUSES: readonly TaskStatus[] = [
  "pending",
  "running",
  "input_required",
  "awaiting_review",
  "detached",
];

/**
 * 后端送来的状态变更该不该被忽略。
 *
 * 两种来源状态要挡住迟到的活跃态事件：
 *
 * - `detached`：终端断开但 PTY 还活着，agent 继续产出事件，但用户看到的应该是
 *   「已断开」而不是跳回运行中。
 * - `handed_off`：转走后子进程还要跑约 0.5s 的 cleanup，而我们**刻意不摘 pty**
 *   （摘了 cleanup 会写阻塞、registry 删不掉）。于是 `event_watcher::emit_active_status`
 *   的 `child_handles` 守卫在这段窗口里仍为真，一个迟到的 hook 事件就能把状态
 *   覆盖回 `running`/`awaiting_review`，并让 `updateTaskStatus` 把 `handedOffAt`
 *   擦成 `undefined`——归属信息丢失。卡在决策点切走（设计文档验收第 4 条）正好
 *   会走这条路径：最后状态是 `input_required`，一个 `Stop` 事件就能穿过去重。
 *
 * 不挡 `interrupted` / `done` / `failed` / `cancelled`：那是 `handed_off` 的合法出口。
 */
export function shouldIgnoreTaskStatusTransition(
  current: TaskStatus,
  next: TaskStatus,
): boolean {
  if (current === "detached") {
    return next === "running" || next === "input_required" || next === "awaiting_review";
  }
  if (current === "handed_off") {
    return LIVE_STATUSES.includes(next);
  }
  return false;
}

/**
 * 启动时把上次退出残留的任务状态归一化：活跃态任务若还有活子进程就标 detached
 * （终端断了但 PTY 还在），否则标 interrupted（没人在驱动，等用户 resume）。
 */
export function normalizeInterruptedTasksOnStartup(
  tasks: Task[],
  activeTaskIds: Set<string>,
): {
  tasks: Task[];
  changedProjectIds: Set<string>;
} {
  const interruptedAt = Date.now();
  const changedProjectIds = new Set<string>();
  const normalized = tasks.map((task) => {
    // handed_off 的形状恰好是「非活跃 + 可能无活子进程」，而归属信息只存在这个状态里。
    // 不显式跳过，将来有人把它加进 isActiveTaskStatus 就会被静默改写成 interrupted。
    if (task.status === "handed_off") return task;

    const hasLiveChild = activeTaskIds.has(task.id);
    if (!isActiveTaskStatus(task.status) && !(task.status === "interrupted" && hasLiveChild)) {
      return task;
    }

    if (hasLiveChild) {
      if (task.status === "detached") return task;
      changedProjectIds.add(task.projectId);
      return {
        ...task,
        status: "detached" as TaskStatus,
        updatedAt: interruptedAt,
        attentionRequestedAt: task.attentionRequestedAt ?? interruptedAt,
      };
    }

    if (task.status === "interrupted") return task;
    changedProjectIds.add(task.projectId);
    return {
      ...task,
      status: "interrupted" as TaskStatus,
      updatedAt: interruptedAt,
      attentionRequestedAt: task.attentionRequestedAt ?? interruptedAt,
    };
  });

  return { tasks: normalized, changedProjectIds };
}
