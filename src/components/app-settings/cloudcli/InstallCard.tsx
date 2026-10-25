import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { DegradeActions } from "./DegradeActions";
import {
  cloudcliUpdateAvailable,
  installCardState,
  type CloudCliEnvStatus,
  type CloudCliInstallPlan,
} from "./types";

/**
 * 卡片二 · CloudCLI 安装 / 更新（Spec A §5.1）。
 *
 * 三处不显眼但要紧的行为：
 * - **node 不达标时安装按钮禁用而非隐藏**，title 说明原因。`better-sqlite3` 要本地
 *   编译，node 版本不对会在半路失败；隐藏按钮会让用户以为功能缺失（沿用批次 1 做法）。
 * - **latest 未知时既不说「已是最新」也不说「要更新」**。查 latest 是网络请求，离线是
 *   常态。闪一下假结论比什么都不说更糟。
 * - **busy 期间禁用并提示去内嵌终端看进度**（Review Focus 7）。安装耗时 >10 分钟且走
 *   内嵌 shell，灵妙拿不到完成信号——不置 busy 会被连点出好几个并发 `npm install`
 *   抢同一个全局目录。
 */
export function InstallCard({
  env,
  plan,
  latest,
  checkingLatest,
  busy,
  nodeReady,
  onRunCommand,
  onAskClaude,
  onRefresh,
}: {
  env: CloudCliEnvStatus;
  plan: CloudCliInstallPlan;
  latest: string | null;
  checkingLatest: boolean;
  busy: boolean;
  nodeReady: boolean;
  onRunCommand: (command: string) => void;
  onAskClaude: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const state = installCardState(env);
  const local = env.cloudcli.version;
  // latest 未知（查询中或失败）时不下任何结论。
  const latestKnown = !checkingLatest && !!latest;
  // 计划探测失败时命令是空串（`PLAN_UNKNOWN`）。空命令的按钮点下去什么都不发生，
  // 还会把 busy 置 3 秒连带把刷新按钮变灰——比没有按钮更糟（Review Focus 5）。
  const hasCommand = !!plan.cloudcliCommand.command;
  const updatable =
    latestKnown && !!plan.updateCommand.command && cloudcliUpdateAvailable(local, latest);
  const upToDate = latestKnown && state === "installed" && !updatable;

  return (
    <div style={s.hooksPanelCard}>
      <div style={s.hooksPanelRow}>
        {state === "installed" ? (
          <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
        ) : state === "missing" ? (
          <XCircle size={14} color="var(--text-hint)" />
        ) : (
          <AlertTriangle size={14} color="var(--warning)" />
        )}
        <span>{t(`cloudcli.install.state.${state}`)}</span>
      </div>

      {local ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.install.localVersion", { version: local })}</span>
        </div>
      ) : null}

      {env.cloudcli.path ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span style={s.cloudcliMonoText}>{env.cloudcli.path}</span>
        </div>
      ) : null}

      {latestKnown ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.install.latestVersion", { version: latest as string })}</span>
        </div>
      ) : null}

      {upToDate ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.install.upToDate")}</span>
        </div>
      ) : null}

      {/* 耗时与原因写在卡片上，不然用户会在第 3 分钟以为卡死了。 */}
      {state !== "installed" || updatable ? (
        <div style={s.hooksPanelHint}>{t("cloudcli.install.slowHint")}</div>
      ) : null}

      {busy ? <div style={s.hooksPanelHint}>{t("cloudcli.install.inShellHint")}</div> : null}

      {/* 探测不到安装计划这件事要说出来。静静少几个按钮会让用户以为功能缺失，
          而 `PLAN_UNKNOWN` 的命令是空串——给出来就是个点下去什么都不发生的按钮
          （Review Focus 5）。 */}
      {!hasCommand ? (
        <div style={s.cloudcliWarnRow}>
          <AlertTriangle size={14} color="var(--warning)" />
          <span>{t("cloudcli.install.planFailed")}</span>
        </div>
      ) : null}

      <div style={s.hooksPanelActions}>
        {state === "missing" && hasCommand ? (
          <button
            type="button"
            style={
              nodeReady && !busy
                ? s.hooksPanelPrimaryBtn
                : { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
            }
            disabled={!nodeReady || busy}
            title={nodeReady ? undefined : t("cloudcli.install.needsNode")}
            onClick={() => onRunCommand(plan.cloudcliCommand.command)}
          >
            {t("cloudcli.install.install")}
          </button>
        ) : null}

        {updatable ? (
          <button
            type="button"
            style={
              nodeReady && !busy
                ? s.hooksPanelPrimaryBtn
                : { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
            }
            disabled={!nodeReady || busy}
            title={nodeReady ? undefined : t("cloudcli.install.needsNode")}
            onClick={() => onRunCommand(plan.updateCommand.command)}
          >
            {t("cloudcli.install.update")}
          </button>
        ) : null}

        <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onRefresh}>
          <RefreshCw size={12} />
          {t("cloudcli.install.refresh")}
        </button>
      </div>

      {/* 装不上时的出路。已装且最新的情况下不堆这些按钮。
          **算不出命令时也要渲染**：`DegradeActions` 内部已按 commands / prompt 各自
          隐藏会执行或会复制空串的按钮，而官方文档链接不依赖探测——它是第三层的底，
          而 `planFailed` 的文案明说「照下面的官方文档手动装」。整组关掉等于界面
          承诺了一个不存在的东西。 */}
      {state === "missing" ? (
        <DegradeActions
          commands={hasCommand ? [plan.cloudcliCommand] : []}
          prompt={plan.diagnosticPrompt}
          docsUrl={plan.docsUrl}
          busy={busy}
          copyOnly
          onRunCommand={onRunCommand}
          onAskClaude={onAskClaude}
        />
      ) : null}
    </div>
  );
}
