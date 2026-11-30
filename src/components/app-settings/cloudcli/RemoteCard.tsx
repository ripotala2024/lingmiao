import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { APP_SETTINGS_CHANGED_EVENT } from "../types";
import { Info } from "lucide-react";
import { useI18n } from "../../../i18n";
import s from "../../../styles";
import { RemoteForm } from "./RemoteForm";
import {
  canOpenRemote,
  remoteStatusLabelKey,
  type CloudCliRemote,
  type RemoteDraft,
  type RemoteHealth,
  type RemoteProbeState,
} from "./remoteState";

/**
 * 卡片六：用户自备的远程 CloudCLI 服务器（Spec A §5.4）。
 *
 * **插在 `OpenModeCard` 之后**。卡片顺序即依赖顺序（node → 安装 → 服务 → 账号 →
 * 打开方式），而远程条目**不依赖前面任何一张**——它既不需要本机 node、也不需要本机
 * 服务。放最后是因为它是「另一台机器的事」，混在本机卡片中间会让人以为前面那些
 * 对它也适用。
 *
 * **远程条目能做的只有两件**：探连通性与版本、一键打开 + 自动登录。安装 / 更新 /
 * 服务启停 / 清空重置一律不可用，原因是灵妙只能在本机执行命令（§4 硬约束）。
 * 那四个动作本就属于本机卡片二三四，所以这里用**一行说明**表达，不渲染四个灰按钮——
 * 四个点不动的按钮比一句话更让人困惑，且会把远程卡片撑到和本机面板一样长。
 */
export function RemoteCard({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  const [remotes, setRemotes] = useState<CloudCliRemote[]>([]);
  const [probes, setProbes] = useState<Record<string, RemoteProbeState>>({});
  const [healths, setHealths] = useState<Record<string, RemoteHealth | null>>({});
  const [editing, setEditing] = useState<CloudCliRemote | null | undefined>(undefined);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /**
   * 失败原因（i18n key）。**这张卡片必须有自己的错误行**，与 `AccountCard` 同形状。
   *
   * 后端为这些路径专门产出了 i18n key（`webview.rs` 把 `launch_token_for` 的错误
   * 原样冒泡，`auth.rs` 分类成 `badCredentials` / `unreachable`）。把它丢掉的后果是
   * 「用户点一台在线机器的打开，密码是错的 → 没有窗口、没有提示、状态行还写着在线」
   * ——与「点了什么都没发生」无法区分。右栏入口会 toast 同一个错误，所以同一个失败
   * 在一处有说法、在另一处静默，更让人困惑。
   */
  const [error, setError] = useState("");

  /**
   * 探一台。**各自降级**：一台关机不该影响别的条目的显示。
   */
  const probeOne = useCallback(async (id: string) => {
    setProbes((p) => ({ ...p, [id]: "probing" }));
    try {
      const h = await invoke<RemoteHealth>("cloudcli_remote_health", { id });
      setHealths((m) => ({ ...m, [id]: h }));
      setProbes((p) => ({ ...p, [id]: h.reachable ? "online" : "offline" }));
    } catch {
      setHealths((m) => ({ ...m, [id]: null }));
      setProbes((p) => ({ ...p, [id]: "offline" }));
    }
  }, []);

  /**
   * 列表 + **并行**探测。串行的话 N 台机器里有一台关机就要等 N×4 秒
   * （`REMOTE_PROBE_TIMEOUT` 是 4 秒）。
   */
  const reload = useCallback(async () => {
    let list: CloudCliRemote[];
    try {
      const got = await invoke<CloudCliRemote[]>("cloudcli_list_remotes");
      // **形状要验**，不只是 catch：命令没注册 / IPC 形状变了会 resolve 一个
      // 非数组，而 `list.map` 的 TypeError 会被 ErrorBoundary 吃成整页空白——
      // 用户丢掉的是 node / 安装 / 服务 / 账号四张卡片，而根因只是远程列表读不到。
      list = Array.isArray(got) ? got : [];
    } catch {
      list = [];
    }
    setRemotes(list);
    await Promise.allSettled(list.map((r) => probeOne(r.id)));
  }, [probeOne]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /**
   * 打开一台。**不能是 `void invoke(...)`**：那样丢掉的是后端专门为这条路径产出的
   * 原因（凭据不对 / 机器不可达），而用户看到的是「点了什么都没发生」。
   */
  const handleOpen = useCallback(async (id: string) => {
    setError("");
    try {
      await invoke("cloudcli_open_window", { target: id });
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const handleSubmit = useCallback(
    async (draft: RemoteDraft) => {
      setSaving(true);
      setError("");
      try {
        const id = await invoke<string>("cloudcli_save_remote", {
          id: editing?.id ?? null,
          name: draft.name.trim(),
          baseUrl: draft.baseUrl.trim(),
          username: draft.username.trim(),
          password: draft.password,
        });
        window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
        setEditing(undefined);
        await reload();
        // 保存后立刻探一次并显示结果——这是对「远程保存不做 login 校验」的补偿：
        // 用户至少能看到我们有没有连上那台机器。
        await probeOne(id);
      } catch (e) {
        // **表单保持打开**：关掉用户就得从头再填一遍。Rust 的
        // `normalize_remote_address` 与前端 `addressUsable` 是两份独立实现
        // （`tauri::Url` vs `new URL`），这行错误正是「哪天分叉了」唯一会显示出来的地方。
        setError(String(e));
      } finally {
        setSaving(false);
        window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
      }
    },
    [editing, reload, probeOne],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setSaving(true);
      setError("");
      try {
        await invoke("cloudcli_delete_remote", { id });
        window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
        setConfirmingDelete(null);
        await reload();
      } catch (e) {
        // 删除失败必须说出来：用户点的是「确认删除」，静默失败会让他以为条目没了。
        setError(String(e));
      } finally {
        // **关窗口不挂在删除成功之后**：窗口里是一个持有 7 天 JWT 的 webview，而
        // 用户刚刚按了「确认删除」。删除失败（磁盘满、权限）时把窗口留着，就是
        // 「用户以为访问已撤销而那个页面还活着」。两件事的目标都是「别再让那个页面
        // 用着这份凭据」，所以不该互相依赖；`cloudcli_close_window` 本身是幂等的。
        try {
          await invoke("cloudcli_close_window", { target: id });
        } catch {
          // 关窗口失败不覆盖上面那条更要紧的原因。窗口关不掉是 Tauri 侧的事，
          // 用户能自己点红灯关掉；删除失败才是他需要知道的。
        }
        setSaving(false);
        window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT));
      }
    },
    [reload],
  );

  const disabled = busy || saving;

  return (
    <div style={s.hooksPanelCard}>
      <label style={s.hooksPanelLabel}>{t("cloudcli.remote.title")}</label>
      <span style={s.hooksPanelHint}>{t("cloudcli.remote.subtitle")}</span>

      {remotes.length === 0 ? (
        <span style={s.hooksPanelHint}>{t("cloudcli.remote.empty")}</span>
      ) : (
        <div style={s.cloudcliRemoteList}>
          {remotes.map((r) => {
            const state = probes[r.id] ?? "probing";
            const openable = canOpenRemote(state) && !disabled;
            const version = healths[r.id]?.version;
            return (
              <div key={r.id} style={s.cloudcliRemoteRow}>
                <div style={s.cloudcliRemoteMeta}>
                  <span style={s.cloudcliRemoteName}>{r.name}</span>
                  <span style={s.cloudcliRemoteAddr}>{r.baseUrl}</span>
                </div>
                <span
                  style={s.cloudcliRemoteStatus}
                  className="cloudcli-remote-status"
                  data-state={state}
                >
                  {t(remoteStatusLabelKey(state, healths[r.id] ?? null))}
                  {state === "online" && version ? ` · ${version}` : ""}
                </span>
                <div style={s.cloudcliRemoteActions}>
                  <button
                    type="button"
                    style={
                      openable
                        ? s.hooksPanelSecondaryBtn
                        : { ...s.hooksPanelSecondaryBtn, ...s.hooksPanelBtnDisabled }
                    }
                    disabled={!openable}
                    onClick={() => void handleOpen(r.id)}
                  >
                    {t("cloudcli.remote.open")}
                  </button>
                  <button
                    type="button"
                    style={s.hooksPanelSecondaryBtn}
                    disabled={disabled}
                    onClick={() => setEditing(r)}
                  >
                    {t("cloudcli.remote.edit")}
                  </button>
                  <button
                    type="button"
                    style={s.hooksPanelSecondaryBtn}
                    disabled={disabled}
                    onClick={() => setConfirmingDelete(r.id)}
                  >
                    {t("cloudcli.remote.delete")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 删除要二次确认：删掉就要重新输密码，而密码我们不回传、用户可能也没留着。 */}
      {confirmingDelete ? (
        <div style={s.cloudcliSecretBox}>
          <span style={s.hooksPanelHint}>{t("cloudcli.remote.deleteWarning")}</span>
          <div style={s.hooksPanelActions}>
            <button
              type="button"
              style={s.hooksPanelPrimaryBtn}
              disabled={disabled}
              onClick={() => void handleDelete(confirmingDelete)}
            >
              {t("cloudcli.remote.confirmDelete")}
            </button>
            <button
              type="button"
              style={s.hooksPanelSecondaryBtn}
              disabled={disabled}
              onClick={() => setConfirmingDelete(null)}
            >
              {t("cloudcli.common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {editing !== undefined ? (
        <RemoteForm
          // **key 不可省**：`RemoteForm` 用 `useState(entry?.name ?? "")` 播种草稿，
          // 那只在挂载时跑一次。不换 key 的话「不取消就去编辑另一条」会让表单继续
          // 显示上一条的值，而提交带的是新条目的 id——新条目被整体覆盖成旧条目的
          // 名字/地址/用户名，两行指向同一台机器。空密码还会走「沿用原密码」分支，
          // 于是它保留自己的密码却穿着别人的地址，是一组用户没输入过的凭据配对。
          key={editing?.id ?? "new"}
          entry={editing}
          busy={disabled}
          onSubmit={(d) => void handleSubmit(d)}
          onCancel={() => setEditing(undefined)}
        />
      ) : (
        <div style={s.hooksPanelActions}>
          <button
            type="button"
            style={s.hooksPanelSecondaryBtn}
            disabled={disabled}
            onClick={() => setEditing(null)}
          >
            {t("cloudcli.remote.add")}
          </button>
        </div>
      )}

      {/* §5.4：不能做的动作要说明原因而不是隐藏——隐藏会让用户以为功能缺失。 */}
      <div style={s.cloudcliWarnRow}>
        <Info size={13} strokeWidth={2} />
        <span>{t("cloudcli.remote.localOnlyActions")}</span>
      </div>

      {/* 后端错误串是纯 i18n key（不拼状态码），直接 t() 即可。 */}
      {error ? <div style={s.hooksPanelErrorRow}>{t(error)}</div> : null}
    </div>
  );
}
