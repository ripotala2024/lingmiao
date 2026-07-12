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

  it("ignores a stale loadMore response after sessionPath switches away and back", async () => {
    const { rerender, container } = renderSession("/session/a.jsonl");

    // A's initial load resolves with has_more:true so loadMore() is eligible to fire.
    const aInitial = pending.get("/session/a.jsonl");
    expect(aInitial?.length).toBe(1);
    aInitial![0].resolve({
      messages: [msg("a page1")],
      total: 2,
      has_more: true,
    });
    expect(await screen.findByText("a page1")).toBeInTheDocument();

    // Trigger loadMore by scrolling the container near the top (scrollTop < 120,
    // trivially satisfied by jsdom's default scrollTop of 0).
    const scrollEl = container.querySelector("div[style*='overflow-y']") as HTMLDivElement;
    scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));

    // A's loadMore request is now in-flight (2nd deferred for session A).
    const aEntries = pending.get("/session/a.jsonl");
    expect(aEntries?.length).toBe(2);
    const aLoadMore = aEntries![1];

    // Switch to session B before A's stale loadMore response resolves.
    rerender(
      <I18nProvider>
        <SessionView sessionPath="/session/b.jsonl" />
      </I18nProvider>,
    );
    const bEntry = pending.get("/session/b.jsonl");
    expect(bEntry?.length).toBe(1);
    bEntry![0].resolve({ messages: [msg("b page1")], total: 1, has_more: false });
    expect(await screen.findByText("b page1")).toBeInTheDocument();

    // Now resolve A's stale loadMore response after the switch to B.
    aLoadMore.resolve({
      messages: [msg("a stale page0")],
      total: 2,
      has_more: false,
    });

    // Wait a real macrotask so the resolved promise's .then() has every chance to run
    // and re-render (if the guard were absent, this data would show up).
    await new Promise((r) => setTimeout(r, 20));

    // B's message list must not be polluted by A's stale loadMore data.
    expect(screen.queryByText("a stale page0")).toBeNull();
    expect(screen.getByText("b page1")).toBeInTheDocument();
  });
});
