import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Task } from "../types";

/** `cloudcli_discover_sessions` 的返回。 */
export interface DiscoverReport {
  /** 本轮新建并已落盘的任务。直接并入 state，不必重新读磁盘。 */
  imported: Task[];
  /** 读到的分叉会话总数（含已导入、项目不在灵妙的）。排查「一条都没进来」时看它。 */
  scanned: number;
  /** CloudCLI 的库读不到。不是错误——用户可能根本没装。 */
  unavailable: boolean;
}

/**
 * 把 CloudCLI 网页新建的会话导入成本地任务。
 *
 * **不轮询**：这类会话是用户手动在网页上开的，低频（实测两天 6 条）。轮询换来的只是
 * 一点新鲜度，代价是一份常驻定时器加每次都要读一遍 sqlite。触发点取「启动一次 +
 * 每次切到某个项目」——用户想看到新会话时，动作恰好就是切到那个项目。
 *
 * **导入后的状态会被对账改写，这是预期的**：导入时写 `handed_off`，而
 * `useHandoffReconciliation` 随后会查 CloudCLI 的 `handedOffAt`——为 `null`（那边没
 * 在驱动它，只是存着一条会话）时收敛到 `interrupted`，即「没人在驱动，等你接」。
 * 两个 hook 的分工：这个负责「让它存在」，那个负责「它现在归谁」。
 */
export function useCloudCliDiscovery({
  enabled,
  projectId,
  onImported,
}: {
  /** 为 false 时完全不跑（功能开关关掉、或还没加载完项目）。 */
  enabled: boolean;
  /** 当前项目。变化即触发一轮。`null` 表示还在项目选择页。 */
  projectId: string | null;
  /** 有新任务时回调。入参是已经落盘的任务，调用方只需并入 state。 */
  onImported: (tasks: Task[]) => void;
}): void {
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;

  // 切项目抖动（快速来回点）不该并发压出多轮 sqlite 读取 + 写盘。
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;

    void (async () => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const report = await invoke<DiscoverReport>("cloudcli_discover_sessions");
        if (disposed || report.imported.length === 0) return;
        onImportedRef.current(report.imported);
      } catch {
        // 静默：这是后台的附带动作，没装 CloudCLI 是常态，弹错误只会骚扰用户。
        // 后端对「库读不到」已经返回 unavailable 而不是 Err，走到这里说明是
        // 更意外的情况（命令没注册、序列化失败），那属于开发期问题。
      } finally {
        inFlightRef.current = false;
      }
    })();

    return () => {
      disposed = true;
    };
    // projectId 变化即重跑一轮。
  }, [enabled, projectId]);
}
