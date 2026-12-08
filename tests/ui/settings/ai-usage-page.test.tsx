// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHistoryReports } from "@matrix-os/contracts/ai-usage";
import { AiUsagePage } from "../../../packages/ui/src/settings/ai-usage/AiUsagePage.js";
import { createFleetUsageCache, loadFleetUsage } from "../../../packages/ui/src/ai-usage/fleet-usage.js";

afterEach(cleanup);

// Spec 2792 LC-16, Figma 3g.2 (3077:27602) and L6.6 (3185:130225). User
// outcomes: before any run the page is the empty card (never "$0.00"); usage
// from every computer is summed; an offline computer shows its last usage as
// stale instead of vanishing. Faults caught: a fabricated $0.00, a computer
// queried more than once per range, a slow computer blocking the page.
const NOW = new Date();
function event(id: string, model: string, input: number) {
  return { id, session: `s-${id}`, agent: model.startsWith("gpt") ? "codex" as const : "claude" as const, model, timestamp: NOW.toISOString(), input, cachedInput: 0, cacheWrite: 0, output: 1000 };
}
const snapshot = (events: ReturnType<typeof event>[]) => ({ version: 1 as const, events, issues: 0 });
const computers = [{ id: "primary", label: "This computer" }, { id: "build", label: "Build server" }];

describe("AiUsagePage", () => {
  it("uses labelled single-select filters with roving keyboard focus", async () => {
    const load = vi.fn(async () => snapshot([event("usage", "claude-opus-5", 2_000)]));
    render(<AiUsagePage computers={[computers[0]!]} load={load} timeZone="UTC" />);
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();

    const measure = within(screen.getByRole("radiogroup", { name: "Measure" }));
    const cost = measure.getByRole("radio", { name: "Cost", checked: true });
    const tokens = measure.getByRole("radio", { name: "Tokens", checked: false });
    expect(cost.tabIndex).toBe(0);
    expect(tokens.tabIndex).toBe(-1);
    cost.focus();
    fireEvent.keyDown(cost, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tokens);
    expect(measure.getByRole("radio", { name: "Tokens", checked: true })).toBe(tokens);
    expect(tokens.tabIndex).toBe(0);
    expect(cost.tabIndex).toBe(-1);
    expect(screen.getByRole("figure", { name: "Daily tokens" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);

    const range = within(screen.getByRole("radiogroup", { name: "Range" }));
    const selectedRange = range.getByRole("radio", { name: "30d", checked: true });
    selectedRange.focus();
    fireEvent.keyDown(selectedRange, { key: "Home" });
    const today = range.getByRole("radio", { name: "Today", checked: true });
    expect(document.activeElement).toBe(today);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("marks the priced subtotal and each model with unpriced requests", async () => {
    const mixed = [
      event("priced", "claude-opus-5", 100_000),
      event("long", "claude-opus-5", 250_000),
      event("unknown", "claude-unknown", 1_000),
      event("fully-priced", "gpt-5.5", 10_000),
    ];
    render(<AiUsagePage computers={[computers[0]!]} load={async () => snapshot(mixed)} timeZone="UTC" />);
    expect(await screen.findByText(/Partial: 2 requests have no price yet/)).toBeTruthy();
    const cost = (model: string) => within(screen.getByRole("row", { name: new RegExp(model) })).getAllByRole("cell")[1];
    expect(cost("claude-opus-5")?.textContent).toMatch(/\$0\.53.*Partial.*1 unpriced request/);
    expect(cost("claude-unknown")?.textContent).toContain("1 unpriced request");
    expect(cost("gpt-5.5")?.textContent).toBe("$0.08");
  });

  it("reloads hourly on one schedule and stops after unmount", async () => {
    vi.useFakeTimers();
    try {
      const hour = 60 * 60 * 1_000;
      const load = vi.fn(async () => snapshot([]));
      const { unmount } = render(<AiUsagePage computers={computers} load={load} timeZone="UTC" />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(load).toHaveBeenCalledTimes(2);

      await act(() => vi.advanceTimersByTimeAsync(hour - 1));
      expect(load).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("radio", { name: "7d" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(load).toHaveBeenCalledTimes(4);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(load).toHaveBeenCalledTimes(6);

      await act(() => vi.advanceTimersByTimeAsync(hour));
      expect(load).toHaveBeenCalledTimes(8);
      unmount();
      await act(() => vi.advanceTimersByTimeAsync(2 * hour));
      expect(load).toHaveBeenCalledTimes(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows cache writes as a separate category that reconciles to processed tokens", async () => {
    const claude = { ...event("cache", "claude-opus-5", 2_000), cachedInput: 3_000, cacheWrite: 4_000 };
    render(<AiUsagePage computers={[computers[0]!]} load={async () => snapshot([claude])} timeZone="UTC" />);
    const cacheWrite = await screen.findByText("Cache writes");
    const totals = cacheWrite.closest("dl");
    const values = Array.from(totals?.querySelectorAll("dd") ?? [], (cell) => Number(cell.textContent?.replace(/\D/g, "")));
    expect(cacheWrite.nextElementSibling?.textContent).toBe("4,000");
    expect(values).toHaveLength(5);
    expect(values[0]).toBe(10_000);
    expect(values.slice(1).reduce((sum, value) => sum + value, 0)).toBe(values[0]);
  });

  it("shows the empty card, never $0.00, before any run", async () => {
    render(<AiUsagePage computers={computers} load={async () => snapshot([])} timeZone="UTC" />);
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("says history is still being read instead of empty", async () => {
    render(<AiUsagePage computers={computers} timeZone="UTC" load={async () => ({
      ...snapshot([]), history: { reports: [], coverage: { machines: [], files: 0, bytes: 0, indexedBytes: 0, oldest: null, newest: null, issues: 0, failedRoots: 0, indexedAt: NOW.toISOString(), indexing: true } },
    })} />);
    expect(await screen.findByText(/still being read/)).toBeTruthy();
    expect(screen.queryByText("No AI usage yet")).toBeNull();
  });

  it("says usage is unavailable, not empty, when no computer answered", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<AiUsagePage computers={computers} load={async () => { throw new TypeError("offline"); }} timeZone="UTC" />);
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(screen.queryByText("No AI usage yet")).toBeNull();
    vi.restoreAllMocks();
  });

  it("sums every computer and queries each once per range", async () => {
    const load = vi.fn(async (computer: { id: string }) => snapshot(computer.id === "primary"
      ? [event("a", "claude-opus-5", 1_000_000)]
      : [event("b", "gpt-5.5", 2_000_000)]));
    render(<AiUsagePage computers={computers} load={load} timeZone="UTC" />);
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("By computer")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("radio", { name: "Tokens" }));
    // Tokens view shows token shares: 1M of 3M input tokens plus output.
    expect(screen.getByText("Claude Code").parentElement?.textContent).toMatch(/33\.\d%/);
    fireEvent.click(screen.getByRole("radio", { name: "7d" }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(4));
  });
});

describe("loadFleetUsage", () => {
  it("marks a computer that misses its 5 s deadline stale, with its last answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = createFleetUsageCache();
    const first = await loadFleetUsage({
      computers, cache, range: "30", timeZone: "UTC",
      load: async () => snapshot([event("a", "claude-opus-5", 1_000)]),
    });
    expect(first.every((part) => !part.stale)).toBe(true);
    const second = await loadFleetUsage({
      computers, cache, range: "30", timeZone: "UTC", timeoutMs: 20,
      load: (computer, signal) => computer.id === "build"
        ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
        : Promise.resolve(snapshot([])),
    });
    const build = second.find((part) => part.computerId === "build")!;
    expect(build.stale).toBe(true);
    expect(build.summary?.requests).toBe(1);
    expect(build.observedAt).toBe(first.find((part) => part.computerId === "build")!.observedAt);
    vi.restoreAllMocks();
  });

  it("settles at the deadline even when a loader ignores the abort signal (Codex review P1)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const started = Date.now();
    const parts = await loadFleetUsage({
      computers, cache: createFleetUsageCache(), range: "30", timeZone: "UTC", timeoutMs: 30,
      load: (computer) => computer.id === "build" ? new Promise(() => undefined) : Promise.resolve(snapshot([])),
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(parts.find((part) => part.computerId === "build")?.stale).toBe(true);
    vi.restoreAllMocks();
  });

  it("keeps the snapshot cache bounded at 64", () => {
    const cache = createFleetUsageCache();
    for (let index = 0; index < 100; index += 1) cache.set(`c${index}`, { snapshot: snapshot([]), observedAt: NOW.toISOString() });
    expect(cache.size()).toBe(64);
    expect(cache.get("c0")).toBeUndefined();
    expect(cache.get("c99")).toBeDefined();
  });
});

describe("indexed history: today, sessions and partial spend", () => {
  // Greptile on #4099. Faults caught: Today picking the viewer's date against
  // UTC day buckets, a measured-looking "0 sessions", a priced subtotal shown
  // as the whole spend.
  const coverage = { machines: [], files: 1, bytes: 1, indexedBytes: 1, oldest: null, newest: null, issues: 0, failedRoots: 0, indexedAt: "2026-12-08T01:00:00.000Z" };
  const day = (dayKey: string, requests: number, unpriced = 0) => ({
    day: dayKey, tokens: requests * 1000, input: requests * 900, cachedInput: 0, cacheWrite: 0, output: requests * 100, requests, estimatedUsd: requests * 0.5, unpriced,
  });
  const week = (days: ReturnType<typeof day>[]) => ({
    id: "7", label: "7d", agent: "" as const, endDay: "2026-12-08", days: 7,
    summary: { ...days.reduce((sum, d) => ({ ...sum, tokens: sum.tokens + d.tokens, requests: sum.requests + d.requests, unpriced: sum.unpriced + d.unpriced }), { ...day("", 0) }), sessions: 3, activeDays: days.length, daily: days, models: [] },
  });
  const indexed = (days: ReturnType<typeof day>[]) => ({ version: 1 as const, events: [], issues: 0, history: { timeZone: "UTC", reports: [week(days)], coverage } });

  it("marks the fleet cache-write total unavailable when a report omits it", async () => {
    const report = week([day("2026-12-08", 4)]);
    const { cacheWrite: _missing, ...summary } = report.summary;
    const legacy = { ...indexed([]), history: {
      ...indexed([]).history, reports: [{ ...report, id: "30", days: 30, summary }],
    } };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T12:00:00Z") });
    try {
      render(<AiUsagePage computers={computers} timeZone="UTC" load={async (computer) =>
        computer.id === "primary" ? legacy as never : snapshot([{
          ...event("known", "claude-opus-5", 1_000), timestamp: "2026-12-08T12:00:00Z", cacheWrite: 2_000,
        }])} />);
      expect((await screen.findByText("Cache writes")).nextElementSibling?.textContent).toBe("Unavailable");
      expect(screen.getByText("Processed tokens").nextElementSibling?.textContent).toBe("8,000");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["1", "7", "30", "90"] as const)("marks an older indexed report stale and excludes it from range %s", async (range) => {
    const report = { ...week([day("2026-12-08", 4)]), id: range === "1" ? "7" : range, days: range === "1" ? 7 : Number(range) };
    const history = { ...indexed([]).history, timeZone: "Asia/Tokyo", reports: [report] };
    const load = async () => ({ ...snapshot([]), history });
    const [part] = await loadFleetUsage({
      computers: [computers[0]!], cache: createFleetUsageCache(), range, timeZone: "UTC", load,
      now: () => new Date("2026-12-08T16:00:00Z"),
    });
    expect(part).toMatchObject({
      stale: true, observedAt: "2026-12-08", rangeUnavailable: true, summary: { requests: 0 },
    });
  });

  it("shows a dated stale note for an answered computer whose report misses Today", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-09T12:00:00Z") });
    try {
      render(<AiUsagePage computers={[computers[0]!]} load={async () => indexed([day("2026-12-08", 4)])} timeZone="UTC" />);
      fireEvent.click(await screen.findByRole("radio", { name: "Today" }));
      expect(await screen.findByText("This computer’s usage report is stale · through 2026-12-08.")).toBeTruthy();
      expect(screen.getByText(/This range isn't available for This computer yet/)).toBeTruthy();
      expect(screen.queryByText("No AI usage yet")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never shows all-time totals for 30d: derives them from daily rows, or says the range is unavailable (Codex P1)", async () => {
    const { rangeUsage } = await import("../../../packages/ui/src/ai-usage/fleet-usage.js");
    const at = new Date("2026-12-08T12:00:00.000Z");
    const all = { ...week([day("2026-10-01", 50), day("2026-12-01", 3), day("2026-12-08", 4)]), id: "all", label: "All", days: 365 };
    const fromAll = rangeUsage({ version: 1, events: [], issues: 0, history: { timeZone: "UTC", reports: [all], coverage } } as never, "30", "UTC", at);
    expect(fromAll.summary.requests).toBe(7);
    expect(fromAll.rangeUnavailable).toBeUndefined();
    const short = rangeUsage({ version: 1, events: [], issues: 0, history: { timeZone: "UTC", reports: [week([day("2026-12-08", 4)])], coverage } } as never, "90", "UTC", at);
    expect(short.rangeUnavailable).toBe(true);
    expect(short.summary.requests).toBe(0);
  });

  it("keeps the range control focused and loads only results when selecting with the keyboard", async () => {
    let resolveSecond: (value: unknown) => void = () => undefined;
    let calls = 0;
    const load = vi.fn(() => {
      calls += 1;
      return calls <= 1 ? Promise.resolve(snapshot([event("a", "claude-opus-5", 1_000_000)])) : new Promise((resolve) => { resolveSecond = resolve; });
    });
    render(<AiUsagePage computers={[computers[0]!]} load={load as never} timeZone="UTC" />);
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
    const selectedRange = screen.getByRole("radio", { name: "30d" });
    const nextRange = screen.getByRole("radio", { name: "7d" });
    selectedRange.focus();
    fireEvent.keyDown(selectedRange, { key: "ArrowLeft" });
    expect(await screen.findByLabelText("Loading AI usage")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "7d", checked: true })).toBe(nextRange);
    expect(document.activeElement).toBe(nextRange);
    expect(screen.queryByText(/sessions · API estimate/)).toBeNull();
    resolveSecond(snapshot([event("b", "claude-opus-5", 2_000_000)]));
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
    expect(document.activeElement).toBe(nextRange);
  });

  it("takes today from the report's own zone and says which zone that is", async () => {
    const { rangeUsage } = await import("../../../packages/ui/src/ai-usage/fleet-usage.js");
    // 01:00 UTC on Dec 8 is still Dec 7 in Los Angeles; the report's days are UTC.
    const result = rangeUsage(indexed([day("2026-12-07", 2), day("2026-12-08", 5)]) as never, "1", "America/Los_Angeles", new Date("2026-12-08T01:00:00.000Z"));
    expect(result.summary.requests).toBe(5);
    expect(result.dayTimeZone).toBe("UTC");
    expect(result.sessionsUnknown).toBe(true);
  });

  it("shows Today’s harness shares from indexed daily rows and marks models unavailable", async () => {
    const at = new Date("2026-12-08T12:00:00Z");
    const yesterday = "2026-12-07T12:00:00Z";
    const index = createHistoryReports(yesterday, "UTC", at);
    index.push({ ...event("older", "gpt-5.5", 99_000), timestamp: yesterday });
    index.push({ ...event("claude", "claude-opus-5", 1_000), timestamp: at.toISOString() });
    index.push({ ...event("codex", "gpt-5.5", 5_000), timestamp: at.toISOString() });
    const history = { ...indexed([]).history, reports: index.finish() };
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    try {
      render(<AiUsagePage computers={[computers[0]!]} load={async () => ({ ...snapshot([]), history })} timeZone="UTC" />);
      fireEvent.click(await screen.findByRole("radio", { name: "Tokens" }));
      fireEvent.click(screen.getByRole("radio", { name: "Today" }));
      expect((await screen.findByText("Claude Code")).parentElement?.textContent).toContain("25% · 2,000 tokens");
      expect(screen.getByText("Codex").parentElement?.textContent).toContain("75% · 6,000 tokens");
      expect(screen.getByText("Model breakdown is unavailable for some usage in this range.")).toBeTruthy();
      expect(screen.queryByRole("table", { name: "Breakdown by model" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the range is not covered instead of 'No AI usage yet' (Codex review P1)", async () => {
    render(<AiUsagePage computers={[computers[0]!]} load={async () => indexed([day("2026-12-08", 4)]) as never} timeZone="UTC" />);
    fireEvent.click(await screen.findByRole("radio", { name: "90d" }));
    expect(await screen.findByText(/This range isn't available for This computer yet/)).toBeTruthy();
    expect(screen.queryByText("No AI usage yet")).toBeNull();
  });

  it("names the one computer it shows instead of offering 'All computers' (Codex review P1)", async () => {
    render(<AiUsagePage computers={[computers[0]!]} load={async () => snapshot([event("a", "claude-opus-5", 1_000)])} timeZone="UTC" />);
    expect(await screen.findByText("Usage on This computer")).toBeTruthy();
    expect(screen.queryByText("All computers")).toBeNull();
  });

  it("shows sessions as unavailable, a zone note, and a partial total", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T12:00:00.000Z") });
    render(<AiUsagePage computers={[computers[0]!]} load={async () => indexed([day("2026-12-08", 4, 1)]) as never} timeZone="America/Los_Angeles" />);
    fireEvent.click(await screen.findByRole("radio", { name: "Today" }));
    expect(await screen.findByText(/Sessions unavailable/)).toBeTruthy();
    expect(screen.queryByText(/^0 sessions/)).toBeNull();
    expect(screen.getByText("Days follow UTC time on this computer.")).toBeTruthy();
    expect(screen.getByText(/Partial: 1 request has no price yet/)).toBeTruthy();
    vi.useRealTimers();
  });
});
