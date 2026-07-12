import { render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// jsdom has no ResizeObserver; CollapsibleContent (used by MessageBlock) relies on
// it purely to toggle a "show more" affordance, which is irrelevant to this test.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

interface SessionPage {
  messages: { role: "assistant"; content: { type: "text"; text: string }[] }[];
  total: number;
  has_more: boolean;
}

interface Deferred {
  promise: Promise<SessionPage>;
  resolve: (value: SessionPage) => void;
}

function makeDeferred(): Deferred {
  let resolve!: (value: SessionPage) => void;
  const promise = new Promise<SessionPage>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// Deferred promises so the test controls exactly when each invoke() call resolves,
// letting us simulate "session A's in-flight request returns after switching to B".
const pending = new Map<string, Deferred[]>();

function nextDeferredFor(sessionPath: string): Promise<SessionPage> {
  const d = makeDeferred();
  const list = pending.get(sessionPath) ?? [];
  list.push(d);
  pending.set(sessionPath, list);
  return d.promise;
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((_cmd: string, args: { sessionPath: string }) => nextDeferredFor(args.sessionPath)),
}));

import { SessionView } from "../components/SessionView";
import { I18nProvider } from "../i18n";

function msg(text: string) {
  return { role: "assistant" as const, content: [{ type: "text" as const, text }] };
}

function renderSession(sessionPath: string) {
  return render(
    <I18nProvider>
      <SessionView sessionPath={sessionPath} />
    </I18nProvider>,
  );
}

describe("SessionView race guard", () => {
  beforeAll(() => {
    (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
      ResizeObserverStub;
  });

  afterEach(() => {
    pending.clear();
  });

  it("ignores a stale initial-load response after sessionPath switches", async () => {
    const { rerender } = renderSession("/session/a.jsonl");

    // Switch to session B before A's request resolves.
    rerender(
      <I18nProvider>
        <SessionView sessionPath="/session/b.jsonl" />
      </I18nProvider>,
    );

    const aEntry = pending.get("/session/a.jsonl");
    const bEntry = pending.get("/session/b.jsonl");
    expect(aEntry?.length).toBe(1);
    expect(bEntry?.length).toBe(1);

    // Resolve B first, then resolve A's stale request afterwards.
    // If the race guard works, A's late response must not overwrite B's messages.
    bEntry![0].resolve({ messages: [msg("hello from B")], total: 1, has_more: false });
    aEntry![0].resolve({ messages: [msg("stale from A")], total: 1, has_more: false });

    expect(await screen.findByText("hello from B")).toBeInTheDocument();
    expect(screen.queryByText("stale from A")).toBeNull();
  });
});
