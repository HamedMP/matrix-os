/**
 * Guest edits are a change to the guest list Google holds now, never a
 * replacement with the list the edit started from: a guest someone else
 * added while the owner's edit was open must survive the save.
 */
import { describe, expect, it } from "vitest";
import { createGoogleCalendarProvider } from "../../../../home/apps/_shared/office-accounts/calendar/index";
import { calendarAccountId, type CalendarAccount } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { FakeBridge, statusError } from "./fake-bridge";
import { GOOGLE_TIMED_EVENT } from "./google-fixtures";

const SERVICE = "google_calendar";
const PRIMARY = "owner@example.com";
const ACCOUNT: CalendarAccount = { id: calendarAccountId("google", PRIMARY), provider: "google", address: PRIMARY, displayName: "Owner" };
const WEEK = { start: "2026-11-23T00:00:00Z", end: "2026-11-30T00:00:00Z" };
const OWNER = { email: PRIMARY, organizer: true, self: true, responseStatus: "accepted" };
const ANA = { email: "ana@example.com", displayName: "Ana Lima", responseStatus: "tentative" };
const BO = { email: "bo@example.com", responseStatus: "accepted" };
const DAVE = { email: "dave@example.com", responseStatus: "declined" };
const ROOM = { email: "c_room4@resource.calendar.google.com", displayName: "Room 4", resource: true, responseStatus: "accepted" };
const ROOM_5 = { email: "c_room5@resource.calendar.google.com", displayName: "Room 5", resource: true, responseStatus: "accepted" };

/** The event as the owner saw it when they opened the edit: Ana is the only guest. */
const OPENED = { ...GOOGLE_TIMED_EVENT, etag: "\"opened\"", attendees: [OWNER, ANA, ROOM] };
/** Google's copy at save time: Bo was added by someone else after the edit opened. */
const NOW = { ...GOOGLE_TIMED_EVENT, etag: "\"now\"", attendees: [OWNER, ANA, BO, ROOM] };
const SENT_OWNER = { email: PRIMARY, responseStatus: "accepted" };
const SENT_ANA = { email: "ana@example.com", displayName: "Ana Lima", responseStatus: "tentative" };
const SENT_BO = { email: "bo@example.com", responseStatus: "accepted" };
const SENT_ROOM = { email: ROOM.email, displayName: "Room 4", responseStatus: "accepted" };

/** The owner opened the event from a listing; `write` is Google's answer to the save. */
async function opened(current: Record<string, unknown> = NOW, write: unknown = current) {
  const bridge = new FakeBridge();
  const provider = createGoogleCalendarProvider({ account: ACCOUNT, label: "Work", bridge });
  bridge.reply(SERVICE, "list_events", { items: [OPENED], timeZone: "Europe/Berlin" });
  bridge.reply(SERVICE, "get_event", current);
  bridge.reply(SERVICE, "update_event_details", write);
  const [event] = await provider.listEvents({ calendarIds: [PRIMARY], ...WEEK });
  return { bridge, provider, event };
}

describe("Google calendar adapter: guest changes apply to the guest list Google holds now", () => {
  it("keeps a guest added elsewhere after the edit opened when the owner adds another", async () => {
    const { bridge, provider, event } = await opened();

    await provider.updateEvent(event.id, { attendeeChanges: { add: [{ address: "Cy@Example.com", name: "Cy" }], remove: [] } }, { sendInvites: true });

    expect(bridge.calls.map((call) => call.action)).toEqual(["list_events", "get_event", "update_event_details"]);
    const sent = bridge.callsTo("update_event_details")[0].params;
    expect(sent.attendees).toEqual([SENT_OWNER, SENT_ANA, SENT_BO, { email: "cy@example.com", displayName: "Cy" }, SENT_ROOM]);
    expect(sent.etag).toBe(NOW.etag);
  });

  it("removes only the guest the owner removed and keeps the one added elsewhere", async () => {
    const { bridge, provider, event } = await opened();

    await provider.updateEvent(event.id, { attendeeChanges: { add: [], remove: ["ANA@example.com"] } }, { sendInvites: true });

    expect(bridge.callsTo("update_event_details")[0].params.attendees).toEqual([SENT_OWNER, SENT_BO, SENT_ROOM]);
  });

  it("keeps a guest someone else re-added unless the owner removes them in this edit", async () => {
    // The owner removed Dave in an earlier edit; someone else invited him again meanwhile.
    const readded = { ...NOW, attendees: [OWNER, ANA, DAVE, ROOM] };
    const kept = await opened(readded);
    await kept.provider.updateEvent(kept.event.id, { attendeeChanges: { add: [], remove: ["ana@example.com"] } }, { sendInvites: true });
    expect(kept.bridge.callsTo("update_event_details")[0].params.attendees).toEqual([
      SENT_OWNER, { email: "dave@example.com", responseStatus: "declined" }, SENT_ROOM,
    ]);

    const removed = await opened(readded);
    await removed.provider.updateEvent(removed.event.id, { attendeeChanges: { add: [], remove: ["dave@example.com"] } }, { sendInvites: true });
    expect(removed.bridge.callsTo("update_event_details")[0].params.attendees).toEqual([SENT_OWNER, SENT_ANA, SENT_ROOM]);
  });

  it("adds a guest someone else already invited once, keeping their answer", async () => {
    const { bridge, provider, event } = await opened();

    await provider.updateEvent(event.id, { attendeeChanges: { add: [{ address: "bo@example.com", optional: true }], remove: [] } }, { sendInvites: true });

    expect(bridge.callsTo("update_event_details")[0].params.attendees).toEqual([
      SENT_OWNER, SENT_ANA, { email: "bo@example.com", optional: true, responseStatus: "accepted" }, SENT_ROOM,
    ]);
  });

  it("changes a guest's optional flag without re-inviting a guest removed elsewhere", async () => {
    const anaRemoved = { ...NOW, attendees: [OWNER, BO, ROOM] };
    const { bridge, provider, event } = await opened(anaRemoved);

    await provider.updateEvent(event.id, {
      attendeeChanges: { add: [], remove: [], update: [{ address: "bo@example.com", optional: true }, { address: "ana@example.com", optional: true }] },
    }, { sendInvites: true });

    expect(bridge.callsTo("update_event_details")[0].params.attendees).toEqual([
      SENT_OWNER, { email: "bo@example.com", optional: true, responseStatus: "accepted" }, SENT_ROOM,
    ]);
  });

  it("clears the optional flag when an update sets it to false", async () => {
    const optionalBo = { ...NOW, attendees: [OWNER, { ...BO, optional: true }, ROOM] };
    const { bridge, provider, event } = await opened(optionalBo);

    await provider.updateEvent(event.id, { attendeeChanges: { add: [], remove: [], update: [{ address: "bo@example.com", optional: false }] } }, { sendInvites: true });

    expect(bridge.callsTo("update_event_details")[0].params.attendees).toEqual([SENT_OWNER, SENT_BO, SENT_ROOM]);
  });

  it("keeps the rooms Google holds now, including one booked after the edit opened", async () => {
    const roomAdded = { ...NOW, attendees: [...NOW.attendees, ROOM_5] };
    const { bridge, provider, event } = await opened(roomAdded);

    await provider.updateEvent(event.id, { attendeeChanges: { add: [], remove: ["ana@example.com", ROOM.email] } }, { sendInvites: true });

    expect(bridge.callsTo("update_event_details")[0].params.attendees).toEqual([
      SENT_OWNER, SENT_BO, SENT_ROOM, { email: ROOM_5.email, displayName: "Room 5", responseStatus: "accepted" },
    ]);
  });

  it("reports a conflict when the event changes between the read and the write", async () => {
    const { bridge, provider, event } = await opened(NOW, () => { throw statusError(412); });

    await expect(provider.updateEvent(event.id, { attendeeChanges: { add: [{ address: "cy@example.com" }], remove: [] } }, { sendInvites: true }))
      .rejects.toMatchObject({ code: "conflict" });
    expect(bridge.callsTo("update_event_details")[0].params.etag).toBe(NOW.etag);
  });

  it("refuses a guest both added and removed, and an empty guest change, without a provider call", async () => {
    const { bridge, provider, event } = await opened();
    const calls = bridge.calls.length;

    await expect(provider.updateEvent(event.id, { attendeeChanges: { add: [{ address: "cy@example.com" }], remove: ["CY@example.com"] } }, { sendInvites: true }))
      .rejects.toMatchObject({ code: "not_supported" });
    await expect(provider.updateEvent(event.id, { attendeeChanges: { add: [], remove: ["not an address"] } }, { sendInvites: true }))
      .rejects.toMatchObject({ code: "not_supported" });
    await expect(provider.updateEvent(event.id, { attendeeChanges: { add: [], remove: [], update: [] } }, { sendInvites: true }))
      .rejects.toMatchObject({ code: "not_supported", message: "Nothing to change." });
    expect(bridge.calls).toHaveLength(calls);
  });
});
