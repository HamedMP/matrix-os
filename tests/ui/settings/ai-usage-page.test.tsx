// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiUsagePage } from "../../../packages/ui/src/settings/ai-usage/AiUsagePage.js";
import { createFleetUsageCache, loadFleetUsage } from "../../../packages/ui/src/ai-usage/fleet-usage.js";

afterEach(cleanup);
Element.prototype.scrollIntoView = vi.fn();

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
  it("shows the empty card, never $0.00, before any run", async () => {
    render(<AiUsagePage computers={computers} load={async () => snapshot([])} timeZone="UTC" />);
    expect(await screen.findByText("No usage yet")).toBeTruthy();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("says history is still being read instead of empty", async () => {
    render(<AiUsagePage computers={computers} timeZone="UTC" load={async () => ({
      ...snapshot([]), history: { reports: [], coverage: { machines: [], files: 0, bytes: 0, indexedBytes: 0, oldest: null, newest: null, issues: 0, failedRoots: 0, indexedAt: NOW.toISOString(), indexing: true } },
    })} />);
    expect(await screen.findByText(/still being read/)).toBeTruthy();
    expect(screen.queryByText("No usage yet")).toBeNull();
  });

  it("says usage is unavailable, not empty, when no computer answered", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<AiUsagePage computers={computers} load={async () => { throw new TypeError("offline"); }} timeZone="UTC" />);
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(screen.queryByText("No usage yet")).toBeNull();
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
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Tokens" }), { button: 0 });
    // Tokens view shows token shares: 1M of 3M input tokens plus output.
    expect(screen.getByText("Claude Code").parentElement?.textContent).toMatch(/33\.\d%/);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "7d" }), { button: 0 });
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

  it("shows loading, not the previous range's totals, while a new range loads", async () => {
    let resolveSecond: (value: unknown) => void = () => undefined;
    let calls = 0;
    const load = vi.fn(() => {
      calls += 1;
      return calls <= 1 ? Promise.resolve(snapshot([event("a", "claude-opus-5", 1_000_000)])) : new Promise((resolve) => { resolveSecond = resolve; });
    });
    render(<AiUsagePage computers={[computers[0]!]} load={load as never} timeZone="UTC" />);
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "7d" }), { button: 0 });
    expect(await screen.findByLabelText("Loading AI usage")).toBeTruthy();
    expect(screen.queryByText(/sessions · API estimate/)).toBeNull();
    resolveSecond(snapshot([event("b", "claude-opus-5", 2_000_000)]));
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
  });

  it("takes today from the report's own zone and says which zone that is", async () => {
    const { rangeUsage } = await import("../../../packages/ui/src/ai-usage/fleet-usage.js");
    // 01:00 UTC on Dec 8 is still Dec 7 in Los Angeles; the report's days are UTC.
    const result = rangeUsage(indexed([day("2026-12-07", 2), day("2026-12-08", 5)]) as never, "1", "America/Los_Angeles", new Date("2026-12-08T01:00:00.000Z"));
    expect(result.summary.requests).toBe(5);
    expect(result.dayTimeZone).toBe("UTC");
    expect(result.sessionsUnknown).toBe(true);
  });

  it("says the range is not covered instead of 'No AI usage yet' (Codex review P1)", async () => {
    render(<AiUsagePage computers={[computers[0]!]} load={async () => indexed([day("2026-12-08", 4)]) as never} timeZone="UTC" />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "90d" }), { button: 0 });
    expect(await screen.findByText(/This range isn't available for This computer yet/)).toBeTruthy();
    expect(screen.queryByText("No usage yet")).toBeNull();
  });

  it("names the one computer it shows instead of offering 'All computers' (Codex review P1)", async () => {
    render(<AiUsagePage computers={[computers[0]!]} load={async () => snapshot([event("a", "claude-opus-5", 1_000)])} timeZone="UTC" />);
    expect(await screen.findByText("Usage on This computer")).toBeTruthy();
    expect(screen.queryByText("All computers")).toBeNull();
  });

  it("shows sessions as unavailable, a zone note, and a partial total", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T12:00:00.000Z") });
    render(<AiUsagePage computers={[computers[0]!]} load={async () => indexed([day("2026-12-08", 4, 1)]) as never} timeZone="America/Los_Angeles" />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Today" }), { button: 0 });
    expect(await screen.findByText(/Sessions unavailable/)).toBeTruthy();
    expect(screen.queryByText(/^0 sessions/)).toBeNull();
    expect(screen.getByText("Days follow UTC time on this computer.")).toBeTruthy();
    expect(screen.getByText(/Partial: 1 request has no price yet/)).toBeTruthy();
    vi.useRealTimers();
  });
});


// Figma L6.6 `3185:130225`: before any run, AI usage is only its heading and one empty card with Start a task; the
// filters and the extras below (budgets, chat usage) wait for the first run. Fault: an empty page full of controls.
describe("AI usage first run (L6.6)", () => {
  it("shows only the empty card with Start a task", async () => {
    const onStartTask = vi.fn();
    render(<AiUsagePage computers={computers} load={async () => snapshot([])} timeZone="UTC" onStartTask={onStartTask}>
      <p>Budgets below</p>
    </AiUsagePage>);
    expect(await screen.findByText("No usage yet")).toBeTruthy();
    expect(screen.getByText("Cost and tokens appear after your first run.")).toBeTruthy();
    expect(screen.getByText("All computers · all harnesses")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Cost" })).toBeNull();
    expect(screen.queryByText("Budgets below")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start a task" }));
    expect(onStartTask).toHaveBeenCalled();
  });

  it("keeps filters and extras once there is usage", async () => {
    render(<AiUsagePage computers={computers} load={async () => snapshot([event("a", "claude-opus-5", 1000)])} timeZone="UTC">
      <p>Budgets below</p>
    </AiUsagePage>);
    expect(await screen.findByText(/sessions · API estimate/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Cost" })).toBeTruthy();
    expect(screen.getByText("Budgets below")).toBeTruthy();
  });
});

// Figma 3g.2 `3077:27602` (lead 22:10 on QA 47834facdc): the daily chart has a value axis and dates; the breakdown is
// ranked rows with a share and a bar, and switches between Model and Day. Faults: axis-less bars, a plain table.
describe("AI usage chart and breakdown (3g.2)", () => {
  const usage = [event("a", "claude-opus-5", 3_000_000), event("b", "gpt-5.5", 1_000_000)];

  it("shows separate harness trends, real session counts, and the reported speed breakdown", async () => {
    const load = vi.fn(async () => snapshot([
      { ...event("standard", "claude-opus-5", 100), observedSpeed: "standard" as const },
      { ...event("fast", "claude-opus-5", 100), observedSpeed: "fast" as const },
      event("codex", "gpt-5.5", 100),
    ]));
    render(<AiUsagePage computers={[computers[0]!]} load={load} timeZone="UTC" />);
    const chart = await screen.findByRole("figure", { name: "Daily cost" });
    expect(chart.querySelectorAll("path.mx-usage-chart__line")).toHaveLength(2);
    expect(screen.getByText("2 sessions")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Harness" }).textContent).toContain("All harnesses");
    expect(screen.getByRole("region", { name: "Cost by speed" }).textContent).toContain("Fast");
    expect(screen.getByLabelText("Reporting period").textContent).toMatch(/ to /);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Harness" }), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Codex" }), { key: "Enter" });
    expect(chart.querySelectorAll("path.mx-usage-chart__line")).toHaveLength(1);
    expect(screen.queryByRole("row", { name: /claude-opus/ })).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shows token costs and cache savings for the priced subset", async () => {
    render(<AiUsagePage computers={[computers[0]!]} timeZone="UTC" load={async () => snapshot([
      { ...event("priced", "claude-opus-5", 400), cachedInput: 200_000, input: 0 },
      event("unpriced", "claude-unknown", 400),
    ])} />);
    const breakdown = await screen.findByRole("region", { name: "Cost by type" });
    expect(breakdown.textContent).toContain("Cache read$0.10");
    expect(breakdown.textContent).toContain("Includes 1 of 2 requests");
    expect(screen.getByText("Est. cache savings").parentElement?.textContent).toContain("$0.90");
  });

  it("opens the mounted budget details from Limits without reloading usage", async () => {
    const load = vi.fn(async () => snapshot(usage));
    render(<AiUsagePage computers={[computers[0]!]} load={load} timeZone="UTC" limits={<h3>Budgets &amp; forecast</h3>} />);
    await screen.findByRole("figure", { name: "Daily cost" });
    expect(screen.queryByRole("heading", { name: "Budgets & forecast" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Limits" }), { button: 0 });
    expect(screen.getByRole("heading", { name: "Budgets & forecast" })).toBeTruthy();
    expect(screen.queryByRole("figure", { name: "Daily cost" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Cost" }), { button: 0 });
    expect(screen.getByRole("figure", { name: "Daily cost" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("labels the daily chart's value axis and dates", async () => {
    render(<AiUsagePage computers={computers} load={async () => snapshot(usage)} timeZone="UTC" />);
    const chart = await screen.findByRole("figure", { name: "Daily cost" });
    expect(chart.querySelectorAll(".mx-usage-chart__y").length).toBeGreaterThanOrEqual(2);
    expect(chart.querySelectorAll(".mx-usage-chart__x").length).toBeGreaterThanOrEqual(2);
    expect(chart.querySelector("svg path.mx-usage-chart__line")).not.toBeNull();
  });

  it("ranks models with share, and switches the breakdown to days", async () => {
    render(<AiUsagePage computers={computers} load={async () => snapshot(usage)} timeZone="UTC" />);
    const table = await screen.findByRole("table", { name: "Breakdown" });
    const rows = table.querySelectorAll("tbody tr");
    expect(rows[0]!.textContent).toMatch(/^1claude-opus-5/);
    expect(rows[0]!.textContent).toMatch(/\d+(\.\d)?%/);
    expect(rows[0]!.querySelector(".mx-usage-breakdown__bar")).not.toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Day" }), { button: 0 });
    expect(screen.getByRole("columnheader", { name: "Day" })).toBeTruthy();
  });
});
