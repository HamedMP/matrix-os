// Outcome: terminal search stays inside its memory and work limits whatever
// the terminals hold and however slowly they answer (spec 2772 C2).
import { describe, expect, it } from "vitest";
import type { TerminalDirectoryEntry } from "@matrix-os/contracts/terminal-search";
import {
  SEARCH_CAPTURE_CONCURRENCY,
  SEARCH_INDEX_MAX_BYTES,
  SEARCH_INDEX_MAX_TERMINALS,
  TerminalSearchIndex,
  searchIndexKey,
} from "../../packages/terminal-runtime/src/search-index.js";
import { captureTabScreen } from "../../packages/terminal-runtime/src/screen-capture.js";
import { createTerminalSearch } from "../../packages/terminal-runtime/src/terminal-search.js";

function entry(n: number): TerminalDirectoryEntry {
  return {
    ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
    name: `tab ${n}`, space: "main", number: n, localAddress: `main/${n}`, status: "running",
    statusAt: "2026-12-08T01:00:00.000Z", cwd: "", updatedAt: "2026-12-08T01:00:00.000Z",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("terminal search index memory limits", () => {
  // Fault detected (review of #4094): blank rows cost zero bytes and nothing
  // capped the entry count, so 2,048 terminals of 2,000 blank rows each were
  // all kept while the index reported zero bytes.
  it("keeps 2,048 terminals of 2,000 blank rows inside the byte and entry caps", () => {
    const index = new TerminalSearchIndex({ capture: async () => null });
    const blank = Array.from({ length: 2_000 }, () => "");
    for (let n = 1; n <= 2_048; n += 1) index.put(searchIndexKey(entry(n)), blank);
    expect(index.size.bytes).toBeGreaterThan(0);
    expect(index.size.bytes).toBeLessThanOrEqual(SEARCH_INDEX_MAX_BYTES);
    expect(index.size.terminals).toBeLessThanOrEqual(SEARCH_INDEX_MAX_TERMINALS);
    expect(index.size.terminals).toBeLessThan(2_048);
  });

  it("caps the number of terminals even when each holds no rows, least recent first out", () => {
    const index = new TerminalSearchIndex({ capture: async () => null, maxTerminals: 3 });
    for (let n = 1; n <= 5; n += 1) index.put(searchIndexKey(entry(n)), []);
    expect(index.size.terminals).toBe(3);
    expect([1, 2, 3, 4, 5].filter((n) => index.holds(entry(n)))).toEqual([3, 4, 5]);
    expect(index.size.bytes).toBeGreaterThan(0);
  });
});

describe("terminal search capture limits", () => {
  // Fault detected (review of #4094): a capture past the deadline kept running
  // and its late text was stored after the search had answered without it.
  it("cancels a capture that misses the deadline and discards its late result", async () => {
    const slow = deferred<string[] | null>();
    const signals: AbortSignal[] = [];
    const index = new TerminalSearchIndex({
      capture: async (_entry, signal) => { signals.push(signal); return slow.promise; },
      refreshDeadlineMs: 40,
    });
    const { failed } = await index.refresh([entry(1)]);
    expect(failed).toBe(1);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    slow.resolve(["late text"]);
    await settle();
    expect(index.holds(entry(1))).toBe(false);
    expect(index.size).toEqual({ terminals: 0, bytes: 0 });
  });

  // Fault detected (review of #4094): a worker finishing after the terminal
  // was purged put the ended terminal's text back into the index.
  it("does not re-add a terminal purged while its capture was running", async () => {
    const slow = deferred<string[] | null>();
    const signals: AbortSignal[] = [];
    const index = new TerminalSearchIndex({
      capture: async (_entry, signal) => { signals.push(signal); return slow.promise; },
      refreshDeadlineMs: 5_000,
    });
    const refreshing = index.refresh([entry(1)]);
    await settle();
    index.retain(new Set());
    expect(signals[0]!.aborted).toBe(true);
    slow.resolve(["text of an ended terminal"]);
    expect(await refreshing).toMatchObject({ failed: 1 });
    await settle();
    expect(index.holds(entry(1))).toBe(false);
  });

  it("stores nothing after the index is closed", async () => {
    const slow = deferred<string[] | null>();
    const index = new TerminalSearchIndex({ capture: async () => slow.promise, refreshDeadlineMs: 5_000 });
    const refreshing = index.refresh([entry(1)]);
    await settle();
    index.close();
    slow.resolve(["text"]);
    expect(await refreshing).toMatchObject({ failed: 1 });
    expect(await index.refresh([entry(2)])).toMatchObject({ failed: 1 });
    expect(index.size.terminals).toBe(0);
  });

  // Fault detected (review of #4094): each search ran its own four captures,
  // so simultaneous searches multiplied the reads against the engine.
  it("bounds captures across two simultaneous searches", async () => {
    let active = 0;
    let peak = 0;
    const index = new TerminalSearchIndex({
      capture: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return ["text"];
      },
    });
    const first = Array.from({ length: 8 }, (_, i) => entry(i + 1));
    const second = Array.from({ length: 8 }, (_, i) => entry(i + 101));
    const results = await Promise.all([index.refresh(first), index.refresh(second)]);
    expect(results.map((result) => result.failed)).toEqual([0, 0]);
    expect(peak).toBe(SEARCH_CAPTURE_CONCURRENCY);
    expect(index.size.terminals).toBe(16);
  });

  it("reads a terminal once when two simultaneous searches both need it", async () => {
    let calls = 0;
    const index = new TerminalSearchIndex({
      capture: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return ["text"];
      },
    });
    const results = await Promise.all([index.refresh([entry(1)]), index.refresh([entry(1)])]);
    expect(results.map((result) => result.failed)).toEqual([0, 0]);
    expect(calls).toBe(1);
  });

  // A capture the engine cannot cancel still runs after its deadline: it keeps
  // its place in the limit, and the same terminal is not read a second time.
  it("a capture still running after its deadline keeps its slot and is not started again", async () => {
    let hungCalls = 0;
    const index = new TerminalSearchIndex({
      capture: async (e) => {
        if (e.number !== 1) return ["text"];
        hungCalls += 1;
        return new Promise(() => undefined);
      },
      refreshDeadlineMs: 30,
    });
    for (let round = 0; round < 6; round += 1) {
      expect(await index.refresh([entry(1)])).toMatchObject({ failed: 1 });
    }
    expect(hungCalls).toBe(1);
    // The other slots still serve healthy terminals.
    expect(await index.refresh([entry(2), entry(3)])).toMatchObject({ failed: 0 });
  });
});

describe("terminal search service capture cancellation", () => {
  it("hands the capture a signal that aborts when the search is closed", async () => {
    const slow = deferred<string[] | null>();
    const signals: AbortSignal[] = [];
    const search = createTerminalSearch({
      directory: { listIncarnated: async () => [{ entry: entry(1), incarnation: "ti_first" }] },
      capture: async (_ref, _lines, signal) => { signals.push(signal); return slow.promise; },
    });
    const searching = search.search({ q: "needle", limit: 10 });
    await settle();
    expect(signals[0]!.aborted).toBe(false);
    search.close();
    expect(signals[0]!.aborted).toBe(true);
    slow.resolve(["needle"]);
    const result = await searching;
    expect(result).toMatchObject({ hits: [], searchedTerminals: 0, partial: true });
    expect(search.index.size.terminals).toBe(0);
  });
});

describe("screen capture cancellation", () => {
  const workspace = { zellijSessionName: "s", tabs: { t: { zellijPaneId: "p" } } };

  it("stops reading the engine once the capture is cancelled", async () => {
    const controller = new AbortController();
    const dumps: boolean[] = [];
    const screen = await captureTabScreen({
      workspace, tabId: "t", lines: 2_000, signal: controller.signal,
      dump: async (_session, _pane, full) => {
        dumps.push(full);
        controller.abort();
        return "line";
      },
    });
    expect(screen).toBeNull();
    expect(dumps).toEqual([false]);
  });

  it("does not read the engine for a capture cancelled before it starts", async () => {
    const dumps: boolean[] = [];
    const screen = await captureTabScreen({
      workspace, tabId: "t", lines: 2_000, signal: AbortSignal.abort(),
      dump: async (_session, _pane, full) => { dumps.push(full); return "line"; },
    });
    expect(screen).toBeNull();
    expect(dumps).toEqual([]);
  });
});
