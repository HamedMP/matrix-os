import { describe, expect, it } from "vitest";
import { initials, isOverdue, lastContactLabel, mergePeople, nudges, rhythmLabel, type Person } from "../../../../home/apps/brain-people/src/model";

const person = (over: Partial<Person>): Person => ({
  id: over.name ?? "p", name: "Leo Park", relation: "Colleague", lastContactOn: null, lastContactChannel: "",
  rhythmDays: null, birthday: "", since: "", notes: "", ...over,
});

describe("people model", () => {
  it("is overdue only past 1.25 x the rhythm", () => {
    const p = person({ rhythmDays: 14, lastContactOn: "2026-11-21" });
    expect(isOverdue(p, "2026-12-08")).toBe(false); // 17 days <= 17.5
    expect(isOverdue(p, "2026-12-09")).toBe(true); // 18 days
    expect(isOverdue(person({ rhythmDays: null, lastContactOn: "2020-01-01" }), "2026-12-08")).toBe(false);
    expect(isOverdue(person({ rhythmDays: 7, lastContactOn: null }), "2026-12-08")).toBe(false);
  });

  it("labels rhythm and last contact the way the design does", () => {
    expect([1, 7, 14, 30, 90, 10, null].map(rhythmLabel)).toEqual(["Daily", "Weekly", "Every 2 weeks", "Monthly", "Every 3 months", "Every 10 days", "When it comes up"]);
    expect(lastContactLabel("2026-12-08", "2026-12-08")).toBe("Today");
    expect(lastContactLabel("2026-11-17", "2026-12-08")).toBe("3 weeks ago");
    expect(lastContactLabel("2026-08-01", "2026-12-08")).toBe("4 months ago");
    expect(lastContactLabel(null, "2026-12-08")).toBe("—");
  });

  it("nudges the most overdue first, at most three", () => {
    const list = [
      person({ name: "A", rhythmDays: 7, lastContactOn: "2026-11-01" }),
      person({ name: "B", rhythmDays: 7, lastContactOn: "2026-11-25" }),
      person({ name: "C", rhythmDays: 30, lastContactOn: "2026-12-01" }),
    ];
    expect(nudges(list, "2026-12-08").map((p) => p.name)).toEqual(["A", "B"]);
  });

  it("merges two people only through the explicit merge, keeping the first's fields", () => {
    const merged = mergePeople(person({ id: "1", name: "Maya Chen", notes: "Gift: wheel class", birthday: "" }), person({ id: "2", name: "Maya", birthday: "03-12", notes: "Allergic to shellfish" }));
    expect(merged).toMatchObject({ id: "1", name: "Maya Chen", birthday: "03-12", notes: "Gift: wheel class\nAllergic to shellfish" });
    expect(initials("Ana Ribeiro (Mum)")).toBe("AR");
  });
});
