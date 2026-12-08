import { describe, expect, it } from "vitest";
import { acceptSwap, fairness, weekDays, type Chore, type Swap } from "../../../../home/apps/chores/src/model";

describe("chores model", () => {
  it("lists Monday to Sunday of the current week", () => {
    expect(weekDays("2026-12-08")).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(weekDays("2026-12-13")[0]).toBe("2026-12-07");
  });

  it("measures fairness as weighted shares this month, and is empty-safe", () => {
    expect(fairness([], "2026-12")).toBeNull();
    expect(fairness([{ person: "You", doneOn: "2026-11-30", weight: 3 }], "2026-12")).toBeNull();
    expect(fairness([
      { person: "You", doneOn: "2026-12-01", weight: 2 }, { person: "Sam", doneOn: "2026-12-02", weight: 1 }, { person: "You", doneOn: "2026-12-03", weight: 1 },
    ], "2026-12")).toEqual([{ person: "You", share: 0.75 }, { person: "Sam", share: 0.25 }]);
  });

  it("accepts a swap exactly once", () => {
    const chores: Chore[] = [{ id: "g", name: "Groceries", assignee: "Sam", day: 3, weight: 1 }, { id: "l", name: "Laundry", assignee: "You", day: 5, weight: 1 }];
    const swap: Swap = { id: "s", choreId: "g", withChoreId: "l", status: "requested" };
    const first = acceptSwap(swap, chores);
    expect(first.ok && first.chores.map((c) => [c.id, c.assignee])).toEqual([["g", "You"], ["l", "Sam"]]);
    expect(acceptSwap({ ...swap, status: "accepted" }, chores)).toEqual({ ok: false, reason: "already_decided" });
    expect(acceptSwap({ ...swap, choreId: "missing" }, chores)).toEqual({ ok: false, reason: "missing_chore" });
  });
});
