import { describe, expect, it } from "vitest";
import type { CalendarAttendee, EventChanges } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { GUEST_LIST_CHANGED_MESSAGE } from "../../../../home/apps/calendar/src/model/store-writes";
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
    const recipients = await store.readDraftRecipients();
    expect(await store.saveDraft({ sendInvites: true, recipients: recipients ?? [] })).toBe(true);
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

// An update with `sendUpdates: "all"` reaches everyone on the guest list the
// provider holds when it writes, not the list the draft opened with. The owner
// must see that list before confirming, and a list that changes after they
// confirmed must stop the send.
describe("calendar store: who an update reaches", () => {
  function addRemoteGuest(provider: FakeCalendarProvider, address: string): void {
    provider.events = provider.events.map((item) => (item.id === "work/review" ? { ...item, attendees: [...item.attendees, guest(address)] } : item));
  }

  it("lists a guest added elsewhere after the draft opened", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.removeDraftAttendee("a@example.com");
    store.addDraftAttendee({ address: "c@example.com" });
    addRemoteGuest(provider, "bo@example.com");
    const recipients = await store.readDraftRecipients();
    // The removed guest is told too; the organizer is not a recipient.
    expect([...(recipients ?? [])].sort()).toEqual(["a@example.com", "b@example.com", "bo@example.com", "c@example.com"]);
    expect(provider.callsTo("updateEvent")).toHaveLength(0);
  });

  it("refuses the send when a guest is added after the owner confirmed, and sends nothing", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.patchDraft({ title: "Review v2" });
    const confirmed = await store.readDraftRecipients();
    expect(confirmed).not.toBeNull();
    addRemoteGuest(provider, "bo@example.com");
    expect(await store.saveDraft({ sendInvites: true, recipients: confirmed ?? [] })).toBe(false);
    expect(provider.callsTo("updateEvent")).toHaveLength(0);
    const draft = store.getSnapshot().draft;
    expect(draft?.status).toBe("editing");
    expect(draft?.error).toBe(GUEST_LIST_CHANGED_MESSAGE);
    // The owner reviews the new list and confirms again: now it sends.
    const again = await store.readDraftRecipients();
    expect(again).toContain("bo@example.com");
    expect(await store.saveDraft({ sendInvites: true, recipients: again ?? [] })).toBe(true);
    expect(provider.callsTo("updateEvent")[0].args[2]).toEqual({ sendInvites: true });
  });

  it("sends as before when the guest list did not change", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.patchDraft({ title: "Review v2" });
    const confirmed = await store.readDraftRecipients();
    expect([...(confirmed ?? [])].sort()).toEqual(["a@example.com", "b@example.com"]);
    expect(await store.saveDraft({ sendInvites: true, recipients: [...(confirmed ?? [])].reverse() })).toBe(true);
    expect(provider.callsTo("updateEvent")[0].args).toEqual(["work/review", { title: "Review v2" }, { sendInvites: true }]);
  });

  // Fault: a confirmation opened for event A, finishing after the owner opened a new draft,
  // saved that new draft and invited its guests, whom the owner never confirmed.
  it("sends nothing when the confirmed draft is no longer the open one", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.patchDraft({ title: "Review v2" });
    const confirmedDraft = store.getSnapshot().draft!.draft;
    const confirmed = await store.readDraftRecipients();
    store.closeDraft();
    store.openDraftForGrid("2026-11-25", 10 * 60);
    store.addDraftAttendee({ address: "bo@example.com" });
    expect(await store.saveDraft({ sendInvites: true, recipients: confirmed ?? [], confirmedDraft })).toBe(false);
    expect(provider.callsTo("createEvent")).toHaveLength(0);
    expect(provider.callsTo("updateEvent")).toHaveLength(0);
  });

  it("refuses a new event's invitation whose confirmed list is not its guests", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openDraftForGrid("2026-11-25", 10 * 60);
    store.addDraftAttendee({ address: "bo@example.com" });
    expect(await store.saveDraft({ sendInvites: true, recipients: ["a@example.com", "b@example.com"] })).toBe(false);
    expect(provider.callsTo("createEvent")).toHaveLength(0);
    expect(store.getSnapshot().draft?.error).toBe(GUEST_LIST_CHANGED_MESSAGE);
  });

  it("refuses to send an update the owner was not shown recipients for", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.patchDraft({ title: "Review v2" });
    expect(await store.saveDraft({ sendInvites: true })).toBe(false);
    expect(provider.callsTo("updateEvent")).toHaveLength(0);
    expect(store.getSnapshot().draft?.error).toBe(GUEST_LIST_CHANGED_MESSAGE);
  });

  it("refuses the send when the event cannot be read again", async () => {
    const { store, provider } = setup();
    await store.init();
    store.openEditDraft("work/review");
    store.patchDraft({ title: "Review v2" });
    const confirmed = await store.readDraftRecipients();
    provider.listEvents = async () => {
      throw new Error("upstream detail");
    };
    expect(await store.saveDraft({ sendInvites: true, recipients: confirmed ?? [] })).toBe(false);
    expect(provider.callsTo("updateEvent")).toHaveLength(0);
    expect(store.getSnapshot().draft?.error).not.toMatch(/upstream/);
  });
});
