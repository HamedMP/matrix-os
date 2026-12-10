/**
 * An all-day vacation or out-of-office day blocks every time the agent
 * suggests on those dates; an all-day event shown as free does not.
 */
import { describe, expect, it } from "vitest";
import { dayKeyAt } from "../../../../home/apps/calendar/src/model/dates";
import { runCalendarAgent } from "../../../../home/apps/calendar/src/agent";
import { allDay } from "../model/fixtures";
import { setup } from "./agent-fixture";

const NY = "America/New_York";
const WINDOW = { type: "next_days", days: 4 };

function withAllDay(reply: string, extra: ReturnType<typeof allDay>[]) {
  const fixture = setup(reply);
  fixture.provider.events.push(...extra);
  return fixture;
}

const days = (slots: Array<{ start: string }>) => [...new Set(slots.map((slot) => dayKeyAt(Date.parse(slot.start), NY)))];

describe("calendar agent: all-day events and free time", () => {
  for (const intent of ["find_slots", "propose_times"]) {
    it(`${intent} skips the days of a busy or out-of-office all-day event`, async () => {
      const { deps, context } = withAllDay(JSON.stringify({ intent, window: WINDOW, count: 3 }), [
        // Monday to Tuesday on vacation, Wednesday out of office: the first free time is Thursday.
        allDay("work/vacation", "2026-11-23", "2026-11-25", { calendarId: "work" }),
        allDay("work/away", "2026-11-25", "2026-11-26", { calendarId: "work", showAs: "outOfOffice" }),
      ]);
      const answer = await runCalendarAgent("find me time", context, deps);
      expect(answer.slots).toHaveLength(3);
      expect(days(answer.slots)).toEqual(["2026-11-26"]);
    });
  }

  it("still suggests times on the day of an all-day event shown as free", async () => {
    const { deps, context } = withAllDay(JSON.stringify({ intent: "find_slots", window: { type: "day", date: { type: "tomorrow" } }, count: 3 }), [
      allDay("work/birthday", "2026-11-24", "2026-11-25", { calendarId: "work", showAs: "free" }),
    ]);
    const answer = await runCalendarAgent("find me time tomorrow", context, deps);
    expect(days(answer.slots)).toEqual(["2026-11-24"]);
  });

  it("drafts a meeting at a named time on a day after a multi-day vacation", async () => {
    const { deps, context } = withAllDay(JSON.stringify({ intent: "draft_event", title: "Sync", time: "11:00", window: WINDOW }), [
      allDay("work/vacation", "2026-11-23", "2026-11-26", { calendarId: "work" }),
    ]);
    const answer = await runCalendarAgent("sync at 11 this week", context, deps);
    expect(answer.kind).toBe("draft");
    expect("draft" in answer && answer.draft.start).toBe("2026-11-26T11:00:00-05:00");
  });
});
