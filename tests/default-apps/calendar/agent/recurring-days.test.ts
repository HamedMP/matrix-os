/**
 * A repeat on named weekdays starts on one of those days. Detects a draft whose
 * first meeting lands on another day (Google would add that stray day to the
 * series) and an availability check run on a day the series never meets.
 */
import { describe, expect, it } from "vitest";
import { runCalendarAgent } from "../../../../home/apps/calendar/src/agent";
import { setup } from "./agent-fixture";

const weeklyOn = (...byDay: string[]) => ({ freq: "weekly", interval: 1, count: 4, byDay });

describe("calendar agent: a repeat on named weekdays", () => {
  it("starts 'weekly on Fridays at 11 this week' on Friday, not on Monday", async () => {
    const { deps, context, provider } = setup(JSON.stringify({
      intent: "draft_event", title: "Review", time: "11:00", window: { type: "this_week" }, attendees: ["bo@example.com"], recurrence: weeklyOn("FR"),
    }));
    const answer = await runCalendarAgent("weekly review with bo on Fridays at 11 this week", context, deps);
    expect(answer.kind).toBe("draft");
    if (answer.kind !== "draft") return;
    expect([answer.draft.start, answer.draft.end]).toEqual(["2026-11-27T11:00:00-05:00", "2026-11-27T11:30:00-05:00"]);
    expect(answer.draft.recurrence).toEqual({ freq: "weekly", interval: 1, count: 4, byDay: ["FR"] });
    // Availability is read for the Friday, not for Monday.
    const read = provider.callsTo("getFreeBusy")[0].args;
    expect(read[1]).toBe("2026-11-27T11:00:00-05:00");
  });

  it("asks again when nobody is free at that time on any requested day, instead of picking another day", async () => {
    const { deps, context, provider } = setup(JSON.stringify({
      intent: "draft_event", title: "Review", time: "11:00", window: { type: "this_week" }, attendees: ["bo@example.com"], recurrence: weeklyOn("FR"),
    }));
    provider.busy.push({ address: "bo@example.com", start: "2026-11-27T15:00:00Z", end: "2026-11-27T17:00:00Z" });
    const answer = await runCalendarAgent("weekly review with bo on Fridays at 11 this week", context, deps);
    expect(answer.kind).toBe("clarify");
    expect(answer.text).toContain("Friday");
    expect("draft" in answer).toBe(false);
  });

  it("searches free time only on the requested days when no time is given", async () => {
    const { deps, context } = setup(JSON.stringify({
      intent: "draft_event", title: "Sync", window: { type: "this_week" }, recurrence: weeklyOn("WE", "FR"),
    }));
    const answer = await runCalendarAgent("a weekly sync on Wednesdays and Fridays this week", context, deps);
    expect(answer.kind === "draft" && answer.draft.start).toBe("2026-11-25T09:00:00-05:00");
  });

  it("asks again when every requested day in the window is busy, instead of falling back to another day", async () => {
    const { deps, context, provider } = setup(JSON.stringify({
      intent: "draft_event", title: "Sync", window: { type: "this_week" }, attendees: ["bo@example.com"], recurrence: weeklyOn("FR"),
    }));
    provider.busy.push({ address: "bo@example.com", start: "2026-11-27T05:00:00Z", end: "2026-11-28T05:00:00Z" });
    const answer = await runCalendarAgent("a weekly sync with bo on Fridays this week", context, deps);
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
  });

  it("asks again when the window holds none of the requested days", async () => {
    const { deps, context } = setup(JSON.stringify({
      intent: "draft_event", title: "Sync", time: "11:00", window: { type: "day", date: { type: "tomorrow" } }, recurrence: weeklyOn("FR"),
    }));
    const answer = await runCalendarAgent("weekly on Fridays at 11, tomorrow", context, deps);
    expect(answer.kind).toBe("clarify");
    expect(answer.text).toContain("Friday");
  });

  it("asks again when the named date is not one of the requested days", async () => {
    const { deps, context } = setup(JSON.stringify({
      intent: "draft_event", title: "Sync", date: { type: "tomorrow" }, time: "11:00", recurrence: weeklyOn("FR"),
    }));
    const answer = await runCalendarAgent("weekly on Fridays at 11 starting tomorrow", context, deps);
    expect(answer.kind).toBe("clarify");
    expect(answer.text).toContain("Friday");
  });

  it("uses the next requested day for a time with no date", async () => {
    const { deps, context } = setup(JSON.stringify({
      intent: "draft_event", title: "Sync", time: "11:00", recurrence: weeklyOn("FR"),
    }));
    const answer = await runCalendarAgent("weekly on Fridays at 11", context, deps);
    expect(answer.kind === "draft" && answer.draft.start).toBe("2026-11-27T11:00:00-05:00");
  });

  it("starts on a requested weekend day even though it is not a working day", async () => {
    const { deps, context } = setup(JSON.stringify({
      intent: "draft_event", title: "Run", time: "08:00", window: { type: "this_week" }, recurrence: weeklyOn("SA"),
    }));
    const answer = await runCalendarAgent("weekly run on Saturdays at 8 this week", context, deps);
    expect(answer.kind === "draft" && answer.draft.start).toBe("2026-11-28T08:00:00-05:00");
  });
});
