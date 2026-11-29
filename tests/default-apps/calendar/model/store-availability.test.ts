import { describe, expect, it } from "vitest";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { calendarInfo, FakeCalendarProvider } from "./fake-provider";
import { event } from "./fixtures";

const NOW = Date.parse("2026-11-23T15:00:00Z"); // Monday 10:00 in New York
const ACCOUNT = { id: "google:me@example.com", provider: "google" as const, address: "me@example.com", displayName: "Me" };

function setup() {
  const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
  provider.events = [
    event({ id: "work/sync", calendarId: "work", title: "Sync", start: "2026-11-23T15:00:00Z", end: "2026-11-23T16:00:00Z" }),
  ];
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => NOW,
    log: () => undefined,
  });
  return { store, provider };
}

describe("calendar store: suggestions while moving a meeting", () => {
  it("does not count the meeting being edited as busy, so its own time can be offered", async () => {
    const { store } = setup();
    await store.init();
    expect(store.openEditDraft("work/sync")).toBe(true);
    const [first] = store.findSlots({ durationMinutes: 60, maxResults: 1 });
    expect(first?.start).toBe("2026-11-23T10:00:00-05:00");
  });

  it("still counts that meeting as busy for a new event", async () => {
    const { store } = setup();
    await store.init();
    expect(store.openNewDraft()).toBe(true);
    const [first] = store.findSlots({ durationMinutes: 60, maxResults: 1 });
    expect(first?.start).toBe("2026-11-23T11:00:00-05:00");
  });
});
