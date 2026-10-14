import claudeLogo from "../../assets/claude.svg";
import chatgptLogo from "../../assets/chatgpt.svg";
import type { AgentType } from "../../types";

/** 技能商店支持一键安装的智能体（与后端 install_skill 的白名单一致） */
export const SKILL_STORE_AGENTS: readonly AgentType[] = ["claude", "codex"];

export const SKILL_STORE_AGENT_LABEL: Record<AgentType, string> = {
  claude: "Claude",
  codex: "Codex",
  // happy 包装 claude，技能仍落在 claude 的目录；这里只补齐类型映射，不纳入安装白名单
  happy: "Happy",
};

export const SKILL_STORE_AGENT_LOGO: Record<AgentType, string> = {
  claude: claudeLogo,
  codex: chatgptLogo,
  happy: claudeLogo,
};

/** 安装记录的唯一键：同一 skill 在同一项目下按 agent 各占一条 */
export function skillInstallKey(skillName: string, agent: AgentType): string {
  return `${skillName}::${agent}`;
}
