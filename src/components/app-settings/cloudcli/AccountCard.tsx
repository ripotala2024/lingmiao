import { useCallback, useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, RefreshCw, XCircle } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { CredentialForm } from "./CredentialForm";
import {
  accountActionAvailability,
  generateStrongPassword,
  type CloudCliAuthStatus,
} from "./types";

export interface HandFillInput {
  baseUrl: string;
  username: string;
  password: string;
}

type Form = "none" | "handFill" | "register";

function StatusIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 size={14} color="var(--accent-success, #2ea043)" />
  ) : (
    <XCircle size={14} color="var(--text-hint)" />
  );
}

/** 账号接入状态的文案 key。未注册 / 中间态 / 已接入 / 凭据失效，四态各有出路不同。 */
function accountStateKey(status: CloudCliAuthStatus): string {
  if (!status.reachable) return "cloudcli.account.serviceDown";
  if (status.needsSetup) return "cloudcli.account.notRegistered";
  if (!status.credentialsSaved) return "cloudcli.account.registeredNoCredentials";
  return status.loginOk === false
    ? "cloudcli.account.credentialsInvalid"
    : "cloudcli.account.connected";
}

/**
 * 卡片四 · 账号与凭据。
 *
 * 四个动作：手填已有账号 / 一键注册 / 签发 api key / 清空重置。
 *
 * 手填是本批次的核心交付：CloudCLI 是单用户硬锁，已经用官方桌面版或终端注册过的
 * 用户会卡在「needsSetup=false 但灵妙不知道密码」的中间态，而仅有的替代出路是清空
 * 重置（毁掉已有账号与两万多条会话索引）。
 */
export function AccountCard({
  status,
  busy,
  onRegister,
  onHandFill,
  onCreateApiKey,
  onReset,
  onRefresh,
}: {
  status: CloudCliAuthStatus;
  busy: boolean;
  onRegister: (input: HandFillInput) => Promise<void>;
  onHandFill: (input: HandFillInput) => Promise<void>;
  onCreateApiKey: () => Promise<string>;
  onReset: () => Promise<string>;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const avail = accountActionAvailability(status);

  const [form, setForm] = useState<Form>("none");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [error, setError] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [backupPath, setBackupPath] = useState("");
  const [registeredPassword, setRegisteredPassword] = useState("");

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
  };

  const closeForm = useCallback(() => {
    setForm("none");
    setUsername("");
    setPassword("");
    setBaseUrl("");
    setError("");
  }, []);

  const openHandFill = () => {
    setForm("handFill");
    setError("");
    setUsername("");
    setPassword("");
    setBaseUrl("");
  };

  const openRegister = () => {
    setForm("register");
    setError("");
    setUsername("");
    // 密码当场生成：注册是一次性动作，提前生成才能在提交前让用户看到并复制。
    setPassword(generateStrongPassword());
    setBaseUrl("");
  };

  const submit = useCallback(async () => {
    setError("");
    const input = { baseUrl, username, password };
    try {
      if (form === "register") {
        await onRegister(input);
        // 密码只此一次能看到（我们生成的），注册成功后继续呈现供保存。
        setRegisteredPassword(password);
      } else {
        await onHandFill(input);
      }
      closeForm();
      onRefresh();
    } catch (e) {
      // 表单保持打开：校验失败时用户要能改密码重试，关掉就得重填一遍。
      setError(String(e));
    }
  }, [baseUrl, username, password, form, onRegister, onHandFill, closeForm, onRefresh]);

  const createKey = useCallback(async () => {
    setError("");
    setApiKey("");
    try {
      setApiKey(await onCreateApiKey());
    } catch (e) {
      setError(String(e));
    }
  }, [onCreateApiKey]);

  const doReset = useCallback(async () => {
    setError("");
    setConfirmingReset(false);
    try {
      setBackupPath(await onReset());
      setRegisteredPassword("");
      setApiKey("");
      onRefresh();
    } catch (e) {
      setError(String(e));
    }
  }, [onReset, onRefresh]);

  const connected = status.credentialsSaved && status.loginOk !== false;
  // 没接入时手填是这张卡的主动作；已接入时它只是「改密码」的入口。
  const handFillBtnStyle = connected ? s.hooksPanelSecondaryBtn : s.hooksPanelPrimaryBtn;

  return (
    <div style={s.hooksPanelCard}>
      <div style={s.hooksPanelRow}>
        <StatusIcon ok={connected && status.reachable} />
        <span>{t(accountStateKey(status))}</span>
      </div>

      {/* 显示实际连的地址：不显示的话，「账号建在 A、请求打 B」这类
          地址错配用户无从发现。 */}
      {status.baseUrl ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.account.connectedTo")}</span>
          <span style={s.cloudcliMonoText}>{status.baseUrl}</span>
        </div>
      ) : null}

      {form === "none" ? (
        <div style={s.hooksPanelActions}>
          {avail.canRegister ? (
            <button
              type="button"
              style={busy ? { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled } : s.hooksPanelPrimaryBtn}
              disabled={busy}
              onClick={openRegister}
            >
              {t("cloudcli.account.register")}
            </button>
          ) : null}
          {avail.canHandFill ? (
            // 已接入时手填降为次要样式：它仍然可用（改密码的唯一入口），但不该
            // 和「签发 key」等主动作抢视觉权重——浏览器核对时发现已接入状态下
            // 它是满色 primary，像在催用户再填一次。
            <button
              type="button"
              style={
                busy
                  ? { ...handFillBtnStyle, ...s.hooksPanelBtnDisabled }
                  : handFillBtnStyle
              }
              disabled={busy}
              onClick={openHandFill}
            >
              {t(connected ? "cloudcli.account.changeCredentials" : "cloudcli.account.handFill")}
            </button>
          ) : null}
          <button
            type="button"
            style={
              avail.canCreateApiKey && !busy
                ? s.hooksPanelSecondaryBtn
                : { ...s.hooksPanelSecondaryBtn, ...s.hooksPanelBtnDisabled }
            }
            disabled={!avail.canCreateApiKey || busy}
            title={avail.canCreateApiKey ? undefined : t("cloudcli.account.needsCredentialsHint")}
            onClick={createKey}
          >
            {t("cloudcli.account.createApiKey")}
          </button>
          <button
            type="button"
            style={
              avail.canReset && !busy
                ? s.hooksPanelDangerBtn
                : { ...s.hooksPanelDangerBtn, ...s.hooksPanelBtnDisabled }
            }
            disabled={!avail.canReset || busy}
            title={avail.canReset ? undefined : t("cloudcli.account.resetNeedsServiceHint")}
            onClick={() => setConfirmingReset(true)}
          >
            {t("cloudcli.account.reset")}
          </button>
          <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onRefresh}>
            <RefreshCw size={12} />
            {t("cloudcli.service.refresh")}
          </button>
        </div>
      ) : (
        <CredentialForm
          mode={form}
          username={username}
          password={password}
          baseUrl={baseUrl}
          busy={busy}
          onUsernameChange={setUsername}
          onPasswordChange={setPassword}
          onBaseUrlChange={setBaseUrl}
          onSubmit={submit}
          onCancel={closeForm}
        />
      )}

      {registeredPassword ? (
        <div style={s.cloudcliSecretBox}>
          <div style={s.hooksPanelRow}>
            <AlertTriangle size={14} color="var(--warning)" />
            <span>{t("cloudcli.account.savePasswordHint")}</span>
          </div>
          <div style={s.hooksPanelSubRow}>
            <span style={s.cloudcliMonoText}>{registeredPassword}</span>
            <button
              type="button"
              style={s.cloudcliInlineIconBtn}
              title={t("cloudcli.common.copy")}
              onClick={() => copy(registeredPassword)}
            >
              <Copy size={12} />
            </button>
          </div>
        </div>
      ) : null}

      {apiKey ? (
        <div style={s.cloudcliSecretBox}>
          <div style={s.hooksPanelSubRow}>
            <span style={s.cloudcliMonoText}>{apiKey}</span>
            <button
              type="button"
              style={s.cloudcliInlineIconBtn}
              title={t("cloudcli.common.copy")}
              onClick={() => copy(apiKey)}
            >
              <Copy size={12} />
            </button>
          </div>
          <span style={s.hooksPanelHint}>{t("cloudcli.account.apiKeyScopeHint")}</span>
        </div>
      ) : null}

      {confirmingReset ? (
        <div style={s.cloudcliSecretBox}>
          <div style={s.cloudcliWarnRow}>
            <AlertTriangle size={14} color="var(--warning)" />
            <span>{t("cloudcli.reset.warning")}</span>
          </div>
          <div style={s.hooksPanelActions}>
            <button type="button" style={s.hooksPanelDangerBtn} disabled={busy} onClick={doReset}>
              {t("cloudcli.account.confirmReset")}
            </button>
            <button
              type="button"
              style={s.hooksPanelSecondaryBtn}
              disabled={busy}
              onClick={() => setConfirmingReset(false)}
            >
              {t("cloudcli.common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {backupPath ? (
        <div style={s.hooksPanelSubRow}>
          <span style={s.hooksPanelRowSpacer} />
          <span>{t("cloudcli.reset.backupSaved")}</span>
          {/* 路径单独成节点：插进文案里会连带被折行，用户要复制它去找备份。 */}
          <span style={s.cloudcliMonoText}>{backupPath}</span>
          <button
            type="button"
            style={s.cloudcliInlineIconBtn}
            title={t("cloudcli.common.copy")}
            onClick={() => copy(backupPath)}
          >
            <Copy size={12} />
          </button>
        </div>
      ) : null}

      {error ? <div style={s.hooksPanelErrorRow}>{t(error)}</div> : null}
    </div>
  );
}
