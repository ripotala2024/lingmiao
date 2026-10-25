import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { AccountCard, type HandFillInput } from "./AccountCard";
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
 * CloudCLI 设置面板（批次 1：服务 + 账号两张卡片）。
 *
 * 探测用 `Promise.allSettled` 而非 `Promise.all`：服务没跑时 auth 探测照样该出结果
 * （`credentialsSaved` 只看本地文件），一个失败就整个面板空白是不能接受的。
 *
 * 后续批次会往这里加卡片一（Node 环境）与卡片二（CloudCLI 安装/更新）。
 */
export function CloudCliPanel() {
  const { t } = useI18n();
  const [service, setService] = useState<CloudCliServiceStatus>(SERVICE_UNKNOWN);
  const [auth, setAuth] = useState<CloudCliAuthStatus>(AUTH_UNKNOWN);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const [svc, au] = await Promise.allSettled([
      invoke<CloudCliServiceStatus>("cloudcli_service_status"),
      invoke<CloudCliAuthStatus>("cloudcli_auth_status"),
    ]);
    // 各自 fulfilled 才覆盖，失败的那一路保持降级值而非清空另一路。
    setService(svc.status === "fulfilled" ? svc.value : SERVICE_UNKNOWN);
    setAuth(au.status === "fulfilled" ? au.value : AUTH_UNKNOWN);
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
