import { useState } from "react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { remoteFormErrorKey, type CloudCliRemote, type RemoteDraft } from "./remoteState";

/**
 * 单台远程机的表单（名字 / 地址 / 用户名 / 密码）。
 *
 * **不与 `CredentialForm` 合并**：那个组件的两个模式（手填 / 注册）共享「同一台机器的
 * 同一个账号」这个语境，字段是 username / password / baseUrl 三个，`baseUrl` 的占位符
 * 写着「留空则跟随正在运行的服务」。远程表单多一个**必填的名字**、`baseUrl` 必填且
 * 不允许留空（没有「正在运行的服务」可跟随），而且提交后要触发 health 探测。合并会在
 * `CredentialForm` 里塞进第三个 mode 和两处 `mode === "remote"` 的条件字段，而那个组件
 * 正是为了「避免两处各写一遍提交禁用条件」才抽出来的。
 */
export function RemoteForm({
  entry,
  busy,
  onSubmit,
  onCancel,
}: {
  /** null = 新建。编辑时密码框起始为空，含义是「不改密码」。 */
  entry: CloudCliRemote | null;
  busy: boolean;
  onSubmit: (draft: RemoteDraft) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const isNew = entry === null;
  const [draft, setDraft] = useState<RemoteDraft>({
    name: entry?.name ?? "",
    baseUrl: entry?.baseUrl ?? "",
    username: entry?.username ?? "",
    password: "",
  });

  const errorKey = remoteFormErrorKey(draft, isNew);
  const submittable = !busy && errorKey === null;
  const set = (k: keyof RemoteDraft) => (v: string) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <div style={s.cloudcliForm}>
      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-remote-name">
          {t("cloudcli.remote.name")}
        </label>
        <input
          id="cloudcli-remote-name"
          aria-label={t("cloudcli.remote.name")}
          style={s.happyEnvInput}
          value={draft.name}
          autoComplete="off"
          placeholder={t("cloudcli.remote.namePlaceholder")}
          onChange={(e) => set("name")(e.target.value)}
        />
      </div>

      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-remote-base-url">
          {t("cloudcli.remote.baseUrl")}
        </label>
        <input
          id="cloudcli-remote-base-url"
          aria-label={t("cloudcli.remote.baseUrl")}
          style={s.happyEnvInput}
          value={draft.baseUrl}
          autoComplete="off"
          placeholder={t("cloudcli.remote.baseUrlPlaceholder")}
          onChange={(e) => set("baseUrl")(e.target.value)}
        />
      </div>

      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-remote-username">
          {t("cloudcli.remote.username")}
        </label>
        <input
          id="cloudcli-remote-username"
          aria-label={t("cloudcli.remote.username")}
          style={s.happyEnvInput}
          value={draft.username}
          autoComplete="off"
          onChange={(e) => set("username")(e.target.value)}
        />
      </div>

      <div style={s.happyEnvRow}>
        <label style={s.happyEnvLabel} htmlFor="cloudcli-remote-password">
          {t("cloudcli.remote.password")}
        </label>
        <input
          id="cloudcli-remote-password"
          aria-label={t("cloudcli.remote.password")}
          style={s.happyEnvInput}
          type="password"
          value={draft.password}
          autoComplete="off"
          // 编辑态说明留空的含义——我们从不把密码回传给前端，所以这里本来就是空的。
          placeholder={t(isNew ? "" : "cloudcli.remote.passwordKeepHint")}
          onChange={(e) => set("password")(e.target.value)}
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
          onClick={() => onSubmit(draft)}
        >
          {t("cloudcli.remote.save")}
        </button>
        <button type="button" style={s.hooksPanelSecondaryBtn} disabled={busy} onClick={onCancel}>
          {t("cloudcli.common.cancel")}
        </button>
        {/* 错误挨着提交按钮：禁用按钮的 title 多数浏览器不触发，原因必须另给一行可见文案。 */}
        {errorKey ? <span style={s.hooksPanelHint}>{t(errorKey)}</span> : null}
      </div>
    </div>
  );
}
