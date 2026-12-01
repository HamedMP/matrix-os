/**
 * "What is on Tuesday" counts the all-day events dated Tuesday only. Detects
 * the agenda counting Monday's or Wednesday's all-day event, which the week
 * already cached by the grid lists near Tuesday's edges.
 */
import { describe, expect, it } from "vitest";
import { runCalendarAgent } from "../../../../home/apps/calendar/src/agent";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { agentContext, createStoreAgentDeps } from "../../../../home/apps/calendar/src/ui/agent/store-bridge";
import { calendarInfo, FakeCalendarProvider } from "../model/fake-provider";
import { allDay } from "../model/fixtures";

// Monday 23 November 2026, 15:00 UTC.
const NOW = Date.parse("2026-11-23T15:00:00Z");
const ACCOUNT = { id: "google:me@example.com", provider: "google" as const, address: "me@example.com", displayName: "Me" };

async function agendaFor(timeZone: string, date: string) {
  const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
  provider.events = [
    allDay("work/mon", "2026-11-23", "2026-11-24", { calendarId: "work", title: "Monday off" }),
    allDay("work/wed", "2026-11-25", "2026-11-26", { calendarId: "work", title: "Wednesday off" }),
    allDay("work/trip", "2026-11-23", "2026-11-26", { calendarId: "work", title: "Trip" }),
  ];
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence: createMemoryPersistence({ preferences: { timeZone, view: "week" } }),
    now: () => NOW,
    log: () => undefined,
  });
  await store.init();
  const reply = JSON.stringify({ intent: "agenda", window: { type: "day", date: { type: "date", date } } });
  const deps = createStoreAgentDeps(store, { generate: async () => reply, isActive: () => false });
  return runCalendarAgent(`what is on ${date}`, agentContext(store.getSnapshot(), NOW), deps);
}

describe("calendar agent: all-day events in an agenda", () => {
  for (const timeZone of ["UTC", "Pacific/Auckland", "America/Los_Angeles"]) {
    it(`counts only the all-day events dated that day in ${timeZone}`, async () => {
      const tuesday = await agendaFor(timeZone, "2026-11-24");
      expect(tuesday.kind).toBe("agenda");
      expect(tuesday.events.map((item) => item.id)).toEqual(["work/trip"]);
      expect(tuesday.text).toContain("1 event");

      const wednesday = await agendaFor(timeZone, "2026-11-25");
      expect(wednesday.events.map((item) => item.id).sort()).toEqual(["work/trip", "work/wed"]);

      const thursday = await agendaFor(timeZone, "2026-11-26");
      expect(thursday.events).toEqual([]);
    });
  }
});
