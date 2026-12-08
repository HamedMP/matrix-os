/**
 * The Calendar Today home (spec 2788 CAL-3, Figma H.4 `3166:135354`), as pure
 * derivations over the store's state: today's timeline with a Now marker and
 * free gaps, the agent proposals to approve with their clashes, and the next
 * days. "Free" is drawn only when every connected account answered (CAL-4).
 */
import { instantToMs, type CalendarEvent } from "../../../../_shared/office-accounts/types/calendar";
import { dayKeyAt, wallMinutesAt, type DayKey } from "../../model/dates";
import type { Proposal } from "../../model/proposals";

/** Free gaps are looked for between these wall times, and only if at least this long. */
export const WORKDAY_START_MINUTE = 8 * 60;
export const WORKDAY_END_MINUTE = 18 * 60;
export const MIN_FREE_MINUTES = 30;
export const UPCOMING_MAX = 8;

export type TimelineEntry =
  | { kind: "event"; id: string; minute: number; title: string; tentative: boolean; agent: false; event: CalendarEvent }
  | { kind: "proposal"; id: string; minute: number; title: string; tentative: false; agent: true; proposal: Proposal }
  | { kind: "now"; id: "now"; minute: number }
  | { kind: "free"; id: string; minute: number; minutes: number };

export interface HomeInput {
  events: readonly CalendarEvent[];
  proposals: readonly Proposal[];
  timeZone: string;
  now: number;
  /** True only when accounts and events loaded and no connected account failed. */
  allAccountsAnswered: boolean;
}

function startsToday(start: string, today: DayKey, timeZone: string): boolean {
  return dayKeyAt(instantToMs(start), timeZone) === today;
}

/** Today's timed events and agent proposals in wall-time order, the Now marker, and free gaps. */
export function todayTimeline(input: HomeInput): TimelineEntry[] {
  const today = dayKeyAt(input.now, input.timeZone);
  const entries: TimelineEntry[] = [];
  for (const event of input.events) {
    if (event.allDay || !startsToday(event.start, today, input.timeZone) || event.myResponse === "declined") continue;
    entries.push({
      kind: "event", id: event.id, minute: wallMinutesAt(instantToMs(event.start), input.timeZone), title: event.title || "(No title)",
      tentative: event.myResponse === "tentative" || event.myResponse === "needsAction", agent: false, event,
    });
  }
  for (const proposal of input.proposals) {
    if (proposal.source !== "agent" || !startsToday(proposal.start, today, input.timeZone) || instantToMs(proposal.start) <= input.now) continue;
    entries.push({ kind: "proposal", id: proposal.id, minute: wallMinutesAt(instantToMs(proposal.start), input.timeZone), title: proposal.title || "Proposed time", tentative: false, agent: true, proposal });
  }
  entries.sort((a, b) => a.minute - b.minute);
  const nowMinute = wallMinutesAt(input.now, input.timeZone);
  const withNow = [...entries.filter((entry) => entry.minute <= nowMinute), { kind: "now" as const, id: "now" as const, minute: nowMinute }, ...entries.filter((entry) => entry.minute > nowMinute)];
  if (!input.allAccountsAnswered) return withNow;
  return [...withNow, ...freeGaps(input, today, nowMinute)].sort((a, b) => a.minute - b.minute || (a.kind === "now" ? -1 : 0));
}

/** Free gaps left today (after now, inside the workday), from busy events only. */
export function freeGaps(input: HomeInput, today: DayKey, nowMinute: number): TimelineEntry[] {
  const busy = input.events
    .filter((event) => !event.allDay && event.showAs !== "free" && event.myResponse !== "declined" && startsToday(event.start, today, input.timeZone))
    .map((event) => [wallMinutesAt(instantToMs(event.start), input.timeZone), endMinute(event, today, input.timeZone)] as const)
    .sort((a, b) => a[0] - b[0]);
  const gaps: TimelineEntry[] = [];
  let cursor = Math.max(WORKDAY_START_MINUTE, nowMinute);
  for (const [start, end] of busy) {
    if (start - cursor >= MIN_FREE_MINUTES && cursor < WORKDAY_END_MINUTE) gaps.push(gap(cursor, Math.min(start, WORKDAY_END_MINUTE)));
    cursor = Math.max(cursor, end);
  }
  if (WORKDAY_END_MINUTE - cursor >= MIN_FREE_MINUTES) gaps.push(gap(cursor, WORKDAY_END_MINUTE));
  return gaps;
}

function endMinute(event: CalendarEvent, today: DayKey, timeZone: string): number {
  const end = instantToMs(event.end);
  return dayKeyAt(end, timeZone) === today ? wallMinutesAt(end, timeZone) : 24 * 60;
}

function gap(start: number, end: number): TimelineEntry {
  return { kind: "free", id: `free-${start}`, minute: start, minutes: end - start };
}

export interface ApprovalItem {
  proposal: Proposal;
  /** "Clashes with Dentist" when a busy event overlaps, else null. */
  clash: string | null;
}

/** Agent proposals still in the future, earliest first, each with its first clash. Expired ones are left out (CAL-2). */
export function toApprove(proposals: readonly Proposal[], events: readonly CalendarEvent[], now: number): ApprovalItem[] {
  return proposals
    .filter((proposal) => proposal.source === "agent" && instantToMs(proposal.start) > now)
    .sort((a, b) => instantToMs(a.start) - instantToMs(b.start))
    .map((proposal) => {
      const start = instantToMs(proposal.start);
      const end = instantToMs(proposal.end);
      const clash = events.find((event) => !event.allDay && event.showAs !== "free" && event.myResponse !== "declined"
        && instantToMs(event.start) < end && start < instantToMs(event.end));
      return { proposal, clash: clash ? `Clashes with ${clash.title || "another event"}` : null };
    });
}

export interface UpcomingItem { id: string; day: DayKey; title: string; start: number; allDay: boolean; proposed: boolean }

/** Events and agent proposals after today, earliest first, at most {@link UPCOMING_MAX}. */
export function upcoming(events: readonly CalendarEvent[], proposals: readonly Proposal[], timeZone: string, now: number): UpcomingItem[] {
  const today = dayKeyAt(now, timeZone);
  const items: UpcomingItem[] = [
    ...events.map((event) => ({ id: event.id, day: dayKeyAt(instantToMs(event.start), timeZone), title: event.title || "(No title)", start: instantToMs(event.start), allDay: event.allDay, proposed: false })),
    ...proposals.filter((proposal) => proposal.source === "agent").map((proposal) => ({ id: proposal.id, day: dayKeyAt(instantToMs(proposal.start), timeZone), title: proposal.title || "Proposed time", start: instantToMs(proposal.start), allDay: false, proposed: true })),
  ];
  return items.filter((item) => item.day > today).sort((a, b) => a.start - b.start).slice(0, UPCOMING_MAX);
}

export interface FreeBusyRow {
  accountId: string;
  label: string;
  /** Busy spans today inside the workday, as fractions of it; null when the account could not be checked. */
  busy: Array<{ from: number; to: number }> | null;
}

/**
 * Today's busy time per connected account, between 8:00 and 18:00 (CAL-4).
 * An account whose calendars could not be read shows `busy: null` ("couldn't
 * check"), never an empty (free) row. The team row needs WS-11 `team.freeBusy`,
 * which is not produced in v1, so it is not drawn.
 */
export function freeBusyRows(input: {
  accounts: ReadonlyArray<{ id: string; displayName?: string; address: string }>;
  calendars: ReadonlyArray<{ id: string; accountId: string }>;
  events: readonly CalendarEvent[];
  unreadAccounts: readonly string[];
  timeZone: string;
  now: number;
}): FreeBusyRow[] {
  const today = dayKeyAt(input.now, input.timeZone);
  const span = WORKDAY_END_MINUTE - WORKDAY_START_MINUTE;
  const accountOf = new Map(input.calendars.map((calendar) => [calendar.id, calendar.accountId]));
  return input.accounts.map((account) => {
    const label = account.displayName || account.address || "Account";
    if (input.unreadAccounts.includes(account.id)) return { accountId: account.id, label, busy: null };
    const busy = input.events
      .filter((event) => accountOf.get(event.calendarId) === account.id && !event.allDay && event.showAs !== "free"
        && event.myResponse !== "declined" && startsToday(event.start, today, input.timeZone))
      .map((event) => {
        const from = (wallMinutesAt(instantToMs(event.start), input.timeZone) - WORKDAY_START_MINUTE) / span;
        const to = (endMinute(event, today, input.timeZone) - WORKDAY_START_MINUTE) / span;
        return { from: Math.max(0, Math.min(1, from)), to: Math.max(0, Math.min(1, to)) };
      })
      .filter((bar) => bar.to > bar.from)
      .sort((a, b) => a.from - b.from);
    return { accountId: account.id, label, busy };
  });
}
