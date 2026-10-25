import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { OPEN_AGENT_UPGRADE_EVENT, type AgentUpgradeDetail } from "../types";
import { AccountCard, type HandFillInput } from "./AccountCard";
import { InstallCard } from "./InstallCard";
import { NodeCard } from "./NodeCard";
import { ServiceCard } from "./ServiceCard";
import type {
  CloudCliAuthStatus,
  CloudCliEnvStatus,
  CloudCliInstallPlan,
  CloudCliServiceStatus,
} from "./types";

/** 探测失败时的降级值。服务没跑是常态（Review Focus 1），不是错误态。 */
const SERVICE_UNKNOWN: CloudCliServiceStatus = {
  running: false,
  pid: null,
  host: null,
  port: null,
  url: null,
  lanUrls: [],
  ownedByUs: false,
  version: null,
};

const AUTH_UNKNOWN: CloudCliAuthStatus = {
  reachable: false,
  needsSetup: null,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "",
};

/**
 * env 探测失败时的降级值。三个 probe 字段都空 → 两张卡片都显示「没装」。
 *
 * 显示「没装」而不是「探测失败」是刻意的：`probeFailed` 的语义是「有路径但读不出
 * 版本」，那是后端确实探到了东西。前端整路失败时我们连路径都没有，没有依据声称
 * 「找到了」。
 */
const ENV_UNKNOWN: CloudCliEnvStatus = {
  node: { path: null, version: null, probeFailed: false },
  cloudcli: { path: null, version: null, probeFailed: false },
  nodeSatisfied: false,
  minNodeMajor: 22,
  packageManagers: [],
};

/**
 * plan 探测失败时的降级值。`nodeCommands` 为空 → `canAutoInstallNode` 返回 false，
 * 界面落到第三层（文档链接 + 可复制的提示词），不给点下去什么都不发生的按钮
 * （Review Focus 5）。
 */
const PLAN_UNKNOWN: CloudCliInstallPlan = {
  nodeCommands: [],
  cloudcliCommand: { label: "cloudcli.install.install", command: "" },
  updateCommand: { label: "cloudcli.install.update", command: "" },
  diagnosticPrompt: "",
  docsUrl: "https://www.npmjs.com/package/@cloudcli-ai/cloudcli",
};

/** 签发 api key 时的名字。带来源便于用户在 CloudCLI 的 key 列表里认出是谁签的。 */
const API_KEY_NAME = "lingmiao";

/**
 * CloudCLI 设置面板（四卡片）。
 *
 * **卡片顺序即依赖顺序**：没 node 装不了 cloudcli，没 cloudcli 起不了服务，服务不跑
 * 配不了账号。顺序错了用户会从最下面开始试，一路撞禁用按钮。
 *
 * 探测用 `Promise.allSettled` 而非 `Promise.all`：服务没跑时 auth 探测照样该出结果
 * （`credentialsSaved` 只看本地文件），一个失败就整个面板空白是不能接受的。
 *
 * npm latest 直接走 `fetch_latest_agent_version`，不经 `useAgentLatestVersion`——
 * 那个 hook 的 `UpgradeAgent` 是 `"claude" | "codex" | "happy"` 的联合类型，且
 * `triggerUpgrade` 里有 claude 专属分支，改它会牵动 `HappyPanel` 与
 * `agent-upgrade.test.tsx`。走底层命令照样继承它的 15 分钟缓存与 8s 超时。
 */
export function CloudCliPanel() {
  const { t } = useI18n();
  const [service, setService] = useState<CloudCliServiceStatus>(SERVICE_UNKNOWN);
  const [auth, setAuth] = useState<CloudCliAuthStatus>(AUTH_UNKNOWN);
  const [env, setEnv] = useState<CloudCliEnvStatus>(ENV_UNKNOWN);
  const [plan, setPlan] = useState<CloudCliInstallPlan>(PLAN_UNKNOWN);
  const [latest, setLatest] = useState<string | null>(null);
  const [checkingLatest, setCheckingLatest] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [promptCopied, setPromptCopied] = useState(false);

  const refresh = useCallback(async () => {
    // 环境与安装计划走**同一个命令**：计划是探测结果的纯函数，分两个命令会让
    // 每次刷新把 `which` + `--version` 跑两轮，而代价最大的恰是「工具没装」那条路
    // （每次 miss 触发一次交互登录 shell，实测四次合计 4.3s）。
    const [envPlan, svc, au] = await Promise.allSettled([
      invoke<[CloudCliEnvStatus, CloudCliInstallPlan]>("cloudcli_env_and_plan"),
      invoke<CloudCliServiceStatus>("cloudcli_service_status"),
      invoke<CloudCliAuthStatus>("cloudcli_auth_status"),
    ]);
    // 各自 fulfilled 才覆盖，失败的那一路保持降级值而非清空另一路。
    setEnv(envPlan.status === "fulfilled" ? envPlan.value[0] : ENV_UNKNOWN);
    setPlan(envPlan.status === "fulfilled" ? envPlan.value[1] : PLAN_UNKNOWN);
    setService(svc.status === "fulfilled" ? svc.value : SERVICE_UNKNOWN);
    setAuth(au.status === "fulfilled" ? au.value : AUTH_UNKNOWN);
    // 刷新后重新呈现复制结果，否则那条提示会永久留在面板上（#5）。
    setPromptCopied(false);
  }, []);

  /** 查 npm latest。离线是常态——失败就把 latest 留 null，卡片据此不下结论。 */
  const checkLatest = useCallback(async () => {
    setCheckingLatest(true);
    try {
      setLatest(await invoke<string>("fetch_latest_agent_version", { agent: "cloudcli" }));
    } catch {
      setLatest(null);
    } finally {
      setCheckingLatest(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    checkLatest();
  }, [refresh, checkLatest]);

  /**
   * 把安装命令送进内嵌 shell。
   *
   * 为什么不在 Rust 里 spawn：`npm install -g` 在非 nvm 环境要 sudo，而 Rust spawn 的
   * stdin 是 `null`，密码提示无处输入，表现为永久卡住而不是报错；nvm 本身是 shell
   * function，Rust 根本调不到；10 分钟的编译需要实时输出，而内嵌 shell 本来就是实时的。
   *
   * 代价是拿不到退出码与完成信号。所以这里置 busy 只为防连点（Review Focus 7），
   * 真正的判据是用户点刷新后的探测结果——装上了版本号就会变。
   */
  const runCommand = useCallback(
    (command: string) => {
      if (!command) return;
      setBusy(true);
      window.dispatchEvent(
        new CustomEvent<AgentUpgradeDetail>(OPEN_AGENT_UPGRADE_EVENT, { detail: { command } }),
      );
      // 内嵌 shell 不回报完成，busy 只能靠超时自解；否则按钮永久禁用。
      window.setTimeout(() => setBusy(false), 3000);
    },
    [],
  );

  /**
   * 第二层降级：把诊断提示词交给 claude。**复制到剪贴板，不送进 shell。**
   *
   * `ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")` 把字节写进 PTY，
   * 不做任何转义。提示词是多行 markdown，送进去会被 shell 逐行当命令执行，
   * 其中的反引号（`` `@cloudcli-ai/cloudcli` ``）还会触发命令替换。
   */
  /** 界面上存在任何会派发 shell 命令的按钮时，才提示「命令送到当前项目的终端」。 */
  const needsInstallAction =
    (!env.node.path && plan.nodeCommands.length > 0) || !env.cloudcli.path;

  const askClaude = useCallback(() => {
    if (!plan.diagnosticPrompt) return;
    navigator.clipboard?.writeText(plan.diagnosticPrompt).catch(() => {});
    setPromptCopied(true);
  }, [plan.diagnosticPrompt]);

  /** 动作统一的 busy / 错误 / 重新探测包装。失败向上抛，供卡片内表单自己呈现。 */
  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      setError("");
      setBusy(true);
      try {
        return await action();
      } finally {
        setBusy(false);
        await refresh();
      }
    },
    [refresh],
  );

  const startService = useCallback(() => {
    run(() => invoke("cloudcli_start_service", { port: null })).catch((e) => setError(String(e)));
  }, [run]);

  const stopService = useCallback(() => {
    run(() => invoke("cloudcli_stop_service")).catch((e) => setError(String(e)));
  }, [run]);

  // 下面三个把错误抛回卡片：它们各自有表单或确认框要在原地显示失败原因。
  const handFill = useCallback(
    (input: HandFillInput) =>
      run(() =>
        invoke<void>("cloudcli_verify_and_save_credentials", {
          baseUrl: input.baseUrl,
          username: input.username,
          password: input.password,
        }),
      ),
    [run],
  );

  const register = useCallback(
    (input: HandFillInput) =>
      run(() =>
        // baseUrl 必须一起传：注册地址与写盘地址不一致会让账号建在一处、
        // 之后的请求打到另一处，而两边都没有报错。
        invoke<void>("cloudcli_register", {
          baseUrl: input.baseUrl,
          username: input.username,
          password: input.password,
        }),
      ),
    [run],
  );

  const createApiKey = useCallback(
    () => run(() => invoke<string>("cloudcli_create_api_key", { keyName: API_KEY_NAME })),
    [run],
  );

  const reset = useCallback(() => run(() => invoke<string>("cloudcli_reset")), [run]);

  return (
    <div style={s.hooksPanelBody}>
      <div>
        <label style={s.hooksPanelLabel}>{t("appSettings.cloudcli")}</label>
        <p style={s.hooksPanelHint}>{t("appSettings.cloudcli.description")}</p>
      </div>

      <NodeCard
        env={env}
        plan={plan}
        busy={busy}
        onRunCommand={runCommand}
        onAskClaude={askClaude}
        onRefresh={refresh}
      />

      <InstallCard
        env={env}
        plan={plan}
        latest={latest}
        checkingLatest={checkingLatest}
        busy={busy}
        nodeReady={env.nodeSatisfied}
        onRunCommand={runCommand}
        onAskClaude={askClaude}
        onRefresh={refresh}
      />

      {promptCopied ? (
        <div style={s.hooksPanelHint}>{t("cloudcli.degrade.promptCopied")}</div>
      ) : null}

      {/* `OPEN_AGENT_UPGRADE_EVENT` 的接收方是 `ProjectPage`，而它只在用户点开过项目
          后才挂载（`App.tsx` 的 `mountedProjects.map`，初值空数组）。所以冷启动后直接
          从项目选择页进设置点安装，事件派发出去无人监听、完全静默。另外监听器是每个
          `ProjectPage` 实例各挂一个且回调无 `visible` 判断，开多个项目时命令会在每个
          终端各跑一遍。两条都是既有缺陷（claude/codex 升级与 happy 登录同样命中），
          本批次只在文案上说清命令会送到哪里，不改事件机制（超范围）。
          修复提示词：`docs/superpowers/prompts/fix-agent-upgrade-event-no-receiver.md` */}
      {needsInstallAction ? (
        <div style={s.hooksPanelHint}>{t("cloudcli.install.needsProjectHint")}</div>
      ) : null}

      <ServiceCard
        status={service}
        busy={busy}
        onStart={startService}
        onStop={stopService}
        onRefresh={refresh}
      />

      <AccountCard
        status={auth}
        busy={busy}
        onRegister={register}
        onHandFill={handFill}
        onCreateApiKey={createApiKey}
        onReset={reset}
        onRefresh={refresh}
      />

      {error ? <div style={s.hooksPanelErrorRow}>{t(error)}</div> : null}
    </div>
  );
}
