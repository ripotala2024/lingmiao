import { isActiveTaskStatus, type Task, type TaskStatus } from "./types";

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
