import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_FLEET_COMPUTERS, mergeFleetUsage, type FleetComputerUsage, type UsageSummary } from "@matrix-os/contracts/ai-usage";

// Spec 2792 LC-16: the all-computers total is exactly the sum of the computers,
// whatever order they answer in, and "empty" means no request anywhere.
// Faults caught: double counting, a dropped stale computer, shares that do not
// add up, and success shown over an empty set.
const DAYS = ["2026-12-01", "2026-12-02", "2026-12-03"];
const MODELS = [["claude", "claude-opus-5"], ["codex", "gpt-5.5"], ["claude", "claude-sonnet-5-5"]] as const;

const totalsArb = fc.record({
  input: fc.nat(1e6), cachedInput: fc.nat(1e6), cacheWrite: fc.nat(1e5), output: fc.nat(1e5),
  requests: fc.nat(500), usd: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }), unpriced: fc.nat(5),
}).map((t) => ({
  input: t.input, cachedInput: t.cachedInput, cacheWrite: t.cacheWrite, output: t.output,
  tokens: t.input + t.cachedInput + t.cacheWrite + t.output, requests: t.requests,
  estimatedUsd: t.usd === null ? null : t.usd / 100, unpriced: t.unpriced,
}));

const summaryArb: fc.Arbitrary<UsageSummary> = fc.record({
  daily: fc.array(fc.tuple(fc.constantFrom(...DAYS), totalsArb), { maxLength: 3 }),
  models: fc.array(fc.tuple(fc.constantFrom(...MODELS), totalsArb), { maxLength: 3 }),
  sessions: fc.nat(50),
}).map(({ daily, models, sessions }) => {
  const uniqueDaily = [...new Map(daily.map(([day, t]) => [day, { ...t, day }])).values()];
  const uniqueModels = [...new Map(models.map(([[agent, model], t]) => [model, { ...t, agent, model }])).values()];
  const sum = (key: "input" | "cachedInput" | "cacheWrite" | "output" | "tokens" | "requests" | "unpriced") =>
    uniqueModels.reduce((total, row) => total + row[key], 0);
  const priced = uniqueModels.filter((row) => row.estimatedUsd !== null);
  return {
    input: sum("input"), cachedInput: sum("cachedInput"), cacheWrite: sum("cacheWrite"), output: sum("output"),
    tokens: sum("tokens"), requests: sum("requests"), unpriced: sum("unpriced"),
    estimatedUsd: priced.length ? priced.reduce((total, row) => total + row.estimatedUsd!, 0) : null,
    sessions, activeDays: uniqueDaily.filter((day) => day.requests > 0).length,
    daily: uniqueDaily as UsageSummary["daily"], models: uniqueModels as UsageSummary["models"],
  };
});

const partsArb = fc.array(fc.record({
  summary: fc.option(summaryArb, { nil: null }), stale: fc.boolean(),
}), { maxLength: 6 }).map((rows) => rows.map((row, index): FleetComputerUsage => ({
  computerId: `c${index}`, label: `Computer ${index}`, summary: row.summary, stale: row.stale,
  observedAt: row.summary ? "2026-12-08T01:00:00.000Z" : null,
})));

describe("mergeFleetUsage", () => {
  it("totals exactly the sum of every computer, stale ones included", () => {
    fc.assert(fc.property(partsArb, (parts) => {
      const merged = mergeFleetUsage(parts);
      const answered = parts.filter((part) => part.summary);
      expect(merged.summary.tokens).toBe(answered.reduce((sum, part) => sum + part.summary!.tokens, 0));
      expect(merged.summary.requests).toBe(answered.reduce((sum, part) => sum + part.summary!.requests, 0));
      expect(merged.summary.models.reduce((sum, row) => sum + row.tokens, 0)).toBe(merged.summary.tokens);
      expect(merged.empty).toBe(merged.summary.requests === 0);
      expect(merged.computers.map((row) => row.computerId)).toEqual(parts.map((part) => part.computerId));
    }));
  });

  it("does not depend on the order computers answer in", () => {
    fc.assert(fc.property(partsArb, (parts) => {
      const forward = mergeFleetUsage(parts);
      const backward = mergeFleetUsage([...parts].reverse());
      expect(backward.summary.tokens).toBe(forward.summary.tokens);
      // Cost sums are floats, so compare them to the cent; every counter must match exactly.
      const shape = (rows: typeof forward.summary.daily) => rows.map((row) => ({
        ...row, estimatedUsd: row.estimatedUsd === null ? null : Math.round(row.estimatedUsd * 100),
      }));
      expect(shape(backward.summary.daily)).toEqual(shape(forward.summary.daily));
      expect(new Set(backward.summary.models.map((row) => `${row.model}:${row.tokens}`)))
        .toEqual(new Set(forward.summary.models.map((row) => `${row.model}:${row.tokens}`)));
    }));
  });

  it("gives shares that add up to 1, or 0 when nothing was used", () => {
    fc.assert(fc.property(partsArb, (parts) => {
      const merged = mergeFleetUsage(parts);
      for (const rows of [merged.computers, merged.agents]) {
        const total = rows.reduce((sum, row) => sum + row.share, 0);
        const used = rows.some((row) => (row.estimatedUsd ?? 0) > 0 || row.tokens > 0);
        if (used) expect(total).toBeCloseTo(1, 9);
        else expect(total).toBe(0);
      }
    }));
  });

  it("reads at most 32 computers", () => {
    const parts = Array.from({ length: 40 }, (_, index): FleetComputerUsage => ({
      computerId: `c${index}`, label: `c${index}`, summary: null, stale: false, observedAt: null,
    }));
    expect(mergeFleetUsage(parts).computers).toHaveLength(MAX_FLEET_COMPUTERS);
  });
});
