import { describe, expect, it } from "vitest";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { PROPOSAL_EXPIRED_MESSAGE } from "../../../../home/apps/calendar/src/model/store-writes";
import { calendarInfo, FakeCalendarProvider } from "./fake-provider";

/**
 * Spec 2788 CAL-2: an agent proposal whose start has passed cannot be added.
 * Codex P1: expiry was checked when the composer opened, not when it saved, so
 * a composer left open past the start still created the event.
 */
const START = Date.parse("2026-11-23T16:00:00Z");
const ACCOUNT = { id: "google:me@example.com", provider: "google" as const, address: "me@example.com", displayName: "Me" };
const proposal = { id: "agent:p1", source: "agent" as const, start: "2026-11-23T16:00:00Z", end: "2026-11-23T16:30:00Z", title: "Kickoff", attendees: [], note: "" };

async function openProposal(expiry: boolean) {
  let clock = START - 10 * 60_000;
  const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => clock,
    log: () => undefined,
  });
  await store.init();
  store.setProposalExpiry(expiry);
  const [received] = store.receiveProposals([proposal], "agent");
  expect(store.openDraftFromProposal(received!.id)).toBe(true);
  return { store, provider, pass: () => { clock = START + 60_000; } };
}

describe("saving a draft opened from an agent proposal", () => {
  it("refuses once the proposal's start has passed, keeps the composer open and says why", async () => {
    const { store, provider, pass } = await openProposal(true);
    pass();
    expect(await store.saveDraft({ sendInvites: false })).toBe(false);
    expect(provider.callsTo("createEvent")).toHaveLength(0);
    expect(store.getSnapshot().draft?.error).toBe(PROPOSAL_EXPIRED_MESSAGE);
  });

  it("saves before the start, and keeps today's behaviour with the office flag off", async () => {
    const early = await openProposal(true);
    expect(await early.store.saveDraft({ sendInvites: false })).toBe(true);
    const off = await openProposal(false);
    off.pass();
    expect(await off.store.saveDraft({ sendInvites: false })).toBe(true);
  });
});
