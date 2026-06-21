import { memo } from "react";
import type { PluginInfo } from "../../../types";
import s from "../../../styles";

function PluginRowInner({
  plugin,
  busy,
  onAction,
  onRefresh,
}: {
  plugin: PluginInfo;
  busy: boolean;
  onAction: (name: string, action: "install" | "enable" | "disable") => void;
  onRefresh: (name: string, hard: boolean) => void;
}) {
  const badge = !plugin.installed
    ? { text: "未安装", color: "var(--text-secondary)" }
    : plugin.enabled
      ? { text: "已启用", color: "#3fb950" }
      : { text: "已禁用", color: "var(--text-secondary)" };

  return (
    <div style={s.pluginRow}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 13, color: "var(--text-primary)" }}>{plugin.name}</span>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
          {plugin.version ? `v${plugin.version}` : "—"}
        </span>
      </div>
      <span style={{ fontSize: 11, color: badge.color, minWidth: 48 }}>{badge.text}</span>
      {plugin.installed ? (
        <>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onRefresh(plugin.name, false)}>
            更新
          </button>
          <button
            style={s.lingmiaoBtn}
            disabled={busy}
            onClick={() => {
              if (window.confirm(`硬重置「${plugin.name}」会卸载该插件、删除其缓存目录再重装。确定继续？`)) {
                onRefresh(plugin.name, true);
              }
            }}
          >
            硬重置
          </button>
        </>
      ) : null}
      {!plugin.installed ? (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "install")}>
          安装
        </button>
      ) : plugin.enabled ? (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "disable")}>
          禁用
        </button>
      ) : (
        <button style={s.lingmiaoBtn} disabled={busy} onClick={() => onAction(plugin.name, "enable")}>
          启用
        </button>
      )}
    </div>
  );
}

export const PluginRow = memo(PluginRowInner);
