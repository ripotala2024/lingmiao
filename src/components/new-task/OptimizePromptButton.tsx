import { useState } from "react";
import { Sparkles, Loader } from "lucide-react";
import s from "../../styles";

export interface OptimizePromptButtonProps {
  disabled: boolean;
  /** 读当前编辑区正文；返回 null 表示没内容可优化 */
  getBody: () => string | null;
  optimize: (raw: string) => Promise<string>;
  /** 优化结果回写编辑区（调用方负责保住 slash 头与 badge） */
  onOptimized: (text: string) => void;
}

/**
 * 「优化提示词」按钮：原先长在快捷技能弹窗里，弹窗去掉后独立出来，
 * 直接作用于编辑区当前正文——与「模板写进编辑区」的新交互保持一致。
 */
export function OptimizePromptButton({
  disabled,
  getBody,
  optimize,
  onOptimized,
}: OptimizePromptButtonProps) {
  const [running, setRunning] = useState(false);

  async function handleClick() {
    if (running) return;
    const body = getBody();
    if (!body) return;
    setRunning(true);
    try {
      const out = await optimize(body);
      // 空结果或原样返回（优化失败兜底）时不动编辑区，避免把内容抹成空
      if (out.trim() && out.trim() !== body.trim()) onOptimized(out.trim());
    } finally {
      setRunning(false);
    }
  }

  return (
    <button
      type="button"
      className="optimize-prompt-btn"
      style={s.optimizePromptBtn}
      disabled={disabled || running}
      title="让智能体把当前提示词改写得更清晰"
      onClick={handleClick}
    >
      {running ? (
        <Loader size={13} className="spin" />
      ) : (
        <Sparkles size={13} />
      )}
      <span>{running ? "优化中…" : "优化提示词"}</span>
    </button>
  );
}
