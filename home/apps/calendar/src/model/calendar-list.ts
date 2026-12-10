/**
 * The calendar list the store shows: one copy of each calendar, built from
 * every account's `listCalendars` reply, with the owner's visibility choices.
 */
import type { CalendarInfo } from "../../../_shared/office-accounts/types/calendar";
import type { CalendarPreferences } from "./preferences";
import { MAX_CALENDARS_PER_ACCOUNT, MAX_VISIBLE_CALENDARS, type CalendarConnection } from "./store-state";

/** True when `candidate` serves a calendar better than `current`: it can write, or else it is its account's own. */
function betterCopy(candidate: CalendarInfo, current: CalendarInfo): boolean {
  if (candidate.writable !== current.writable) return candidate.writable;
  return candidate.primary && !current.primary;
}

/**
 * One copy of each calendar. Two accounts can list the same shared calendar
 * with different access; the whole app knows a calendar by its id, so it is
 * read and written through one account: the one that can write, else the one
 * that owns it, else the first. Keeps the order of first appearance.
 */
export function oneCopyPerCalendar(calendars: readonly CalendarInfo[]): CalendarInfo[] {
  const result: CalendarInfo[] = [];
  const at: Record<string, number> = {};
  for (const calendar of calendars) {
    const index = at[calendar.id];
    if (index === undefined) {
      at[calendar.id] = result.push(calendar) - 1;
    } else if (betterCopy(calendar, result[index])) {
      result[index] = calendar;
    }
  }
  return result;
}

/** The owner's choice, else the provider's; at most `MAX_VISIBLE_CALENDARS` shown, the first ones listed. */
export function applyCalendarVisibility(calendars: readonly CalendarInfo[], preferences: CalendarPreferences): CalendarInfo[] {
  let shown = 0;
  return calendars.map((calendar) => {
    const visible = (preferences.calendarVisibility[calendar.id] ?? calendar.visible) && shown < MAX_VISIBLE_CALENDARS;
    if (visible) shown += 1;
    return { ...calendar, visible };
  });
}

export interface CalendarListing {
  calendars: CalendarInfo[];
  /** Ids of the accounts whose calendars could not be listed. */
  unreadAccounts: string[];
  /** The first failure, as reported. */
  error: string | null;
}

/** Every account's calendars from its `listCalendars` reply; a failed reply leaves its account unread. */
export function listingFrom(
  connections: readonly CalendarConnection[],
  results: readonly PromiseSettledResult<CalendarInfo[]>[],
  report: (error: unknown) => string,
): CalendarListing {
  let error: string | null = null;
  const calendars: CalendarInfo[] = [];
  const unreadAccounts: string[] = [];
  results.forEach((result, index) => {
    const accountId = connections[index].account.id;
    if (result.status === "rejected") {
      error ??= report(result.reason);
      unreadAccounts.push(accountId);
      return;
    }
    calendars.push(...result.value.slice(0, MAX_CALENDARS_PER_ACCOUNT).map((calendar) => ({ ...calendar, accountId })));
  });
  return { calendars: oneCopyPerCalendar(calendars), unreadAccounts, error };
}
