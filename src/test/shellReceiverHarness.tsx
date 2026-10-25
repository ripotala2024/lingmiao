import { useCallback } from "react";
import { useShellCommandReceiver } from "../components/app-settings/shellCommandEvent";

/**
 * 测试夹具：扮演一个可见的 `ProjectPage`，让设置面板里「会送命令进终端」的按钮处于
 * 可用态。
 *
 * 为什么需要它：那些按钮现在要求存在一个可见的接收端才可点（没有项目在前台时终端
 * 不存在，见 `shellCommandEvent.ts`）。只渲染面板的测试默认落在「没有接收端」那一侧，
 * 想测可用态就得把接收端一起挂上。
 */
export function ShellReceiverHarness({
  children,
  onCommand,
}: {
  children: React.ReactNode;
  onCommand?: (command: string) => void;
}) {
  const handle = useCallback((command: string) => onCommand?.(command), [onCommand]);
  return (
    <>
      <Receiver onCommand={handle} />
      {children}
    </>
  );
}

function Receiver({ onCommand }: { onCommand: (command: string) => void }) {
  useShellCommandReceiver({ enabled: true, onCommand });
  return null;
}
