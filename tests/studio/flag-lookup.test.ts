// Outcome: pages and rail items other workstreams register follow their PostHog rollout, and stay hidden
// when PostHog is slow or off. Faults detected: registry entries ignoring PostHog (only build-time list),
// a child flag on while studio_v2 is off, unbounded flag subscriptions, `all` enabling a kill switch.
import { describe, expect, it, vi } from "vitest";
import { createRegistryFlagLookup } from "@matrix-os/ui/studio";
import type { FeatureFlagListener, FeatureFlagSource } from "../../packages/ui/src/feature-flags";

function posthog(values: Record<string, boolean>) {
  const listeners = new Map<string, FeatureFlagListener>();
  const source: FeatureFlagSource = { subscribe: (key, listener) => { listeners.set(key, listener); return () => listeners.delete(key); } };
  const answer = () => { for (const [key, listener] of listeners) listener(values[key] ?? false); };
  return { source, answer, listeners };
}

describe("registry flag lookup", () => {
  it("follows PostHog once it answers, and requires studio_v2", () => {
    const ph = posthog({ studio_v2: true, studio_v2_rabbits: true, studio_v2_brain: false });
    const lookup = createRegistryFlagLookup(ph.source, new Map());
    const changed = vi.fn();
    lookup.subscribe(changed);
    expect(lookup.isFlagOn("studio_v2_rabbits")).toBe(false);
    ph.answer();
    expect(changed).toHaveBeenCalled();
    expect(lookup.isFlagOn("studio_v2_rabbits")).toBe(true);
    expect(lookup.isFlagOn("studio_v2_brain")).toBe(false);
    lookup.dispose();
  });

  it("is off after the 4 s timeout with no answer, and local overrides win", () => {
    vi.useFakeTimers();
    const ph = posthog({});
    const lookup = createRegistryFlagLookup(ph.source, new Map([["studio_v2", true], ["studio_v2_agents", true]]));
    expect(lookup.isFlagOn("studio_v2_agents")).toBe(true);
    expect(lookup.isFlagOn("studio_v2_store")).toBe(false);
    vi.advanceTimersByTime(4_000);
    expect(lookup.isFlagOn("studio_v2_store")).toBe(false);
    lookup.dispose();
    vi.useRealTimers();
  });

  it("caps tracked flags at 64", () => {
    const ph = posthog({});
    const lookup = createRegistryFlagLookup(ph.source, new Map());
    for (let i = 0; i < 100; i += 1) lookup.isFlagOn(`flag_${i}`);
    expect(ph.listeners.size).toBeLessThanOrEqual(64);
    lookup.dispose();
    expect(ph.listeners.size).toBe(0);
  });

  it("MATRIX_FLAGS=all never enables a kill switch", () => {
    const lookup = createRegistryFlagLookup(undefined, new Map([["*", true], ["studio_v2", true]]));
    expect(lookup.isFlagOn("studio_v2_rabbits")).toBe(true);
    expect(lookup.isFlagOn("ws9_routed_browser_kill")).toBe(false);
  });

  // Fault: the lookup's own listener set grew without bound (only flag subscriptions were capped).
  it("caps lookup listeners and refuses extra subscribers without throwing", async () => {
    const { MAX_FLAG_LOOKUP_LISTENERS } = await import("@matrix-os/ui/studio");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const ph = posthog({});
    const lookup = createRegistryFlagLookup(ph.source, new Map());
    const unsubs = Array.from({ length: MAX_FLAG_LOOKUP_LISTENERS }, () => lookup.subscribe(() => undefined));
    const late = vi.fn();
    lookup.subscribe(late);
    expect(warn).toHaveBeenCalled();
    unsubs[0]!();
    const now = vi.fn();
    const stop = lookup.subscribe(now);
    expect(typeof stop).toBe("function");
    lookup.dispose();
    warn.mockRestore();
  });

});
