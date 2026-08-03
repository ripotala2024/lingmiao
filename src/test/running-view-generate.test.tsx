import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { RunningView } from "../components/RunningView";
import { I18nProvider } from "../i18n";
import { ToastProvider } from "../components/Toast";
import { shouldApplyGeneratedName } from "../utils";
import type { Task } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("../hooks/useUsageSnapshot", () => ({
  useUsageSnapshot: () => ({ snapshot: null }),
}));
vi.mock("../components/TerminalView", () => ({ TerminalView: () => null }));

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    prompt: "重构 PTY 缓冲区到 64KB",
    agent: "claude",
    permissionMode: "ask",
    status: "running",
    createdAt: Date.now(),
    claudeSessionPath: "/tmp/p1/.claude/sess.jsonl",
    ...overrides,
  };
}

function renderView(task: Task, onGenerateName = vi.fn()) {
  const noop = () => {};
  return render(
    <I18nProvider>
      <ToastProvider>
        <RunningView
          task={task}
          projectPath="/tmp/p1"
          onCancel={noop}
          onReconnect={noop}
          onMarkDone={noop}
          onInput={noop}
          onResize={noop}
          onRegisterTerminal={() => 0}
          onTerminalReady={noop}
          onRename={noop}
          onGenerateName={onGenerateName}
          themeVariant="dark"
          terminalFontSize={13}
          terminalScrollback={1000}
          monoFontFamily="mono"
        />
      </ToastProvider>
    </I18nProvider>,
  );
}

function getGenerateButton(container: HTMLElement): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>('[data-testid="generate-name"]');
  if (!btn) throw new Error("生成按钮(data-testid=generate-name)未找到");
  return btn;
}

describe("RunningView 生成标题按钮", () => {
  beforeEach(() => vi.clearAllMocks());

  it("运行态(running)下生成按钮可点且不 disabled", () => {
    const onGenerateName = vi.fn().mockResolvedValue(undefined);
    const { container } = renderView(makeTask({ status: "running" }), onGenerateName);
    const btn = getGenerateButton(container);
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(onGenerateName).toHaveBeenCalledTimes(1);
  });
});

// shouldApplyGeneratedName 是 App.tsx handleGenerateTaskName 写入前并发校验的权威实现。
// 契约：生成期间 status 变化仍写入；name/prompt/sessionPath 任一变化则丢弃。
describe("shouldApplyGeneratedName 并发护栏", () => {
  const baseGuard = {
    priorName: "",
    prompt: "重构 PTY 缓冲区到 64KB",
    sessionPath: "/tmp/p1/.claude/sess.jsonl",
  };
  const baseCurrent = makeTask();

  it("全不变 → true（写入）", () => {
    expect(shouldApplyGeneratedName(baseCurrent, baseGuard)).toBe(true);
  });

  it("仅 status 变化（running→done）→ true（仍写入）", () => {
    expect(shouldApplyGeneratedName(makeTask({ status: "done" }), baseGuard)).toBe(true);
  });

  it("name 变化（被手动改名）→ false（丢弃）", () => {
    expect(shouldApplyGeneratedName(makeTask({ name: "用户手改的名字" }), baseGuard)).toBe(false);
  });

  it("prompt 变化（rerun 改写）→ false（丢弃）", () => {
    expect(shouldApplyGeneratedName(makeTask({ prompt: "换了内容" }), baseGuard)).toBe(false);
  });

  it("claude sessionPath 变化（resume 进新 session）→ false（丢弃）", () => {
    expect(
      shouldApplyGeneratedName(
        makeTask({ claudeSessionPath: "/tmp/p1/.claude/other.jsonl" }),
        baseGuard,
      ),
    ).toBe(false);
  });

  it("codex sessionPath 变化 → false（丢弃）", () => {
    const codexGuard = { ...baseGuard, sessionPath: "/tmp/p1/.codex/sess.jsonl" };
    const codexCurrent = makeTask({
      agent: "codex",
      claudeSessionPath: undefined,
      codexSessionPath: "/tmp/p1/.codex/other.jsonl",
    });
    expect(shouldApplyGeneratedName(codexCurrent, codexGuard)).toBe(false);
  });

  it("codex sessionPath 不变 → true（写入），证明按 agent 选对字段", () => {
    const codexGuard = { ...baseGuard, sessionPath: "/tmp/p1/.codex/sess.jsonl" };
    const codexCurrent = makeTask({
      agent: "codex",
      claudeSessionPath: undefined,
      codexSessionPath: "/tmp/p1/.codex/sess.jsonl",
    });
    expect(shouldApplyGeneratedName(codexCurrent, codexGuard)).toBe(true);
  });
});

// 回归：启动瞬间的自动命名（sessionPath 传 null）曾被会话首次发现误判为「会话变更」而
// 静默丢弃，导致 claude / codex 的自动命名 100% 失效，只有会话发现更慢的 happy 侥幸生效。
// 契约：expected.sessionPath === null 时，current 已有 sessionPath 不算变更。
describe("shouldApplyGeneratedName 启动自动命名（sessionPath=null）", () => {
  const startupGuard = {
    priorName: "",
    prompt: "重构 PTY 缓冲区到 64KB",
    sessionPath: null,
  };

  it("claude 会话在生成期间首次就绪 → true（仍写入）", () => {
    const current = makeTask({ claudeSessionPath: "/tmp/p1/.claude/newly-found.jsonl" });
    expect(shouldApplyGeneratedName(current, startupGuard)).toBe(true);
  });

  it("codex 会话在生成期间首次就绪 → true（仍写入）", () => {
    const current = makeTask({
      agent: "codex",
      claudeSessionPath: undefined,
      codexSessionPath: "/tmp/p1/.codex/newly-found.jsonl",
    });
    expect(shouldApplyGeneratedName(current, startupGuard)).toBe(true);
  });

  it("会话始终未就绪 → true（写入）", () => {
    const current = makeTask({ claudeSessionPath: undefined });
    expect(shouldApplyGeneratedName(current, startupGuard)).toBe(true);
  });

  it("放宽仅针对 sessionPath：期间被手动改名仍 → false（丢弃）", () => {
    const current = makeTask({
      name: "用户手改的名字",
      claudeSessionPath: "/tmp/p1/.claude/newly-found.jsonl",
    });
    expect(shouldApplyGeneratedName(current, startupGuard)).toBe(false);
  });

  it("放宽仅针对 sessionPath：期间 prompt 被 rerun 改写仍 → false（丢弃）", () => {
    const current = makeTask({
      prompt: "换了内容",
      claudeSessionPath: "/tmp/p1/.claude/newly-found.jsonl",
    });
    expect(shouldApplyGeneratedName(current, startupGuard)).toBe(false);
  });
});
