import type { UsageHistoryReport } from "@matrix-os/contracts/ai-usage";
import { describe, expect, it } from "vitest";
import { localDay, spendToday } from "./usage-status";

const zero = { tokens: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, requests: 0, estimatedUsd: null, unpriced: 0 };

function report(id: string, agent: "" | "codex", days: Array<[string, number | null]>): UsageHistoryReport {
  return {
    id, label: id, agent, endDay: "2026-12-10", days: 30,
    summary: { ...zero, estimatedUsd: 0, sessions: 1, activeDays: 1, models: [], daily: days.map(([day, usd]) => ({ ...zero, day, estimatedUsd: usd })) },
  };
}

// The status bar's "$41 today" is today's spend over every computer, never a sum of overlapping reports.
describe("spendToday (status bar, Figma 3088:39504)", () => {
  it("adds computers once, reading today from the all-harness report", () => {
    const main = [report("30", "", [["2026-12-09", 5], ["2026-12-10", 12.5]]), report("7", "", [["2026-12-10", 12.5]]), report("30", "codex", [["2026-12-10", 9]])];
    const laptop = [report("30", "", [["2026-12-10", 3]]), report("7", "", [["2026-12-10", 3]])];
    expect(spendToday([main, laptop], "2026-12-10")).toBe(15.5);
  });

  it("says $0 when nothing ran today, and hides when today's tokens have no price or there is no report", () => {
    expect(spendToday([[report("30", "", [["2026-12-09", 4], ["2026-12-10", null]])]], "2026-12-10")).toBe(0);
    expect(spendToday([[report("30", "", [["2026-12-09", 4]])]], "2026-12-10")).toBe(0);
    const unpriced = report("30", "", []);
    unpriced.summary.daily.push({ ...zero, day: "2026-12-10", tokens: 900, estimatedUsd: null });
    expect(spendToday([[unpriced]], "2026-12-10")).toBeNull();
    expect(spendToday([], "2026-12-10")).toBeNull();
  });

  it("keys today by the local calendar day", () => {
    expect(localDay(new Date(2026, 11, 10, 0, 30))).toBe("2026-12-10");
  });
});
