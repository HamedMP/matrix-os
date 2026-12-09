import { describe, expect, it } from "vitest";
import { ideaConfidence, ideaScore, isQuickWin, paybackMonths, rankIdeas, type IdeaInput, type IdeaSources } from "../../../packages/contracts/src/discovery/decide.js";

const none: IdeaSources = { interviews: 0, captures: 0, logs: 0, sops: 0, responses: 0 };
const input = (title: string, impact: number, effort: number, hoursPerWeek: number | null = null): IdeaInput => ({ title, problem: "", teams: [], impact, effort, hoursPerWeek, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [] });

describe("R25/R26 decide rules", () => {
  it("scores impact×2 − effort + min(sources,12)/4", () => {
    expect(ideaScore({ impact: 3, effort: 1 }, none)).toBe(5);
    expect(ideaScore({ impact: 3, effort: 1 }, { ...none, interviews: 9, captures: 3 })).toBe(8);
    expect(ideaScore({ impact: 3, effort: 1 }, { ...none, interviews: 40 })).toBe(8);
    expect(ideaScore({ impact: 1, effort: 3 }, none)).toBe(-1);
  });

  it("ranks by score, then hours per week, unknown hours last", () => {
    const ranked = rankIdeas([
      { input: input("b", 2, 2, 5), sources: none },
      { input: input("a", 2, 2, null), sources: none },
      { input: input("c", 2, 2, 26), sources: none },
      { input: input("top", 3, 1), sources: none },
    ]);
    expect(ranked.map((r) => r.input.title)).toEqual(["top", "c", "b", "a"]);
  });

  it("sets confidence by measured sources: High ≥2, Medium 1, Low interview-only", () => {
    expect(ideaConfidence({ ...none, interviews: 20 })).toBe("low");
    expect(ideaConfidence({ ...none, captures: 1 })).toBe("medium");
    expect(ideaConfidence({ ...none, captures: 1, logs: 1 })).toBe("high");
  });

  it("marks quick wins and computes payback only from known numbers", () => {
    expect(isQuickWin({ impact: 3, effort: 1 })).toBe(true);
    expect(isQuickWin({ impact: 3, effort: 2 })).toBe(false);
    expect(paybackMonths({ setupCost: 6000, valuePerYear: 24000 })).toBe(3);
    expect(paybackMonths({ setupCost: null, valuePerYear: 24000 })).toBeNull();
    expect(paybackMonths({ setupCost: 100, valuePerYear: 0 })).toBeNull();
  });
});
