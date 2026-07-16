import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  OPEN_AGENT_UPGRADE_EVENT,
  type AgentUpgradeDetail,
  type AppSettings,
} from "./types";

export type UpgradeAgent = "claude" | "codex" | "happy";

const NPM_UPGRADE: Record<UpgradeAgent, string> = {
  claude: "npm install -g @anthropic-ai/claude-code@latest",
  codex: "npm install -g @openai/codex@latest",
  happy: "npm install -g happy-coder@latest",
};

function parseSemver(v: string): [number, number, number] | null {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** local < latest 时才判为过期；任一版本号非法则保守判 false。 */
function isOutdated(local: string, latest: string): boolean {
  const a = parseSemver(local);
  const b = parseSemver(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return true;
    if (a[i] > b[i]) return false;
  }
  return false;
}

export interface AgentLatestState {
  latest: string | null;
  checking: boolean;
  hasUpdate: boolean;
  triggerUpgrade: () => void;
}

export interface UseAgentLatestVersionOptions {
  /** claude 判定安装方式（native/npm）需要真实 settings，由调用方提供。 */
  getSettings?: () => AppSettings;
}

/**
 * 拉取 agent 最新版本、与本地版本比对、并封装「触发升级」。
 * 离线/超时/未安装一律静默（latest=null、hasUpdate=false）。
 */
export function useAgentLatestVersion(
  agent: UpgradeAgent,
  localVersion: string,
  opts?: UseAgentLatestVersionOptions,
): AgentLatestState {
  const [latest, setLatest] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const reqIdRef = useRef(0);
  const getSettingsRef = useRef(opts?.getSettings);
  getSettingsRef.current = opts?.getSettings;

  useEffect(() => {
    if (!localVersion) {
      setLatest(null);
      return;
    }
    const id = ++reqIdRef.current;
    setChecking(true);
    invoke<string>("fetch_latest_agent_version", { agent })
      .then((v) => {
        if (reqIdRef.current === id) setLatest(v);
      })
      .catch(() => {
        if (reqIdRef.current === id) setLatest(null);
      })
      .finally(() => {
        if (reqIdRef.current === id) setChecking(false);
      });
  }, [agent, localVersion]);

  const hasUpdate = !!localVersion && !!latest && isOutdated(localVersion, latest);

  const triggerUpgrade = useCallback(() => {
    const fire = (command: string) =>
      window.dispatchEvent(
        new CustomEvent<AgentUpgradeDetail>(OPEN_AGENT_UPGRADE_EVENT, {
          detail: { command },
        }),
      );
    if (agent === "claude") {
      const settings = getSettingsRef.current?.();
      invoke<string>("detect_claude_install_method", { settings })
        .then((method) => fire(method === "native" ? "claude install" : NPM_UPGRADE.claude))
        .catch(() => fire(NPM_UPGRADE.claude));
    } else {
      fire(NPM_UPGRADE[agent]);
    }
  }, [agent]);

  return { latest, checking, hasUpdate, triggerUpgrade };
}
