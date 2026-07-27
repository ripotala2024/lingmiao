import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MarketplaceStatus, LingmiaoCmdResult } from "../../types";
import { PluginRow } from "./lingmiao-market/PluginRow";
import { useToast } from "../Toast";
import s from "../../styles";

interface SyncSummary {
  total: number;
  ok: number;
  failed: number;
  failures: string[];
}

// claude-mem 能力已内置到 aib 插件，市场里不再单独展示，避免用户误装重复组件
const HIDDEN_PLUGINS = new Set(["claude-mem@thedotmack"]);

export function LingmiaoMarketplacePanel() {
  const [data, setData] = useState<MarketplaceStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [forceRefresh, setForceRefresh] = useState(false);
  const { showToast } = useToast();
  const logBoxRef = useRef<HTMLPreElement>(null);

  const refresh = useCallback(() => {
    invoke<MarketplaceStatus>("lingmiao_plugin_status")
      .then(setData)
      .catch((e) => setLogs((l) => [...l, `状态读取失败: ${String(e)}`]));
  }, []);

  useEffect(() => {
    refresh();
    const un = listen<{ label: string; ok: boolean; detail: string }>("lingmiao-market-progress", (e) => {
      // 实时进度行：显示当前正在处理的步骤
      setProgress(`${e.payload.ok ? "✓" : "✗"} ${e.payload.label}`);
      setLogs((l) => [
        ...l,
        `${e.payload.ok ? "✓" : "✗"} ${e.payload.label}${e.payload.detail ? `: ${e.payload.detail.slice(0, 200)}` : ""}`,
      ]);
    });
    return () => {
      un.then((f) => f());
    };
  }, [refresh]);

  // 日志更新后自动滚到底，让最新进度始终可见
  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs]);

  // 插件升级会删掉旧版本目录，settings.json 里写死的 statusLine 路径随即失效，
  // 而 aib 自身的 SessionStart hook 只能在下个会话才自愈。这里更新完立刻校正。
  // 独立于灵妙凭证：凭证缺失时 applyLingmiao 会整段跳过，不能把校正挂在它里面。
  const repairStatusline = useCallback(async () => {
    try {
      const r = await invoke<{ changed: boolean; pluginVersion: string }>("repair_aib_statusline");
      if (r.changed) {
        setLogs((l) => [...l, `✓ 状态栏已切到 aib ${r.pluginVersion}`]);
      }
    } catch (e) {
      setLogs((l) => [...l, `· 状态栏版本校正失败（已忽略）: ${String(e).slice(0, 160)}`]);
    }
  }, []);

  const onAction = useCallback(
    async (plugin: string, action: "install" | "enable" | "disable") => {
      setBusy(true);
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_plugin_action", { req: { plugin, action } });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${action} ${plugin}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        showToast(r.ok ? `${action} ${plugin} 成功` : `${action} ${plugin} 失败: ${r.stderr.slice(0, 120)}`, r.ok ? "success" : "error");
        // 安装会落下新版本目录，statusLine 需跟着指到新版本
        if (r.ok && action === "install") await repairStatusline();
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${action} ${plugin}: ${String(e)}`]);
        showToast(`${action} ${plugin} 失败: ${String(e)}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [refresh, showToast, repairStatusline],
  );

  // 市场/插件更新成功后自动一键应用灵妙设置（刷新 ~/.claude/settings.json）。
  // 凭证缺失返回 false 视为“已跳过”，失败仅静默追加日志、不打断、不弹错误 toast。
  const autoApplyLingmiao = useCallback(async () => {
    try {
      const applied = await invoke<boolean>("apply_lingmiao_claude_config_auto");
      setLogs((l) => [
        ...l,
        applied ? "✓ 已自动应用灵妙设置（settings.json 已刷新）" : "· 跳过应用灵妙设置：未配置 API Key / 序列号",
      ]);
    } catch (e) {
      setLogs((l) => [...l, `· 自动应用灵妙设置失败（已忽略）: ${String(e).slice(0, 160)}`]);
    }
    await repairStatusline();
  }, [repairStatusline]);

  const marketRefresh = useCallback(
    async (name: string, hard: boolean) => {
      if (hard && !window.confirm(`硬重置市场「${name}」会先移除再添加并删除其缓存，期间该市场下已安装插件会被卸载。确定继续？`)) {
        return;
      }
      setBusy(true);
      const verb = hard ? "硬重置市场" : "更新市场";
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_marketplace_refresh", { name, hard });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${verb} ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        showToast(r.ok ? `${verb} ${name} 成功` : `${verb} ${name} 失败: ${r.stderr.slice(0, 120)}`, r.ok ? "success" : "error");
        if (r.ok) await autoApplyLingmiao();
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${verb} ${name}: ${String(e)}`]);
        showToast(`${verb} ${name} 失败: ${String(e)}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [refresh, showToast, autoApplyLingmiao],
  );

  const pluginRefresh = useCallback(
    async (name: string, hard: boolean) => {
      setBusy(true);
      const verb = hard ? "硬重置插件" : "更新插件";
      try {
        const r = await invoke<LingmiaoCmdResult>("lingmiao_plugin_refresh", { plugin: name, hard });
        setLogs((l) => [...l, `${r.ok ? "✓" : "✗"} ${verb} ${name}: ${r.ok ? "成功" : r.stderr.slice(0, 200)}`]);
        showToast(r.ok ? `${verb} ${name} 成功` : `${verb} ${name} 失败: ${r.stderr.slice(0, 120)}`, r.ok ? "success" : "error");
        if (r.ok) await autoApplyLingmiao();
        refresh();
      } catch (e) {
        setLogs((l) => [...l, `✗ ${verb} ${name}: ${String(e)}`]);
        showToast(`${verb} ${name} 失败: ${String(e)}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [refresh, showToast, autoApplyLingmiao],
  );

  const syncAll = useCallback(async () => {
    // 清缓存模式会卸载所有市场插件再重装，操作前确认
    if (forceRefresh) {
      const ok = window.confirm(
        "「清除缓存重新拉取」会移除所有市场并重新 clone，期间已安装插件会被卸载后由同步流程重装，耗时更长。确定继续？",
      );
      if (!ok) return;
    }
    setBusy(true);
    setLogs([]);
    setProgress(forceRefresh ? "清除缓存并重新拉取…" : "开始同步…");
    try {
      const r = await invoke<SyncSummary>("lingmiao_sync_marketplaces", { force: forceRefresh });
      await autoApplyLingmiao();
      refresh();
      if (r.failed === 0) {
        showToast(`同步完成：${r.ok}/${r.total} 全部成功`, "success");
      } else {
        showToast(
          `同步完成：成功 ${r.ok}/${r.total}，失败 ${r.failed}（${r.failures.join("、")}）`,
          "warning",
        );
      }
    } catch (e) {
      setLogs((l) => [...l, `✗ 同步失败: ${String(e)}`]);
      showToast(`同步失败: ${String(e)}`, "error");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [refresh, showToast, forceRefresh, autoApplyLingmiao]);

  return (
    <div style={s.lingmiaoPanelBody}>
      <div style={s.lingmiaoInputRow}>
        <div style={{ flex: 1 }}>
          <div style={s.lingmiaoSectionTitle}>插件市场</div>
        </div>
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: 12,
            color: "var(--text-secondary)",
            cursor: busy ? "not-allowed" : "pointer",
            userSelect: "none",
          }}
          title="移除所有市场并重新 clone（彻底刷新，耗时更长，会重装插件）"
        >
          <input
            type="checkbox"
            checked={forceRefresh}
            disabled={busy}
            onChange={(e) => setForceRefresh(e.target.checked)}
          />
          清除缓存重新拉取
        </label>
        <button style={s.lingmiaoBtn} disabled={busy} onClick={syncAll}>
          {busy ? "处理中…" : "更新全部 + 同步"}
        </button>
      </div>

      {busy && progress && (
        <div
          style={{
            fontSize: 12,
            color: "var(--text-secondary)",
            padding: "2px 0 6px",
            fontFamily: "var(--font-mono)",
          }}
        >
          {progress}
        </div>
      )}

      <div style={s.lingmiaoSectionTitle}>市场</div>
      {data?.marketplaces.map((m) => (
        <div key={m.name} style={s.pluginRow}>
          <span style={{ flex: 1, fontSize: 13, color: "var(--text-primary)" }}>{m.name}</span>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => marketRefresh(m.name, false)}>
            更新
          </button>
          <button style={s.lingmiaoBtn} disabled={busy} onClick={() => marketRefresh(m.name, true)}>
            硬重置
          </button>
        </div>
      ))}

      <div style={s.lingmiaoSectionTitle}>插件</div>
      {data?.plugins
        .filter((p) => !HIDDEN_PLUGINS.has(p.name))
        .map((p) => (
          <PluginRow key={p.name} plugin={p} busy={busy} onAction={onAction} onRefresh={pluginRefresh} />
        ))}

      {logs.length > 0 ? (
        <pre ref={logBoxRef} style={s.initLogBox}>
          {logs.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}
