import { describe, expect, it } from "vitest";
import { createGoogleCalendarProvider } from "../../../../home/apps/_shared/office-accounts/calendar/index";
import {
  ProviderError,
  calendarAccountId,
  instantFromWallTime,
  type CalendarAccount,
  type EventDraft,
} from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { FakeBridge, statusError } from "./fake-bridge";

/**
 * Spec 2788 (C4): a calendar proposal is added exactly once. Codex round 8 P1 #1:
 * the same proposal accepted from two windows created two events and invited the
 * guests twice, because the create carried nothing that tied it to the proposal.
 */
const SERVICE = "google_calendar";
const CREATE = "create_event_with_attendees";
const ACCOUNT: CalendarAccount = { id: calendarAccountId("google", "owner@example.com"), provider: "google", address: "owner@example.com", displayName: "Owner" };
const PRIMARY = "owner@example.com";
const TEAM = "c_team1234@group.calendar.google.com";
const PROPOSAL = "agent:row-42";

/** One window: its own adapter (own salt, own cache) on the shared account. */
function windowOn(bridge: FakeBridge) {
  return createGoogleCalendarProvider({ account: ACCOUNT, label: "owner@example.com", bridge });
}

function draft(overrides: Partial<EventDraft> = {}): EventDraft {
  return {
    calendarId: PRIMARY,
    title: "Kickoff",
    start: instantFromWallTime("2026-11-23T09:00:00", "Europe/Berlin"),
    end: instantFromWallTime("2026-11-23T10:00:00", "Europe/Berlin"),
    allDay: false,
    timeZone: "Europe/Berlin",
    location: "",
    descriptionText: "",
    attendees: [{ address: "ana@example.com" }],
    addOnlineMeeting: false,
    ...overrides,
  };
}

function stored(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, status: "confirmed", summary: "Kickoff",
    start: { dateTime: "2026-11-23T09:00:00+01:00", timeZone: "Europe/Berlin" },
    end: { dateTime: "2026-11-23T10:00:00+01:00", timeZone: "Europe/Berlin" },
    attendees: [{ email: "ana@example.com", responseStatus: "needsAction" }],
    ...extra,
  };
}

/** The event id a proposal create sends, read from a throwaway window. */
async function idFor(proposalId: string, calendarId = PRIMARY): Promise<string> {
  const bridge = new FakeBridge().reply(SERVICE, CREATE, stored("probe"));
  await windowOn(bridge).createEvent(draft({ calendarId }), { sendInvites: false, proposalId });
  return String(bridge.calls[0]!.params.id);
}

describe("Google calendar adapter: a proposal is added once", () => {
  it("sends the same event id for one proposal from every window, and none for a hand-made event", async () => {
    const id = await idFor(PROPOSAL);
    expect(id).toMatch(/^[a-v0-9]{5,64}$/);
    expect(await idFor(PROPOSAL)).toBe(id);
    expect(await idFor("agent:row-43")).not.toBe(id);
    expect(await idFor(PROPOSAL, TEAM)).not.toBe(id);

    const bridge = new FakeBridge().reply(SERVICE, CREATE, stored(id), stored("handmade01"));
    await windowOn(bridge).createEvent(draft(), { sendInvites: true, proposalId: PROPOSAL });
    await windowOn(bridge).createEvent(draft(), { sendInvites: true });
    const [fromProposal, byHand] = bridge.callsTo(CREATE);
    expect(fromProposal!.params).toMatchObject({ id, proposalId: PROPOSAL, sendUpdates: "all" });
    expect(byHand!.params).not.toHaveProperty("id");
    expect(byHand!.params).not.toHaveProperty("proposalId");
  });

  // 502 is how the gateway reports Google's duplicate-id refusal; 409 and 412 are what
  // a later gateway might pass through. Each must end in the first window's event.
  it.each([502, 409, 412])("resolves the second window's create to the first event when the insert is refused (%i)", async (status) => {
    const id = await idFor(PROPOSAL);
    const bridge = new FakeBridge()
      .reply(SERVICE, CREATE, stored(id))
      .fail(SERVICE, CREATE, statusError(status))
      .reply(SERVICE, "get_event", stored(id, { etag: "\"2\"" }));

    const first = await windowOn(bridge).createEvent(draft(), { sendInvites: true, proposalId: PROPOSAL });
    const second = await windowOn(bridge).createEvent(draft(), { sendInvites: true, proposalId: PROPOSAL });

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({ id: `${PRIMARY}/${id}`, title: "Kickoff" });
    // Two inserts were sent and Google accepted one; the refused one invites nobody,
    // and nothing else that could notify a guest follows it.
    expect(bridge.calls.map((call) => call.action)).toEqual([CREATE, CREATE, "get_event"]);
    expect(bridge.callsTo("get_event")[0]!.params).toEqual({ calendarId: PRIMARY, eventId: id });
  });

  it("does not add the proposal again after its event was deleted", async () => {
    const id = await idFor(PROPOSAL);
    const bridge = new FakeBridge()
      .fail(SERVICE, CREATE, statusError(502))
      .reply(SERVICE, "get_event", { id, status: "cancelled" });

    const error = await windowOn(bridge).createEvent(draft(), { sendInvites: true, proposalId: PROPOSAL }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe("not_supported");
    expect((error as ProviderError).message).toBe("This proposal was already added, and its event was deleted since.");
    expect(bridge.callsTo(CREATE)).toHaveLength(1);
  });

  it("keeps the create's own failure when no event with that id exists", async () => {
    const bridge = new FakeBridge()
      .fail(SERVICE, CREATE, statusError(502))
      .fail(SERVICE, "get_event", statusError(502));

    const error = await windowOn(bridge).createEvent(draft(), { sendInvites: true, proposalId: PROPOSAL }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe("failed");
    expect((error as ProviderError).message).not.toContain("tenant-42");
    expect(bridge.callsTo(CREATE)).toHaveLength(1);
  });

  it.each([
    ["a hand-made event", 502, {}],
    ["a rate-limited proposal", 429, { proposalId: PROPOSAL }],
    ["a proposal the app may not create", 403, { proposalId: PROPOSAL }],
  ])("does not look for an existing event after a failed create of %s", async (_name, status, key) => {
    const bridge = new FakeBridge().fail(SERVICE, CREATE, statusError(status));
    await expect(windowOn(bridge).createEvent(draft(), { sendInvites: true, ...key })).rejects.toBeInstanceOf(ProviderError);
    expect(bridge.calls.map((call) => call.action)).toEqual([CREATE]);
  });
});
