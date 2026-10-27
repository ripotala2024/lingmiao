/**
 * 会话名同步的纯判定：一轮同步的结果怎么向用户说人话。
 *
 * 抽成模块的理由与 `remoteState.ts` 相同——每条规则都有一个错法会静默误导：
 * 把「对方还没索引到」说成失败，会让一次正常的回填显示成几十条出错，用户据此
 * 去排查一个不存在的问题。
 *
 * **挑哪些任务该同步的逻辑在 Rust 侧**（`names.rs::collect_from_disk`），不在这里：
 * 设置对话框拿不到任务列表，而前端的 `tasks` 只含已加载项目的任务——冷启动后
 * 没打开过项目时那是空数组，而磁盘上有八百条。
 */

/** 与 Rust `NameSyncReport` 对应。 */
export interface NameSyncReport {
  total: number;
  renamed: number;
  /** CloudCLI 侧查不到该会话。不是失败——会话文件可能已清理，或 watcher 还没索引到。 */
  skipped: number;
  failed: number;
  firstError: string | null;
}

/**
 * 一轮同步该怎么向用户报告。返回 i18n key 与插值。
 *
 * **四种结局分开说**，不合成一句「完成 N 条」：
 * - 没有可同步的 → 多数是用户还没跑过 claude 任务，说「完成 0 条」像是出了错；
 * - 全部成功 → 只报条数；
 * - 有跳过的 → 要说清跳过不等于失败，否则用户会去排查一个不存在的问题；
 * - 有失败的 → 必须带上第一条原因。`void invoke(...)` 吞掉错误时用户看到的是
 *   「点了什么都没发生」，与成功无法区分。
 */
export function describeNameSyncReport(
  report: NameSyncReport,
): { key: string; params: Record<string, string | number> } {
  if (report.total === 0) {
    return { key: "cloudcli.names.nothingToSync", params: {} };
  }
  if (report.failed > 0) {
    return {
      key: "cloudcli.names.partialFailure",
      params: {
        renamed: report.renamed,
        failed: report.failed,
        error: report.firstError ?? "",
      },
    };
  }
  if (report.skipped > 0) {
    return {
      key: "cloudcli.names.doneWithSkips",
      params: { renamed: report.renamed, skipped: report.skipped },
    };
  }
  return { key: "cloudcli.names.done", params: { renamed: report.renamed } };
}

/** 失败了吗——决定用错误行还是提示行呈现。 */
export function nameSyncFailed(report: NameSyncReport): boolean {
  return report.failed > 0;
}
