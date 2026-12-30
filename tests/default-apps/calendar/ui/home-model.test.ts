import { describe, expect, it } from "vitest";
import { freeBusyRows, toApprove, todayTimeline, uncheckedAccounts, upcoming } from "../../../../home/apps/calendar/src/ui/home/home-model";
import type { Proposal } from "../../../../home/apps/calendar/src/model/proposals";
import { event } from "../model/fixtures";

/** Monday 23 November 2026, 10:00 in New York. */
const NOW = Date.parse("2026-11-23T15:00:00Z");
const ZONE = "America/New_York";
const events = [
  event({ id: "a", calendarId: "work", title: "Standup", start: "2026-11-23T14:00:00Z", end: "2026-11-23T14:30:00Z" }),
  event({ id: "b", calendarId: "work", title: "Dentist", start: "2026-11-23T18:00:00Z", end: "2026-11-23T19:00:00Z" }),
  event({ id: "c", calendarId: "work", title: "Board prep", start: "2026-11-24T15:00:00Z", end: "2026-11-24T16:00:00Z" }),
];
function proposal(id: string, start: string, end: string, title = "Kickoff"): Proposal {
  return { id: `agent:${id}`, source: "agent", start, end, title, attendees: [], note: "Ana asked for a kickoff" };
}

describe("Calendar Today home model (CAL-3)", () => {
  // Fault: "Free" is drawn while an account could not be checked (vacuous free time).
  it("draws free gaps only when every account answered", () => {
    const answered = todayTimeline({ events, proposals: [], timeZone: ZONE, now: NOW, allAccountsAnswered: true });
    expect(answered.some((entry) => entry.kind === "free")).toBe(true);
    const unchecked = todayTimeline({ events, proposals: [], timeZone: ZONE, now: NOW, allAccountsAnswered: false });
    expect(unchecked.some((entry) => entry.kind === "free")).toBe(false);
  });

  // Fault: the Now marker sits in the wrong place, or a gap overlaps a busy event.
  it("orders the timeline with Now between past and future, and free gaps around busy time", () => {
    const timeline = todayTimeline({ events, proposals: [], timeZone: ZONE, now: NOW, allAccountsAnswered: true });
    expect(timeline.map((entry) => entry.kind === "free" ? `free@${entry.minute}+${entry.minutes}` : entry.kind === "now" ? "now" : (entry as { title: string }).title))
      .toEqual(["Standup", "now", "free@600+180", "Dentist", "free@840+240"]);
  });

  // Fault: an expired proposal is still offered, or a clash is not named.
  it("offers only future proposals and names a clash", () => {
    const items = toApprove([
      proposal("old", "2026-11-23T13:00:00Z", "2026-11-23T13:30:00Z", "Too late"),
      proposal("clash", "2026-11-23T18:30:00Z", "2026-11-23T19:30:00Z", "Design review"),
      proposal("ok", "2026-11-25T19:00:00Z", "2026-11-25T19:30:00Z"),
    ], events, NOW);
    expect(items.map((item) => [item.proposal.title, item.clash])).toEqual([["Design review", "Clashes with Dentist"], ["Kickoff", null]]);
  });

  // Fault: Upcoming repeats today or loses proposals.
  it("lists later days with proposals marked", () => {
    const next = upcoming(events, [proposal("p", "2026-11-25T19:00:00Z", "2026-11-25T19:30:00Z")], ZONE, NOW);
    expect(next.map((item) => [item.title, item.proposed])).toEqual([["Board prep", false], ["Kickoff", true]]);
  });
});

describe("free-busy across accounts (CAL-4)", () => {
  const accounts = [{ id: "acc-work", displayName: "Work Gmail", address: "me@work.example" }, { id: "acc-home", displayName: "Personal", address: "me@home.example" }];
  const calendars = [{ id: "work", accountId: "acc-work" }, { id: "home", accountId: "acc-home" }];

  // Fault: an account that could not be read is drawn as free.
  it("marks an unreadable account couldn't check, never free", () => {
    const rows = freeBusyRows({ accounts, calendars, events, unreadAccounts: ["acc-home"], timeZone: ZONE, now: NOW });
    expect(rows.find((row) => row.accountId === "acc-home")?.busy).toBeNull();
    expect(rows.find((row) => row.accountId === "acc-work")?.busy?.length).toBe(2);
  });

  // Fault: busy bars land outside the workday or in the wrong place.
  it("places today's busy time as fractions of 8:00–18:00", () => {
    const [work] = freeBusyRows({ accounts, calendars, events, unreadAccounts: [], timeZone: ZONE, now: NOW });
    expect(work?.busy).toEqual([{ from: 0.1, to: 0.15 }, { from: 0.5, to: 0.6 }]);
  });
});

describe("Today home busy time follows the free-time rule", () => {
  const allDayToday = event({ id: "ooo", title: "Out of office", allDay: true, showAs: "outOfOffice", start: "2026-11-23T00:00:00Z", end: "2026-11-24T00:00:00Z" });
  // Fault: a day marked out of office shows free time.
  it("draws no free time on an all-day busy day", () => {
    const timeline = todayTimeline({ events: [...events, allDayToday], proposals: [], timeZone: ZONE, now: NOW, allAccountsAnswered: true });
    expect(timeline.some((entry) => entry.kind === "free")).toBe(false);
  });

  // Fault: an event that began yesterday leaves this morning looking free.
  it("counts an overnight event that began yesterday", () => {
    const overnight = event({ id: "night", title: "Release", start: "2026-11-23T03:00:00Z", end: "2026-11-23T16:00:00Z" });
    const timeline = todayTimeline({ events: [...events, overnight], proposals: [], timeZone: ZONE, now: NOW, allAccountsAnswered: true });
    expect(timeline.filter((entry) => entry.kind === "free").map((entry) => `${entry.minute}+${(entry as { minutes: number }).minutes}`)).toEqual(["660+120", "840+240"]);
  });

  // Fault: an all-day busy day is not named as a clash.
  it("names an all-day clash", () => {
    const [item] = toApprove([proposal("p", "2026-11-23T19:30:00Z", "2026-11-23T20:00:00Z")], [allDayToday], NOW, ZONE);
    expect(item?.clash).toBe("Clashes with Out of office");
  });

  // Fault: all-day dates shift a day west of UTC, or declined invitations crowd Upcoming.
  it("keeps all-day dates as dates and leaves declined invitations out of Upcoming", () => {
    const tomorrow = event({ id: "t", title: "Offsite", allDay: true, start: "2026-11-24T00:00:00Z", end: "2026-11-25T00:00:00Z" });
    const declined = event({ id: "d", title: "Declined sync", myResponse: "declined", start: "2026-11-24T17:00:00Z", end: "2026-11-24T17:30:00Z" });
    const next = upcoming([tomorrow, declined], [], ZONE, NOW);
    expect(next.map((item) => [item.title, item.day])).toEqual([["Offsite", "2026-11-24"]]);
  });
});

describe("Today home on a day the clocks change", () => {
  // Fault: elapsed minutes are read as clock minutes, so a 13:00 meeting blocks 12:00 after spring-forward.
  it("blocks the meeting's clock time on New York's spring-forward day", () => {
    const now = Date.parse("2027-03-14T14:00:00Z"); // 10:00 EDT
    const meeting = event({ id: "m", title: "Lunch review", start: "2027-03-14T17:00:00Z", end: "2027-03-14T18:00:00Z" }); // 13:00-14:00 EDT
    const timeline = todayTimeline({ events: [meeting], proposals: [], timeZone: ZONE, now, allAccountsAnswered: true });
    expect(timeline.filter((entry) => entry.kind === "free").map((entry) => `${entry.minute}+${(entry as { minutes: number }).minutes}`)).toEqual(["600+180", "840+240"]);
  });
});

describe("Today home coverage (Codex P1)", () => {
  const accounts = [{ id: "a", address: "a@example.com" }, { id: "b", address: "b@example.com" }];
  // Fault: a hidden calendar's meetings are never read, yet its account's time reads as free.
  it("counts an account as checked only when all its calendars are shown and its events loaded", () => {
    const calendars = [{ id: "a1", accountId: "a", visible: true }, { id: "a2", accountId: "a", visible: false }, { id: "b1", accountId: "b", visible: true }];
    expect(uncheckedAccounts({ accounts, calendars, unreadAccounts: [], eventsStatus: "ready" })).toEqual(["a"]);
    expect(uncheckedAccounts({ accounts, calendars, unreadAccounts: ["b"], eventsStatus: "ready" })).toEqual(["a", "b"]);
    expect(uncheckedAccounts({ accounts, calendars: calendars.map((c) => ({ ...c, visible: true })), unreadAccounts: [], eventsStatus: "error" })).toEqual(["a", "b"]);
    expect(uncheckedAccounts({ accounts, calendars: calendars.map((c) => ({ ...c, visible: true })), unreadAccounts: [], eventsStatus: "ready" })).toEqual([]);
  });

  // Fault: an unchecked account's row draws an empty (free) track.
  it("draws an unchecked account's free-busy row as couldn't check", () => {
    const rows = freeBusyRows({ accounts, calendars: [{ id: "a1", accountId: "a" }, { id: "b1", accountId: "b" }], events: [], unreadAccounts: ["a"], timeZone: ZONE, now: NOW });
    expect(rows.map((row) => [row.accountId, row.busy === null])).toEqual([["a", true], ["b", false]]);
  });
});
