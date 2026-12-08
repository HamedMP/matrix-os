// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    fireEvent.click(screen.getByRole("tab", { name: "Tokens" }));
    // Tokens view shows token shares: 1M of 3M input tokens plus output.
    expect(screen.getByText("Claude Code").parentElement?.textContent).toMatch(/33\.\d%/);
    fireEvent.click(screen.getByRole("tab", { name: "7d" }));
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

  it("keeps the snapshot cache bounded at 64", () => {
    const cache = createFleetUsageCache();
    for (let index = 0; index < 100; index += 1) cache.set(`c${index}`, { snapshot: snapshot([]), observedAt: NOW.toISOString() });
    expect(cache.size()).toBe(64);
    expect(cache.get("c0")).toBeUndefined();
    expect(cache.get("c99")).toBeDefined();
  });
});
