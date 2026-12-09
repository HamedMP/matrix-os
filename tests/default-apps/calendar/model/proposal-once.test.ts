import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { createMemoryPersistence, type CalendarPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { calendarInfo, FakeCalendarProvider } from "./fake-provider";

/**
 * Spec 2788 (C4): a calendar proposal is added exactly once. Codex round 8 P1 #1:
 * the saving lock and the used-proposal history belong to one window, so the same
 * proposal accepted in two windows (or Web and Electron) reached the provider as
 * two unrelated creates: two events, two sets of invitations.
 */
const ACCOUNT = { id: "google:me@example.com", provider: "google" as const, address: "me@example.com", displayName: "Me" };
const proposal = {
  id: "p1", source: "agent" as const, start: "2026-11-23T16:00:00Z", end: "2026-11-23T16:30:00Z",
  title: "Kickoff", attendees: [{ address: "ana@example.com" }], note: "",
};
const ownerStore = () => createMemoryPersistence({ preferences: { timeZone: "America/New_York" } });

/** One Calendar window on the shared account; `persistence` is the owner's storage, shared by their windows. */
async function openWindow(provider: FakeCalendarProvider, persistence: CalendarPersistence = ownerStore(), offered = proposal) {
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence,
    now: () => Date.parse("2026-11-23T15:00:00Z"),
    log: () => undefined,
  });
  await store.init();
  const [received] = store.receiveProposals([offered], "agent");
  expect(store.openDraftFromProposal(received!.id)).toBe(true);
  return store;
}

describe("one proposal accepted in two Calendar windows", () => {
  it("adds one event and invites the guests once", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
    const windows = [await openWindow(provider), await openWindow(provider)];

    // Both windows save while neither has heard from the provider.
    provider.holdWrites = true;
    const saves = windows.map((store) => store.saveDraft({ sendInvites: true }));
    await vi.waitFor(() => expect(provider.callsTo("createEvent")).toHaveLength(2));
    provider.release();
    expect(await Promise.all(saves)).toEqual([true, true]);

    expect(provider.events).toHaveLength(1);
    expect(provider.invitationsSent).toBe(1);
    for (const store of windows) {
      const snapshot = store.getSnapshot();
      expect(snapshot.draft).toBeNull();
      expect(snapshot.proposals).toEqual([]);
    }
  });

  // Fault (Codex r10 P1 4): the event id a proposal's create asks for covers the calendar, so two windows
  // that chose different calendars made two events and invited the guests twice.
  it("adds one event when the two windows choose different calendars", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true }), calendarInfo("personal", { name: "Personal" })]);
    const owner = ownerStore();
    const [first, second] = [await openWindow(provider, owner), await openWindow(provider, owner)];
    first.patchDraft({ calendarId: "personal" });
    second.patchDraft({ calendarId: "work" });

    provider.holdWrites = true;
    const saves = [first, second].map((store) => store.saveDraft({ sendInvites: true }));
    await vi.waitFor(() => expect(second.getSnapshot().draft?.status).toBe("editing"));
    provider.release();
    expect(await Promise.all(saves)).toEqual([true, false]);
    provider.holdWrites = false;

    expect(provider.events.map((event) => event.calendarId)).toEqual(["personal"]);
    expect(provider.invitationsSent).toBe(1);
    // The second window keeps its draft and is told where the proposal went.
    expect(second.getSnapshot().draft?.error).toBe("This proposal was already added to Personal. Choose that calendar instead.");
    second.patchDraft({ calendarId: "personal" });
    expect(await second.saveDraft({ sendInvites: true })).toBe(true);
    expect(provider.events).toHaveLength(1);
    expect(provider.invitationsSent).toBe(1);
    expect(second.getSnapshot()).toMatchObject({ draft: null, proposals: [] });
  });

  // Fault: an approval outlives a create that never reached the calendar, so the owner can never pick another one.
  it("frees the proposal for another calendar only when its create never reached the first one", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true }), calendarInfo("personal")]);
    const owner = ownerStore();
    const store = await openWindow(provider, owner);
    provider.failNext = new ProviderError("rate_limited");
    expect(await store.saveDraft({ sendInvites: true })).toBe(false);
    store.patchDraft({ calendarId: "personal" });
    expect(await store.saveDraft({ sendInvites: true })).toBe(true);
    expect(provider.events.map((event) => event.calendarId)).toEqual(["personal"]);
    // A create that may have reached the calendar keeps its approval: another calendar could be a second event.
    const other = await openWindow(provider, owner, { ...proposal, id: "p2" });
    provider.failNext = new ProviderError("failed");
    expect(await other.saveDraft({ sendInvites: true })).toBe(false);
    other.patchDraft({ calendarId: "personal" });
    expect(await other.saveDraft({ sendInvites: true })).toBe(false);
    expect(provider.events).toHaveLength(1);
  });

  // Fault: the approval cannot be recorded, and the event is created anyway.
  it("creates nothing when the approval cannot be recorded", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
    const store = await openWindow(provider, { ...ownerStore(), approveProposal: async () => { throw new Error("storage down"); } });
    expect(await store.saveDraft({ sendInvites: true })).toBe(false);
    expect(provider.callsTo("createEvent")).toEqual([]);
    expect(store.getSnapshot().draft).toMatchObject({ status: "editing", error: expect.any(String) });
  });

  it("still adds a hand-made event each time it is saved", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
    for (const store of [await openWindow(provider), await openWindow(provider)]) {
      store.openDraftForGrid("2026-11-24", 13 * 60, 14 * 60);
      store.patchDraft({ title: "Standup" });
      expect(await store.saveDraft({ sendInvites: false })).toBe(true);
    }
    expect(provider.events).toHaveLength(2);
    expect(provider.callsTo("createEvent").map((call) => call.args[1])).toEqual([{ sendInvites: false }, { sendInvites: false }]);
  });
});
