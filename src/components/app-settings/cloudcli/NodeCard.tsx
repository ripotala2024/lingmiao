import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { DegradeActions } from "./DegradeActions";
import {
  canAutoInstallNode,
  nodeCardState,
  type CloudCliEnvStatus,
  type CloudCliInstallPlan,
} from "./types";

/**
 * 卡片一 · Node 环境（Spec A §5.1）。
 *
 * 四态各自的呈现，差异都有具体原因：
 * - `ok`：绿勾 + 版本 + 路径，**不给任何安装动作**
 * - `missing`：红叉 + `DegradeActions` 全开（可自动装）
 * - `outdated`：黄警 + 实际版本与要求下限 + `copyOnly` 的 `DegradeActions`
 *   （**绝不自动切版本**，见 `canAutoInstallNode` 的注释）
 * - `probeFailed`：黄警 + 路径 + 刷新按钮，**不给安装**（状态未知时不该动环境）
 */
export function NodeCard({
  env,
  plan,
  busy,
  onRunCommand,
  onAskClaude,
  onRefresh,
}: {
  env: CloudCliEnvStatus;
  plan: CloudCliInstallPlan;
  busy: boolean;
  onRunCommand: (command: string) => void;
  onAskClaude: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const state = nodeCardState(env);
  const canInstall = canAutoInstallNode(env, plan);

  return (
    <div style={s.hooksPanelCard}>
      <div style={s.hooksPanelRow}>
        {state === "ok" ? (
          <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
        ) : state === "missing" ? (
          <XCircle size={14} color="var(--text-hint)" />
        ) : (
          <AlertTriangle size={14} color="var(--warning)" />
        )}
        <span>{t(`cloudcli.node.state.${state}`)}</span>
      </div>

      {env.node.version ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.node.version", { version: env.node.version })}</span>
        </div>
      ) : null}

      {env.node.path ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span style={s.cloudcliMonoText}>{env.node.path}</span>
        </div>
      ) : null}

      {/* 「版本不够」必须说清差多少——只说「版本不够」用户不知道要装哪个版本。 */}
      {state === "outdated" ? (
        <>
          <div style={s.hooksPanelSubRow}>
            <span style={s.hooksPanelRowSpacer} />
            <span style={s.hooksPanelVersionLow}>
              {t("cloudcli.node.requires", { major: env.minNodeMajor })}
            </span>
          </div>
          <div style={s.cloudcliWarnRow}>
            <AlertTriangle size={14} color="var(--warning)" />
            <span>{t("cloudcli.node.switchWarning")}</span>
          </div>
        </>
      ) : null}

      {state === "missing" ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.node.requires", { major: env.minNodeMajor })}</span>
        </div>
      ) : null}

      {/* 装完 node 却仍显示「没装」的出路（Review Focus 3）：login_shell_path() 是
          OnceLock，应用启动时解析一次，新路径不在缓存里。不写这句，用户的合理反应
          是再装一遍。 */}
      {state === "missing" ? (
        <div style={s.hooksPanelHint}>{t("cloudcli.node.restartHint")}</div>
      ) : null}

      {state === "probeFailed" ? (
        <div style={s.hooksPanelActions}>
          <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onRefresh}>
            <RefreshCw size={12} />
            {t("cloudcli.node.refresh")}
          </button>
        </div>
      ) : null}

      {state === "missing" || state === "outdated" ? (
        <DegradeActions
          commands={plan.nodeCommands}
          prompt={plan.diagnosticPrompt}
          docsUrl={plan.docsUrl}
          busy={busy}
          copyOnly={!canInstall}
          onRunCommand={onRunCommand}
          onAskClaude={onAskClaude}
        />
      ) : null}
    </div>
  );
}
