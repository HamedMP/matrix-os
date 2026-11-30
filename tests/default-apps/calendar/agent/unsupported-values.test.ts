/**
 * A value the owner gave that the agent cannot use is asked about, never read
 * as "not said". Otherwise a two-day event becomes a 30-minute draft, a bad
 * time becomes some other time, and a series with a bad end repeats forever.
 */
import { describe, expect, it } from "vitest";
import { parseDateRef, parseIntentReply, runCalendarAgent } from "../../../../home/apps/calendar/src/agent";
import { setup } from "./agent-fixture";

const ALIASES = { e1: "cal-1/one" };
const draft = (fields: Record<string, unknown>) => JSON.stringify({ intent: "draft_event", title: "Offsite", date: { type: "tomorrow" }, time: "10:00", ...fields });

async function answerFor(reply: string) {
  const { deps, context, provider } = setup(reply);
  const answer = await runCalendarAgent("set it up", context, deps);
  return { answer, provider };
}

describe("calendar agent: values it cannot use", () => {
  it("asks for a supported length instead of drafting a 30-minute event for a 2-day request", async () => {
    expect(parseIntentReply(draft({ durationMinutes: 2880 }), ALIASES)).toMatchObject({
      type: "draft_event",
      durationMinutes: null,
      unsupported: [{ field: "durationMinutes", minutes: 2880 }],
    });
    const { answer } = await answerFor(draft({ durationMinutes: 2880 }));
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
    expect(answer.text).toContain("48 hours");
    expect(answer.text).toMatch(/5 min.*24 hours/);
  });

  it("asks about a length it cannot read, too short, or not whole", async () => {
    for (const durationMinutes of [2, 7.5, "two days", -30]) {
      const { answer } = await answerFor(draft({ durationMinutes }));
      expect(answer.kind, String(durationMinutes)).toBe("clarify");
    }
  });

  it("still treats a missing length as the default", async () => {
    for (const durationMinutes of [undefined, null]) {
      const { answer } = await answerFor(draft({ durationMinutes }));
      expect(answer.kind).toBe("draft");
    }
  });

  it("does not search for a different length of free time than the one asked for", async () => {
    for (const intent of ["find_slots", "propose_times"]) {
      const { answer, provider } = await answerFor(JSON.stringify({ intent, title: "Plan", durationMinutes: 2880 }));
      expect(answer.kind, intent).toBe("clarify");
      expect(provider.callsTo("getFreeBusy")).toHaveLength(0);
    }
  });

  it("asks about a time, date or window it cannot read instead of picking another", async () => {
    for (const fields of [
      { time: "25:00" },
      { time: 930 },
      { date: { type: "someday" } },
      { date: { type: "day_of_month", day: 3, month: 13 } },
      { date: { type: "weekday", day: "friday", which: "after-next" } },
      { date: null, time: null, window: { type: "next_days", days: 400 } },
    ]) {
      const { answer } = await answerFor(draft(fields));
      expect(answer.kind, JSON.stringify(fields)).toBe("clarify");
    }
  });

  it("asks for a shorter stretch instead of reading today's agenda for a window it cannot show", async () => {
    const reply = JSON.stringify({ intent: "agenda", window: { type: "next_days", days: 90 } });
    expect(parseIntentReply(reply, ALIASES)).toMatchObject({ type: "agenda", window: null, unsupported: [{ field: "windowDays", days: 90 }] });
    const { answer, provider } = await answerFor(reply);
    expect(answer.kind).toBe("clarify");
    expect(answer.text).toMatch(/up to 62 days/);
    expect(answer.events).toEqual([]);
    expect(provider.callsTo("listEvents")).toHaveLength(0);
  });

  it("asks about an agenda window it cannot read instead of answering about today", async () => {
    for (const window of [{ type: "someday" }, { type: "day", date: { type: "day_of_month", day: 3, month: 13 } }, "next week"]) {
      const { answer, provider } = await answerFor(JSON.stringify({ intent: "agenda", window }));
      expect(answer.kind, JSON.stringify(window)).toBe("clarify");
      expect(provider.callsTo("listEvents")).toHaveLength(0);
    }
  });

  it("still reads the agenda for a supported or missing window", async () => {
    for (const window of [undefined, null, { type: "next_days", days: 62 }, { type: "this_week" }]) {
      const { answer } = await answerFor(JSON.stringify({ intent: "agenda", window }));
      expect(answer.kind, JSON.stringify(window)).toBe("agenda");
    }
  });

  it("asks for fewer times instead of offering a default number", async () => {
    for (const intent of ["find_slots", "propose_times"]) {
      for (const count of [50, 0, "lots"]) {
        const { answer, provider } = await answerFor(JSON.stringify({ intent, title: "Plan", durationMinutes: 30, count }));
        expect(answer.kind, `${intent} ${JSON.stringify(count)}`).toBe("clarify");
        expect(provider.callsTo("getFreeBusy")).toHaveLength(0);
      }
    }
    const { answer } = await answerFor(JSON.stringify({ intent: "find_slots", durationMinutes: 30, count: 50 }));
    expect(answer.text).toMatch(/up to 10/);
  });

  it("asks about guests from an event it was not shown instead of leaving them off", async () => {
    const { answer } = await answerFor(draft({ attendeesFromEvent: "e99" }));
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
  });

  it("asks about a repeat it cannot set up exactly instead of changing it", async () => {
    for (const recurrence of [
      { freq: "fortnightly" },
      { freq: "weekly", interval: 500 },
      { freq: "weekly", count: 10_000 },
      { freq: "weekly", until: { type: "never" } },
      { freq: "weekly", byDay: ["TH", "XX"] },
      "weekly",
    ]) {
      const { answer } = await answerFor(draft({ recurrence }));
      expect(answer.kind, JSON.stringify(recurrence)).toBe("clarify");
      expect("draft" in answer).toBe(false);
    }
  });

  it("asks for another start or end instead of drafting a series with no end", async () => {
    // Tomorrow is Tuesday 24 November; the series was asked to end today.
    const { answer } = await answerFor(draft({ recurrence: { freq: "weekly", until: { type: "today" } } }));
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
    expect(answer.text).toMatch(/Tue 24 Nov/);
    expect(answer.text).toMatch(/start or end/);
  });

  it("asks again when the first free time it finds falls after the end of the series", async () => {
    // Sam is busy until Thursday morning; the series must end on Tuesday.
    const reply = JSON.stringify({
      intent: "draft_event", title: "Check-in", time: "11:00", window: { type: "next_days", days: 7 }, attendees: ["sam@example.com"],
      recurrence: { freq: "daily", until: { type: "tomorrow" } },
    });
    const { answer } = await answerFor(reply);
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
  });

  it("keeps the end of a series exactly as asked", async () => {
    const until = await answerFor(draft({ recurrence: { freq: "weekly", until: { type: "offset", days: 21 } } }));
    expect(until.answer.kind).toBe("draft");
    expect("draft" in until.answer && until.answer.draft.recurrence).toEqual({ freq: "weekly", interval: 1, until: "2026-12-14T23:59:59-05:00" });
    const count = await answerFor(draft({ recurrence: { freq: "weekly", count: 4 } }));
    expect("draft" in count.answer && count.answer.draft.recurrence).toEqual({ freq: "weekly", interval: 1, count: 4 });
  });

  it("asks which end to use when a series names both an end date and a number of meetings", async () => {
    const { answer } = await answerFor(draft({ recurrence: { freq: "weekly", until: { type: "offset", days: 21 }, count: 10 } }));
    expect(answer.kind).toBe("clarify");
    expect("draft" in answer).toBe(false);
  });

  it("asks about guests it cannot read instead of leaving them off", async () => {
    for (const attendees of ["ana@example.com", [{ email: "ana@example.com" }], [42]]) {
      const { answer } = await answerFor(draft({ attendees }));
      expect(answer.kind, JSON.stringify(attendees)).toBe("clarify");
    }
    const { answer } = await answerFor(draft({ attendees: [] }));
    expect(answer.kind).toBe("draft");
  });

  it("says a move keeps the length even when the asked-for length is out of range", () => {
    expect(parseIntentReply(JSON.stringify({ intent: "reschedule", event: "e1", date: { type: "tomorrow" }, time: "10:00", durationMinutes: 2880 }), ALIASES))
      .toMatchObject({ type: "reschedule", asksForChanges: true });
  });

  it("asks about a move to a time it cannot read", async () => {
    const { deps, context, prompts } = setup((prompt) => {
      const alias = /^\[(e\d+)\][^\n]*"1:1 with Sam"/m.exec(prompt)?.[1];
      return JSON.stringify({ intent: "reschedule", event: alias, date: { type: "tomorrow" }, time: "24:30" });
    });
    const answer = await runCalendarAgent("move my 1:1 with Sam", context, deps);
    expect(prompts).toHaveLength(1);
    expect(answer.kind).toBe("clarify");
  });

  it("rejects a day reference with a month or 'which' it does not know", () => {
    expect(parseDateRef({ type: "day_of_month", day: 3, month: 13 })).toBeNull();
    expect(parseDateRef({ type: "weekday", day: "friday", which: "last" })).toBeNull();
    expect(parseDateRef({ type: "day_of_month", day: 3, month: null })).toEqual({ type: "day_of_month", day: 3 });
    expect(parseDateRef({ type: "weekday", day: "friday", which: null })).toEqual({ type: "weekday", day: "friday" });
  });
});
