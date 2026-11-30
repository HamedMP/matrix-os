import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { unreadAccountsMessage } from "../../../../home/apps/calendar/src/model/store-state";
import { agentContext } from "../../../../home/apps/calendar/src/ui/agent/store-bridge";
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

const OTHER = { id: "microsoft:me@work.example", provider: "microsoft" as const, address: "me@work.example", displayName: "Work" };

/** Two accounts; the work account's calendar list fails until `fixed` is set. */
function twoAccounts(options: { allFail?: boolean } = {}) {
  const home = new FakeCalendarProvider([calendarInfo("home", { primary: true })]);
  const work = new FakeCalendarProvider([calendarInfo("office", { primary: true, accountId: OTHER.id })]);
  // The work account holds the meeting a suggestion must not clash with.
  work.events = [event({ id: "office/review", calendarId: "office", title: "Review", start: "2026-11-23T15:00:00Z", end: "2026-11-23T16:00:00Z" })];
  let fixed = false;
  const failing = (provider: FakeCalendarProvider) => {
    const list = provider.listCalendars.bind(provider);
    provider.listCalendars = async () => {
      if (!fixed) throw new ProviderError("failed");
      return list();
    };
  };
  failing(work);
  if (options.allFail) failing(home);
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider: home }, { account: OTHER, provider: work }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => NOW,
    log: () => undefined,
  });
  return { store, home, work, fix: () => { fixed = true; } };
}

const CLASH = "Couldn't read me@work.example — times may clash. Refresh to try again.";

describe("calendar store: an account whose calendars did not load", () => {
  it("records the account and refuses to answer an event read without it", async () => {
    const { store } = twoAccounts();
    await store.init();
    const state = store.getSnapshot();
    expect(state.unreadAccounts).toEqual([OTHER.id]);
    expect(unreadAccountsMessage(state)).toBe(CLASH);
    // The agent is told too, so it refuses instead of answering from the accounts that loaded.
    expect(agentContext(state, NOW).unreadAccountsMessage).toBe(CLASH);
    await expect(store.readEvents(state.range.start, state.range.end)).rejects.toThrow(CLASH);
  });

  it("never treats an empty list as a read when every account failed", async () => {
    const { store } = twoAccounts({ allFail: true });
    await store.init();
    const state = store.getSnapshot();
    expect(state.calendars).toEqual([]);
    expect(state.unreadAccounts).toEqual([ACCOUNT.id, OTHER.id]);
    await expect(store.readEvents(state.range.start, state.range.end)).rejects.toThrow("Couldn't read me@example.com, me@work.example");
  });

  // Fault: when listing the accounts themselves failed, the empty calendar list was read as "no meetings".
  it("refuses reads when the accounts could not be listed, or are not listed yet", async () => {
    let connect = 0;
    const failing = createCalendarStore({
      connect: async () => { connect++; throw new Error("accounts down"); },
      persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
      now: () => NOW,
      log: () => undefined,
    });
    const before = failing.getSnapshot();
    await expect(failing.readEvents(before.range.start, before.range.end)).rejects.toThrow("still loading");
    await failing.init();
    const state = failing.getSnapshot();
    expect(connect).toBeGreaterThan(0);
    expect(state.accountsStatus).toBe("error");
    await expect(failing.readEvents(state.range.start, state.range.end)).rejects.toThrow("Couldn't read your calendar accounts");
  });

  it("offers no suggestions while an account is unread, so none can clash with its meetings", async () => {
    const { store } = twoAccounts();
    await store.init();
    expect(store.openNewDraft()).toBe(true);
    expect(store.findSlots({ durationMinutes: 60, maxResults: 1 })).toEqual([]);
    expect(store.getSnapshot().proposals.filter((proposal) => proposal.source === "assistant")).toEqual([]);
  });

  it("reads the failed account again on refresh and then answers", async () => {
    const { store, fix } = twoAccounts();
    await store.init();
    fix();
    await store.refresh();
    const state = store.getSnapshot();
    expect(state.unreadAccounts).toEqual([]);
    expect(unreadAccountsMessage(state)).toBeNull();
    expect(agentContext(state, NOW).unreadAccountsMessage).toBeNull();
    expect((await store.readEvents(state.range.start, state.range.end)).map((item) => item.title)).toEqual(["Review"]);
    expect(store.findSlots({ durationMinutes: 60, maxResults: 1 })[0]?.start).toBe("2026-11-23T11:00:00-05:00");
  });
});

describe("calendar store: refresh while the composer has guests", () => {
  // Outcome: a guest's newly booked time is busy after Refresh, so it is not suggested again.
  // Fault: refresh reloads events only and keeps the guest's old free/busy.
  it("reads the guests' busy time again, replacing what was cached", async () => {
    const { store, provider } = setup();
    await store.init();
    expect(store.openNewDraft()).toBe(true);
    await store.setAssistantAttendees(["ana@example.com"]);
    expect(store.findSlots({ durationMinutes: 60, maxResults: 1 })[0]?.start).toBe("2026-11-23T11:00:00-05:00");
    // Ana books 11:00-12:00 meanwhile.
    provider.busy = [{ address: "ana@example.com", start: "2026-11-23T16:00:00Z", end: "2026-11-23T17:00:00Z", status: "busy" }];
    await store.refresh();
    const { assistant } = store.getSnapshot();
    expect(assistant.status).toBe("ready");
    expect(assistant.busy).toEqual(provider.busy);
    expect(assistant.overlays["2026-11-23"]).toEqual([
      { address: "ana@example.com", dayKey: "2026-11-23", startMinute: 660, endMinute: 720, status: "busy" },
    ]);
    expect(store.findSlots({ durationMinutes: 60, maxResults: 1 })[0]?.start).toBe("2026-11-23T12:00:00-05:00");
  });

  it("reports a failed lookup and suggests nothing from the busy time it could not refresh", async () => {
    const { store, provider } = setup();
    await store.init();
    expect(store.openNewDraft()).toBe(true);
    await store.setAssistantAttendees(["ana@example.com"]);
    provider.getFreeBusy = async () => {
      throw new ProviderError("failed");
    };
    await store.refresh();
    const { assistant } = store.getSnapshot();
    expect(assistant.status).toBe("error");
    expect(assistant.error).toBeTruthy();
    expect(store.findSlots({ durationMinutes: 60, maxResults: 1 })).toEqual([]);
  });
});

describe("calendar store: overlapping account loads", () => {
  // Outcome: after repeated Refresh clicks, the newest answer decides which accounts are read.
  // Fault: an older calendar-list failure that lands last replaces the working list and marks the account unread again.
  it("ignores an older failed load that finishes after a newer one succeeded", async () => {
    const { store, work, fix } = twoAccounts();
    await store.init();
    expect(store.getSnapshot().unreadAccounts).toEqual([OTHER.id]);
    const list = work.listCalendars.bind(work);
    const held: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];
    work.listCalendars = () => new Promise<void>((resolve, reject) => held.push({ resolve, reject })).then(list);
    fix();
    const first = store.refresh();
    const second = store.refresh();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1].resolve();
    await second;
    expect(store.getSnapshot().unreadAccounts).toEqual([]);
    held[0].reject(new ProviderError("failed"));
    await first;

    const state = store.getSnapshot();
    expect(state.unreadAccounts).toEqual([]);
    expect(state.accountsStatus).toBe("ready");
    expect(state.accountsError).toBeNull();
    expect(state.calendars.map((calendar) => calendar.id)).toEqual(["home", "office"]);
    expect(unreadAccountsMessage(state)).toBeNull();
  });
});
