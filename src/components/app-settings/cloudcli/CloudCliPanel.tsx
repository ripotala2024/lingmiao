import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { APP_SETTINGS_CHANGED_EVENT } from "../types";
import { CLOUDCLI_RESCAN_EVENT, CLOUDCLI_CONNECTION_SAVED_EVENT } from "../../../cloudcliStartup";
import { AccountCard, type HandFillInput } from "./AccountCard";
import { NameSyncCard } from "./NameSyncCard";
import { OpenModeCard } from "./OpenModeCard";
import { RemoteCard } from "./RemoteCard";
import { ServiceCard } from "./ServiceCard";
import type { CloudCliAuthStatus, CloudCliServiceStatus } from "./types";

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

/** 签发 api key 时的名字。带来源便于用户在 CloudCLI 的 key 列表里认出是谁签的。 */
const API_KEY_NAME = "lingmiao";

/**
 * CloudCLI 设置面板（服务、账号、会话与远程连接）。
 *
 * 环境安装和更新由外部 provisioning / Harness Doctor 流程负责。APP 只观察本机
 * 服务、维护账号连接，并提供 CloudCLI 的访问入口。
 *
 * 探测用 `Promise.allSettled`，服务没跑时仍能独立读取本地账号状态。
 */
export function CloudCliPanel() {
  const { t } = useI18n();
  const [service, setService] = useState<CloudCliServiceStatus>(SERVICE_UNKNOWN);
  const [auth, setAuth] = useState<CloudCliAuthStatus>(AUTH_UNKNOWN);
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

  const refresh = useCallback(async () => {
    const [svc, au] = await Promise.allSettled([
      invoke<CloudCliServiceStatus>("cloudcli_service_status"),
      invoke<CloudCliAuthStatus>("cloudcli_auth_status"),
    ]);
    setService(svc.status === "fulfilled" ? svc.value : SERVICE_UNKNOWN);
    setAuth(au.status === "fulfilled" ? au.value : AUTH_UNKNOWN);
    window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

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
    run(() => invoke("cloudcli_start_service", { port: null })).then(() => window.dispatchEvent(new Event(CLOUDCLI_CONNECTION_SAVED_EVENT))).catch((e) =>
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
      ).then(() => { window.dispatchEvent(new Event(CLOUDCLI_CONNECTION_SAVED_EVENT)); }),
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
      ).then(() => { window.dispatchEvent(new Event(CLOUDCLI_CONNECTION_SAVED_EVENT)); }),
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

      <div style={s.hooksPanelCard}>
        <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={() => window.dispatchEvent(new Event(CLOUDCLI_RESCAN_EVENT))}>{t("cloudcli.startup.rescan")}</button>
        <p style={s.hooksPanelHint}>{t("cloudcli.startup.rescanHint")}</p>
      </div>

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
