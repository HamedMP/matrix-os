import type { UsageHistoryReport, UsageSummary } from "@matrix-os/contracts/ai-usage";
import { describe, expect, it } from "vitest";
import { formatTokens, mergeReports, usageView } from "./usage";

const zero = { tokens: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, requests: 0, estimatedUsd: null, unpriced: 0 };

function summary(parts: { usd: number; tokens: number; sessions?: number; days?: Array<[string, number, number]>; models?: UsageSummary["models"] }): UsageSummary {
  return {
    ...zero,
    tokens: parts.tokens,
    input: parts.tokens * 0.6,
    cachedInput: parts.tokens * 0.38,
    output: parts.tokens * 0.02,
    requests: 10,
    estimatedUsd: parts.usd,
    sessions: parts.sessions ?? 3,
    activeDays: 2,
    daily: (parts.days ?? []).map(([day, usd, tokens]) => ({ ...zero, day, estimatedUsd: usd, tokens })),
    models: parts.models ?? [],
  };
}

function report(id: string, agent: "" | "claude" | "codex", parts: Parameters<typeof summary>[0]): UsageHistoryReport {
  return { id, label: id, agent, endDay: "2026-12-09", days: Number(id), summary: summary(parts) };
}

const codexModel = { ...zero, agent: "codex" as const, model: "gpt-5.5", tokens: 600, input: 400, cachedInput: 180, output: 20, estimatedUsd: 60 };
const claudeModel = { ...zero, agent: "claude" as const, model: "claude-opus-5", tokens: 400, input: 300, cachedInput: 90, output: 10, estimatedUsd: 40 };

const reports: UsageHistoryReport[] = [
  report("30", "", { usd: 100, tokens: 1000, sessions: 5, days: [["2026-12-08", 70, 700], ["2026-12-09", 30, 300]], models: [codexModel, claudeModel] }),
  report("30", "codex", { usd: 60, tokens: 600, sessions: 3, days: [["2026-12-08", 50, 500], ["2026-12-09", 10, 100]] }),
  report("30", "claude", { usd: 40, tokens: 400, sessions: 2, days: [["2026-12-08", 20, 200], ["2026-12-09", 20, 200]] }),
  report("7", "", { usd: 100, tokens: 1000, days: [["2026-12-08", 70, 700], ["2026-12-09", 30, 300]] }),
  report("7", "codex", { usd: 60, tokens: 600, days: [["2026-12-08", 50, 500], ["2026-12-09", 10, 100]] }),
  report("7", "claude", { usd: 40, tokens: 400, days: [["2026-12-08", 20, 200], ["2026-12-09", 20, 200]] }),
];

// The owner reads where the money went: harness shares, daily lines and the model table add up to the total.
describe("usageView", () => {
  it("splits the 30 days by harness and model, biggest first", () => {
    const view = usageView(reports, "30d", "all")!;
    expect(view.usd).toBe(100);
    expect(view.sessions).toBe(5);
    expect(view.harnesses.map((row) => [row.agent, row.share])).toEqual([["codex", 0.6], ["claude", 0.4]]);
    expect(view.models.map((row) => row.model)).toEqual(["gpt-5.5", "claude-opus-5"]);
    expect(view.days[0]!.byAgent).toEqual({ codex: 50, claude: 20 });
    expect(view.costByType!.input).toBeGreaterThan(0);
  });

  it("24h is today only, with no model table it cannot know", () => {
    const view = usageView(reports, "24h", "all")!;
    expect(view.usd).toBe(30);
    expect(view.days.map((day) => day.day)).toEqual(["2026-12-09"]);
    expect(view.harnesses.map((row) => [row.agent, row.usd])).toEqual([["claude", 20], ["codex", 10]]);
    expect(view.models).toEqual([]);
  });

  it("ranks by tokens in the Tokens view and filters to one harness", () => {
    const view = usageView(reports, "30d", "claude", "tokens")!;
    expect(view.tokens).toBe(400);
    expect(view.harnesses.map((row) => row.agent)).toEqual(["claude"]);
  });

  it("returns null when the computer has no report for the range", () => {
    expect(usageView([], "30d", "all")).toBeNull();
  });
});

// All computers: the same report on two computers sums, day by day and model by model.
describe("mergeReports", () => {
  it("sums matching reports across computers", () => {
    const merged = mergeReports([reports, [report("30", "", { usd: 5, tokens: 50, days: [["2026-12-09", 5, 50]], models: [{ ...codexModel, estimatedUsd: 5, tokens: 50 }] })]]);
    const all30 = merged.find((entry) => entry.id === "30" && entry.agent === "")!;
    expect(all30.summary.estimatedUsd).toBe(105);
    expect(all30.summary.daily.find((day) => day.day === "2026-12-09")!.estimatedUsd).toBe(35);
    expect(all30.summary.models.find((model) => model.model === "gpt-5.5")!.estimatedUsd).toBe(65);
  });
});

describe("formatTokens", () => {
  it("shortens like the Figma totals", () => {
    expect(formatTokens(5_850_000_000)).toBe("5.85B");
    expect(formatTokens(14_700_000)).toBe("14.7M");
    expect(formatTokens(113_000_000)).toBe("113M");
    expect(formatTokens(950)).toBe("950");
  });
});
