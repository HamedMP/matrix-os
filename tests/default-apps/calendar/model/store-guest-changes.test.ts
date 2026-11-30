import { describe, expect, it } from "vitest";
import type { CalendarAttendee, EventChanges } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { calendarInfo, FakeCalendarProvider } from "./fake-provider";
import { event } from "./fixtures";

// Saving an edit sends who was invited or uninvited since the draft opened,
// never the whole guest list: a full list would drop guests someone else added
// while the draft was open.

const NOW = Date.parse("2026-11-23T15:00:00Z");
const ACCOUNT = { id: "google:me@example.com", provider: "google" as const, address: "me@example.com", displayName: "Me" };

const guest = (address: string, extra: Partial<CalendarAttendee> = {}): CalendarAttendee => ({
  address, name: "", response: "accepted", organizer: false, ...extra,
});

function setup() {
  const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
  provider.events = [
    event({
      id: "work/review", calendarId: "work", title: "Review", start: "2026-11-24T15:00:00Z", end: "2026-11-24T16:00:00Z",
      attendees: [guest("me@example.com", { organizer: true }), guest("a@example.com", { name: "Ana" }), guest("b@example.com", { optional: true })],
    }),
  ];
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => NOW,
    log: () => undefined,
  });
  return { store, provider };
}

function sentChanges(provider: FakeCalendarProvider): EventChanges {
  const calls = provider.callsTo("updateEvent");
  expect(calls).toHaveLength(1);
  return calls[0].args[1] as EventChanges;
}

describe("calendar store: guest changes on an edit", () => {
  it("sends an added guest as an addition, not the whole list", async () => {
    const { store, provider } = setup();
    await store.init();
    expect(store.openEditDraft("work/review")).toBe(true);
    store.addDraftAttendee({ address: "C@example.com" });
    expect(await store.saveDraft({ sendInvites: true })).toBe(true);
    const changes = sentChanges(provider);
    expect(changes).toEqual({ attendeeChanges: { add: [{ address: "c@example.com" }], remove: [] } });
    expect("attendees" in changes).toBe(false);
  });

  it("sends a removed guest by address only", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.removeDraftAttendee("a@example.com");
    expect(await store.saveDraft({ sendInvites: false })).toBe(true);
    expect(sentChanges(provider)).toEqual({ attendeeChanges: { add: [], remove: ["a@example.com"] } });
  });

  it("sends a cleared optional flag explicitly", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.setDraftAttendeeOptional("b@example.com", false);
    expect(await store.saveDraft({ sendInvites: false })).toBe(true);
    expect(sentChanges(provider)).toEqual({
      attendeeChanges: { add: [], remove: [], update: [{ address: "b@example.com", optional: false }] },
    });
  });

  it("sends no guest change when only the time moved", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.setDraftTimes("2026-11-24T13:00", "2026-11-24T14:00");
    expect(await store.saveDraft({ sendInvites: false })).toBe(true);
    const changes = sentChanges(provider);
    expect(changes.start).toBeDefined();
    expect("attendeeChanges" in changes).toBe(false);
    expect("attendees" in changes).toBe(false);
  });

  it("previews the guest changes while the save is in flight", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.removeDraftAttendee("a@example.com");
    store.setDraftAttendeeOptional("b@example.com", false);
    store.addDraftAttendee({ address: "c@example.com", name: "Cy" });
    provider.holdWrites = true;
    const saving = store.saveDraft({ sendInvites: false });
    await Promise.resolve();
    const shown = store.getSnapshot().events.find((item) => item.id === "work/review");
    expect(shown?.attendees).toEqual([
      guest("me@example.com", { organizer: true }),
      guest("b@example.com"),
      { address: "c@example.com", name: "Cy", response: "needsAction", organizer: false },
    ]);
    provider.release();
    expect(await saving).toBe(true);
  });
});
