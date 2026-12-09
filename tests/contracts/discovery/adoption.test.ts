import { describe, expect, it } from "vitest";
import { applySignals, overallMaturity, scoreReadiness, type ReadinessQuestion } from "../../../packages/contracts/src/discovery/adoption.js";

const q = (id: string, area: ReadinessQuestion["area"], type: "single" | "multiple" = "single"): ReadinessQuestion => ({ id, area, question: id, type, weight: 1, source: "new", options: [{ value: "a", label: "A", score: 0 }, { value: "b", label: "B", score: 2 }, { value: "c", label: "C", score: 4 }] });

describe("maturity rules (R31)", () => {
  it("scores areas 0–5 from answers, caps multiples at 1.5× the best option, and ignores Not sure", () => {
    const questions = [q("s1", "strategy"), q("d1", "data", "multiple"), q("g1", "governance")];
    expect(scoreReadiness(questions, {})).toBeNull();
    expect(scoreReadiness(questions, { s1: "not_sure" })).toBeNull();
    const scores = scoreReadiness(questions, { s1: ["b"], d1: ["b", "c"], g1: ["c"] })!;
    expect(scores.strategy).toBe(2.5);
    expect(scores.data).toBe(5);
    expect(scores.governance).toBe(5);
    expect(scores.people).toBe(0);
  });

  it("applies the discovery signals and the governance cap", () => {
    const base = { strategy: 3, data: 4.9, technology: 3, people: 3, governance: 4, adoption: 2 };
    const { scores, applied } = applySignals(base, { connectedLog: true, liveAutomations: 2, hasAiPolicy: false });
    expect(scores).toMatchObject({ data: 5, adoption: 2.3, governance: 2 });
    expect(applied.map((a) => a.area)).toEqual(["data", "adoption", "governance"]);
    expect(applySignals(base, { connectedLog: false, liveAutomations: 0, hasAiPolicy: true }).scores).toEqual(base);
  });

  it("weights the overall score and maps it to five levels", () => {
    expect(overallMaturity({ strategy: 5, data: 5, technology: 5, people: 5, governance: 5, adoption: 5 })).toEqual({ overall: 5, level: 5 });
    expect(overallMaturity({ strategy: 0, data: 0, technology: 0, people: 0, governance: 0, adoption: 0 })).toEqual({ overall: 0, level: 1 });
    expect(overallMaturity({ strategy: 2, data: 2, technology: 2, people: 2, governance: 2, adoption: 2 }).level).toBe(3);
  });
});
