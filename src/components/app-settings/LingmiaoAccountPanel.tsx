import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Credentials {
  api_key: string;
  serial: string;
}

export function LingmiaoAccountPanel() {
  const [apiKey, setApiKey] = useState("");
  const [serial, setSerial] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<Credentials>("load_lingmiao_credentials")
      .then((c) => {
        setApiKey(c.api_key ?? "");
        setSerial(c.serial ?? "");
      })
      .catch(() => {});
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      await invoke("save_lingmiao_credentials", { apiKey, serial });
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
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>灵妙账号</div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>API Key</label>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          type={showKey ? "text" : "password"}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          style={{
            flex: 1,
            padding: "6px 10px",
            background: "var(--bg-input)",
            border: "1px solid var(--border-dim)",
            borderRadius: 6,
            color: "var(--text-primary)",
          }}
        />
        <button onClick={() => setShowKey((v) => !v)} style={{ padding: "6px 10px" }}>
          {showKey ? "隐藏" : "显示"}
        </button>
      </div>

      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>序列号</label>
      <input
        value={serial}
        onChange={(e) => setSerial(e.target.value)}
        style={{
          padding: "6px 10px",
          background: "var(--bg-input)",
          border: "1px solid var(--border-dim)",
          borderRadius: 6,
          color: "var(--text-primary)",
        }}
      />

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
