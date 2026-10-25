import { useI18n } from "../../../i18n";
import s from "../../../styles";

/**
 * 手填接入与一键注册共用的凭据表单。
 *
 * 两种模式的差别只在密码一栏：手填要用户输入已有密码，注册则展示我们生成的强密码
 * （只读 + 可复制，因为它只此一次能看到）。其余字段与校验完全一致，合成一个组件
 * 避免两处各写一遍提交禁用条件。
 */
export function CredentialForm({
  mode,
  username,
  password,
  baseUrl,
  busy,
  onUsernameChange,
  onPasswordChange,
  onBaseUrlChange,
  onSubmit,
  onCancel,
}: {
  mode: "handFill" | "register";
  username: string;
  password: string;
  baseUrl: string;
  busy: boolean;
  onUsernameChange: (v: string) => void;
  onPasswordChange: (v: string) => void;
  onBaseUrlChange: (v: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const registering = mode === "register";
  // 注册模式的密码由我们生成，不会为空，所以只需校验用户名。
  const submittable = !busy && username.trim().length > 0 && password.length > 0;

  return (
    <div style={s.cloudcliForm}>
      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-username">
          {t("cloudcli.account.username")}
        </label>
        <input
          id="cloudcli-username"
          aria-label={t("cloudcli.account.username")}
          style={s.happyEnvInput}
          value={username}
          autoComplete="off"
          placeholder={t("cloudcli.account.usernamePlaceholder")}
          onChange={(e) => onUsernameChange(e.target.value)}
        />
      </div>

      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-password">
          {t("cloudcli.account.password")}
        </label>
        <input
          id="cloudcli-password"
          aria-label={t("cloudcli.account.password")}
          style={s.happyEnvInput}
          // 注册模式下密码是生成的，设为只读防止用户改成弱密码后忘了改动过
          type={registering ? "text" : "password"}
          readOnly={registering}
          value={password}
          autoComplete="off"
          onChange={(e) => onPasswordChange(e.target.value)}
        />
        {registering ? (
          <span style={s.hooksPanelHint}>{t("cloudcli.account.generatedPasswordHint")}</span>
        ) : null}
      </div>

      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-base-url">
          {t("cloudcli.account.baseUrl")}
        </label>
        <input
          id="cloudcli-base-url"
          aria-label={t("cloudcli.account.baseUrl")}
          style={s.happyEnvInput}
          value={baseUrl}
          autoComplete="off"
          placeholder={t("cloudcli.account.baseUrlPlaceholder")}
          onChange={(e) => onBaseUrlChange(e.target.value)}
        />
      </div>

      <div style={s.hooksPanelActions}>
        <button
          type="button"
          style={
            submittable
              ? s.hooksPanelPrimaryBtn
              : { ...s.hooksPanelPrimaryBtn, ...s.hooksPanelBtnDisabled }
          }
          disabled={!submittable}
          onClick={onSubmit}
        >
          {t(registering ? "cloudcli.account.doRegister" : "cloudcli.account.verifyAndSave")}
        </button>
        <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onCancel}>
          {t("cloudcli.common.cancel")}
        </button>
      </div>
    </div>
  );
}
