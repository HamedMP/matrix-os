import { describe, expect, it } from "vitest";
import { FIXTURE_DETAILS } from "./fixtures";
import { awaitingApproval, budgetLabel, goalPill, hoursLabel, parseCap, planRows, specName, stepCap, totalAgents } from "./model";

const [pages, ws9] = FIXTURE_DETAILS;

describe("orchestration plan card (94.1)", () => {
  it("rows follow the mix and the round-robin placement", () => {
    const names: Record<string, string> = { "build-server": "build-server", primary: "Main computer", "this-mac": "This Mac" };
    const rows = planRows(pages!.plan!, (id) => names[id] ?? id);
    expect(rows).toEqual([
      { index: 1, harness: "claude", label: "Claude", count: 4, computers: ["build-server", "Main computer", "This Mac"] },
      { index: 2, harness: "codex", label: "Codex", count: 2, computers: ["Main computer", "This Mac"] },
    ]);
    expect(totalAgents(pages!.plan!)).toBe(6);
  });

  it("budget, time and spec read as the card shows them", () => {
    expect(budgetLabel(2500)).toBe("$25 cap");
    expect(budgetLabel(1250)).toBe("$12.50 cap");
    expect(budgetLabel(null)).toBe("No cap");
    expect(hoursLabel(3)).toBe("~3 h");
    expect(hoursLabel(null)).toBe("Until done");
    expect(specName("specs/2800-pages/spec.md")).toBe("spec.md");
  });

  it("only planned, unstarted goals wait for approval", () => {
    const entries = [{ detail: pages!, started: false }, { detail: ws9!, started: true }, { detail: null, started: false }];
    expect(awaitingApproval(entries).map((entry) => entry.detail!.goal.id)).toEqual(["goal-pages"]);
  });
});

describe("goal header and limits (94.5-94.7)", () => {
  it("a paused goal reads Paused, a planned one Needs approval", () => {
    expect(goalPill(ws9!)).toEqual({ label: "Paused", tone: "needs-you" });
    expect(goalPill(pages!)).toEqual({ label: "Needs approval", tone: "needs-you" });
    expect(goalPill({ goal: { ...ws9!.goal, state: "on_track" } })).toEqual({ label: "On track", tone: "info" });
  });

  it("caps clamp and the new cap parses within the Board limit", () => {
    expect(stepCap(6, 1, 12)).toBe(7);
    expect(stepCap(12, 1, 12)).toBe(12);
    expect(stepCap(1, -1, 4)).toBe(1);
    expect(parseCap("$40")).toBe(4000);
    expect(parseCap("12.5")).toBe(1250);
    expect(parseCap("$0")).toBeNull();
    expect(parseCap("$60")).toBeNull();
    expect(parseCap("forty")).toBeNull();
  });
});
