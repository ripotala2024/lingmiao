import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { dispatchShellCommand } from "../shellCommandEvent";
import { APP_SETTINGS_CHANGED_EVENT } from "../types";
import { AccountCard, type HandFillInput } from "./AccountCard";
import { InstallCard } from "./InstallCard";
import { NameSyncCard } from "./NameSyncCard";
import { NodeCard } from "./NodeCard";
import { OpenModeCard } from "./OpenModeCard";
import { RemoteCard } from "./RemoteCard";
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
  // 灵妙私有发布清单。**不是 npm 包页面**——那会把用户引去装上游官版，
  // 而官版装上不报错、只是会话接管功能静默缺失。
  docsUrl:
    "https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/versions.json",
};

/** 签发 api key 时的名字。带来源便于用户在 CloudCLI 的 key 列表里认出是谁签的。 */
const API_KEY_NAME = "lingmiao";

/**
 * CloudCLI 设置面板（五卡片）。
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
  /**
   * 服务启停的失败原因，**单独一个 state**，渲染进 `ServiceCard` 自己的错误行。
   *
   * 不复用下面那个面板级 `error`：那一行排在六张卡片之后，启动失败时它出现在远程
   * 服务器卡片下面，设置对话框里要往下滚才看得到。而用户点的按钮在第三张卡片上，
   * 那里毫无变化 ——「点了没反应」与成功无法区分。
   *
   * 也不能两处都显示同一个 state：那样账号卡片的失败会连带在服务卡片上冒一条
   * 无关的错误。每个动作的失败只出现在触发它的那张卡片里。
   */
  const [serviceError, setServiceError] = useState("");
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
    // 广播给右栏入口（`CloudCliLaunchButton`）。它只在 `visible` 翻转或收到这个
    // 事件时重新探测，而设置对话框挂在同一个 `ProjectPage` 里（TaskPanel →
    // SidebarFooterActions），开关对话框时 `visible` 不变。
    //
    // 不广播的后果不只是「状态过时」：入口的过时状态是 **disabled**，而禁用的按钮
    // 点不出 click、也就拿不到 toast。用户照 tooltip 说的去启动服务、连好账号、
    // 关掉对话框，回来发现按钮还是灰的、tooltip 还是那句——tooltip 让他做的那件
    // 事，恰好是不会刷新它的那件事。
    //
    // 复用这个既有事件而不另开一个：它的其它监听者（`TerminalView`、
    // `terminalCopyHelper`、`NewTaskView`、`ShortcutsPanel`）收到后只是各自重读一次
    // `load_app_settings`，幂等且便宜，而面板刷新只在打开面板与用户点刷新时发生。
    // 换成专用事件要新增一个常量与一处监听，收益不抵这点开销。
    window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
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
  const runCommand = useCallback((command: string) => {
    // 送不出去（没有项目在前台）时不置 busy——那会让按钮白禁用 3 秒，而命令并没跑。
    // 界面上这种状态下按钮本就是禁用的，这里只是不依赖那个前提。
    if (!dispatchShellCommand(command)) return;
    setBusy(true);
    // 内嵌 shell 不回报完成，busy 只能靠超时自解；否则按钮永久禁用。
    window.setTimeout(() => setBusy(false), 3000);
  }, []);

  /**
   * 第二层降级：把诊断提示词交给 claude。**复制到剪贴板，不送进 shell。**
   *
   * `ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")` 把字节写进 PTY，
   * 不做任何转义。提示词是多行 markdown，送进去会被 shell 逐行当命令执行，
   * 其中的反引号（`` `@cloudcli-ai/cloudcli` ``）还会触发命令替换。
   */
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

  // 启停的失败落到 `ServiceCard` 自己的错误行（见 `serviceError` 注释）。
  // 成功时清掉上一次的错误，否则那条失败会一直留在卡片上。
  const startService = useCallback(() => {
    setServiceError("");
    run(() => invoke("cloudcli_start_service", { port: null })).catch((e) =>
      setServiceError(String(e)),
    );
  }, [run]);

  const stopService = useCallback(() => {
    setServiceError("");
    run(() => invoke("cloudcli_stop_service")).catch((e) => setServiceError(String(e)));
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

      {/* 「命令送到哪个终端」的说明现在由 `DegradeActions` 在按钮旁边就地给出，且只在
          真的没有项目在前台（按钮因此禁用）时才出现。原先那句是无条件提示，在已经开着
          项目、命令本来就能跑的时候同样显示，属于不成立的告警。 */}

      <ServiceCard
        status={service}
        busy={busy}
        error={serviceError}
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

      {/*
        卡片五。**排在账号之后**：改名端点走 `authenticateToken`，没凭据点下去
        必然失败。`canSync` 的判据是「凭据存过盘」而不是 `loginOk`——后者在服务
        没跑时是 null，而那正是用户最可能先配好账号、稍后再同步的时刻。
      */}
      <NameSyncCard busy={busy} canSync={auth.credentialsSaved} />

      <OpenModeCard busy={busy} />

      {/*
        卡片六。**不依赖前面任何一张**（既不需要本机 node、也不需要本机服务），
        放最后是因为它是「另一台机器的事」——混在本机卡片中间会让人以为前面那些
        对它也适用。与 `OpenModeCard` 同形状：自持状态，只接 busy。
      */}
      <RemoteCard busy={busy} />

      {error ? <div style={s.hooksPanelErrorRow}>{t(error)}</div> : null}
    </div>
  );
}
