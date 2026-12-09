import { describe, expect, it } from "vitest";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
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
  id: "agent:p1", source: "agent" as const, start: "2026-11-23T16:00:00Z", end: "2026-11-23T16:30:00Z",
  title: "Kickoff", attendees: [{ address: "ana@example.com" }], note: "",
};

/** One Calendar window on the shared account. */
async function openWindow(provider: FakeCalendarProvider) {
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => Date.parse("2026-11-23T15:00:00Z"),
    log: () => undefined,
  });
  await store.init();
  return store;
}

describe("one proposal accepted in two Calendar windows", () => {
  it("adds one event and invites the guests once", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
    const windows = [await openWindow(provider), await openWindow(provider)];
    for (const store of windows) {
      const [received] = store.receiveProposals([proposal], "agent");
      expect(store.openDraftFromProposal(received!.id)).toBe(true);
    }

    // Both windows save while neither has heard from the provider.
    provider.holdWrites = true;
    const saves = windows.map((store) => store.saveDraft({ sendInvites: true }));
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
