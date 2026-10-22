import type { AgentModelOption } from "../components/app-settings/types";

/**
 * Claude Code 支持的思考深度档位，取自 `claude --help` 的 `--effort <level>`。
 */
export const CLAUDE_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * 新建任务页可选的模型固定列表（经 claude CLI 的 `--model` 传入）。
 *
 * 为什么写死而不是拉接口：灵妙网关的 `/v1/models` 是 OpenAI 兼容端点，返回的
 * 列表既不含 Claude 模型、也漏掉 deepseek / glm 等已开通的线路；claude CLI 自身
 * 也没有稳定的模型列表接口。两边都不可靠，所以以这张表为准。
 *
 * 1M 走 Claude 的 `<model>[1m]` 后缀约定，网关对第三方线路同样吃这个后缀
 * （参见 `lingmiao_apply.rs` 的 `ALLOWED_OPUS_MODELS`，全局 1M 开关对
 * `gpt-6.1-sol` / `grok-4.7` 一视同仁地拼后缀）。只有 haiku 档不支持。
 */
const NO_1M = new Set(["claude-haiku-5-5", "claude-haiku-4-5"]);

export const CLAUDE_MODELS: AgentModelOption[] = [
  // ── Claude ──
  { model: "claude-opus-5-5", label: "Opus 5.5" },
  { model: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { model: "claude-haiku-5-5", label: "Haiku 5.5" },
  { model: "claude-haiku-4-5", label: "Haiku 4.5" },
  // ── Grok ──
  { model: "grok-4.7", label: "Grok 4.7" },
  { model: "grok-4.6", label: "Grok 4.6" },
  // ── GPT ──
  { model: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { model: "gpt-6-luna", label: "GPT-6 Luna" },
  { model: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
  { model: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
  { model: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
  // ── DeepSeek ──
  { model: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
  { model: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
  // ── GLM ──
  { model: "glm-5.3", label: "GLM-5.3" },
  { model: "glm-5.3-flash", label: "GLM-5.3 Flash" },
].map((option) => ({
  ...option,
  supports1m: !NO_1M.has(option.model),
  reasoningEfforts: CLAUDE_REASONING_EFFORTS,
}));

/**
 * 新任务的默认模型。没有「智能体默认」这一档——不选等于用这个，
 * 显式传 `--model` 比依赖 claude 自身的全局默认更可控。
 */
export const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5";
