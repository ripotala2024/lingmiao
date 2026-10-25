import { Copy, ExternalLink, Sparkles } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { useShellCommandReceiverAvailable } from "../shellCommandEvent";
import type { InstallCommand } from "./types";

/**
 * Spec A §3.5 的三层降级，**并列呈现**而非「失败后才出现」。
 *
 * 为什么并列：安装动作走内嵌 shell（见 `install.rs` 模块注释），灵妙拿不到退出码，
 * 所以没有「失败」这个可触发的时刻。做成随时可点——用户在 shell 里看到报错后自己点。
 *
 * 三层对应三组动作：
 * 1. 命令按钮（点击送进内嵌 shell）
 * 2. 「交给 Claude」+「复制诊断提示词」
 * 3. 命令串明文（供复制）+ 官方文档链接
 *
 * `copyOnly` 把第一层硬性关掉，用于 node「版本不够」态——那里**绝不能**自动执行
 * （切 node 版本会让当前版本下的全局包集体消失）。做成 prop 而不是靠调用方不传
 * `onRunCommand`，是因为后者在后续改动里容易失守。
 *
 * 第一层还有一个与 `copyOnly` 无关的禁用条件：**没有项目在前台时没有终端能跑命令**
 * （见 `shellCommandEvent.ts`）。那种状态下按钮禁用 + title 说明原因，第二三层（复制
 * 命令串 / 交给 Claude / 官方文档）照常可用——它们不依赖终端。
 */
export function DegradeActions({
  commands,
  prompt,
  docsUrl,
  busy,
  copyOnly = false,
  onRunCommand,
  onAskClaude,
}: {
  commands: InstallCommand[];
  prompt: string;
  docsUrl: string;
  busy: boolean;
  copyOnly?: boolean;
  onRunCommand: (command: string) => void;
  onAskClaude: () => void;
}) {
  const { t } = useI18n();
  const canRun = useShellCommandReceiverAvailable();
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
  };

  return (
    <>
      {/* 第三层的一半：命令串明文。无论哪种模式都给，用户可以自己复制走。 */}
      {commands.map((c) => (
        <div key={c.command} style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span style={s.cloudcliMonoText}>{c.command}</span>
          <button
            type="button"
            style={s.cloudcliInlineIconBtn}
            title={t("cloudcli.common.copy")}
            onClick={() => copy(c.command)}
          >
            <Copy size={12} />
          </button>
        </div>
      ))}

      {/* 禁用按钮上的 title 多数浏览器不触发（鼠标事件被吞），所以原因另给一行可见
          文案。只在确实有执行按钮的时候给——copyOnly 态没有按钮，这句会无所指。 */}
      {!copyOnly && !canRun && commands.length > 0 ? (
        <div style={s.hooksPanelHint}>{t("shellCommand.needsOpenProject")}</div>
      ) : null}

      <div style={s.hooksPanelActions}>
        {/* 第一层：自动执行。copyOnly 时整组不渲染。 */}
        {!copyOnly &&
          commands.map((c) => (
            <button
              key={c.command}
              type="button"
              style={
                busy || !canRun
                  ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
                  : s.hooksPanelPrimaryBtn
              }
              disabled={busy || !canRun}
              title={canRun ? undefined : t("shellCommand.needsOpenProject")}
              onClick={() => onRunCommand(c.command)}
            >
              {t(c.label)}
            </button>
          ))}

        {/* 第二层：交给 Claude。只要有提示词就始终可点。
            提示词为空（探测拿不到计划）时整组不渲染——「复制提示词」会静默复制一个
            空串，用户粘进 Claude 里什么都没有，比没有这个按钮更糟。 */}
        {prompt ? (
          <>
            <button
              type="button"
              style={busy ? { ...s.hooksPanelSecondaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelSecondaryBtn}
              disabled={busy}
              title={t("cloudcli.degrade.askClaudeHint")}
              onClick={onAskClaude}
            >
              <Sparkles size={12} />
              {t("cloudcli.degrade.askClaude")}
            </button>
            <button
              type="button"
              style={s.hooksPanelSecondaryBtn}
              title={t("cloudcli.degrade.copyPromptHint")}
              onClick={() => copy(prompt)}
            >
              <Copy size={12} />
              {t("cloudcli.degrade.copyPrompt")}
            </button>
          </>
        ) : null}

        {/* 第三层的另一半：官方文档。 */}
        <a style={s.cloudcliDocsLink} href={docsUrl} target="_blank" rel="noreferrer">
          <ExternalLink size={12} />
          {t("cloudcli.degrade.docs")}
        </a>
      </div>
    </>
  );
}
