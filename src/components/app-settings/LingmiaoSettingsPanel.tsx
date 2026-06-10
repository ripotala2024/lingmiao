import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Credentials {
  api_key: string;
  serial: string;
  git_token: string;
}

const inputStyle: React.CSSProperties = {
  flex: 1,
  padding: "6px 10px",
  background: "var(--bg-input)",
  border: "1px solid var(--border-dim)",
  borderRadius: 6,
  color: "var(--text-primary)",
};

export function LingmiaoSettingsPanel() {
  const [apiKey, setApiKey] = useState("");
  const [serial, setSerial] = useState("");
  const [gitToken, setGitToken] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<Credentials>("load_lingmiao_credentials")
      .then((c) => {
        setApiKey(c.api_key ?? "");
        setSerial(c.serial ?? "");
        setGitToken(c.git_token ?? "");
      })
      .catch(() => {});
  }, []);

  const save = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      await invoke("save_lingmiao_git_token", { gitToken });
      setStatus({ ok: true, msg: "已保存" });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
      await invoke("save_lingmiao_git_token", { gitToken });
      await invoke("fetch_common_configs", { serial });
      setStatus({ ok: true, msg: `拉取成功 · ${new Date().toLocaleString()}` });
    } catch (e) {
      setStatus({ ok: false, msg: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>灵妙设置</div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>API Key</label>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          type={showKey ? "text" : "password"}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          style={inputStyle}
        />
        <button onClick={() => setShowKey((v) => !v)} style={{ padding: "6px 10px" }}>
          {showKey ? "隐藏" : "显示"}
        </button>
      </div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>序列号</label>
      <input value={serial} onChange={(e) => setSerial(e.target.value)} style={inputStyle} />

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
        插件市场 GIT-TOKEN
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          type={showToken ? "text" : "password"}
          value={gitToken}
          onChange={(e) => setGitToken(e.target.value)}
          placeholder="用于拉取 cnb.cool 私有插件市场"
          style={inputStyle}
        />
        <button onClick={() => setShowToken((v) => !v)} style={{ padding: "6px 10px" }}>
          {showToken ? "隐藏" : "显示"}
        </button>
      </div>
      <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: -8 }}>
        仅注入 cnb.cool 私有源，公开市场不受影响；日志中自动脱敏。
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button onClick={save} disabled={busy} style={{ padding: "6px 14px" }}>
          保存
        </button>
        <button onClick={verify} disabled={busy || !serial} style={{ padding: "6px 14px" }}>
          验证并拉取
        </button>
      </div>

      {status && (
        <div
          style={{
            fontSize: 12,
            color: status.ok ? "var(--text-success, #3fb950)" : "var(--text-error, #f85149)",
          }}
        >
          {status.msg}
        </div>
      )}
    </div>
  );
}
