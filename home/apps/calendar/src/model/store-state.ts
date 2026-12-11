/**
 * The Calendar store's state. Plain, serialisable data only: arrays and
 * records, no Map, Set, class instance or function.
 */
import type {
  BusyBlock,
  CalendarAccount,
  CalendarEvent,
  CalendarInfo,
  CalendarProvider,
  IsoInstant,
} from "../../../_shared/office-accounts/types/calendar";
import { MAX_CALENDAR_ACCOUNTS } from "../../../_shared/office-accounts/calendar/accounts";
import { cacheKey, emptyCache, eventsInRange, type CalendarReadScope, type EventCache } from "./cache";
import { dayKeyAt, resolveTimeZone, type DayKey } from "./dates";
import type { DraftState } from "./drafts";
import type { CalendarPreferences } from "./preferences";
import type { Proposal } from "./proposals";
import { viewRange, type ViewRange } from "./ranges";
import type { BusyOverlay } from "./slots";

export type LoadStatus = "idle" | "loading" | "ready" | "error";

/** One connected calendar account and the provider adapter that serves it. */
export interface CalendarConnection {
  account: CalendarAccount;
  provider: CalendarProvider;
}

/** A write that the provider has not confirmed yet. */
export interface PendingWrite {
  id: string;
  kind: "create" | "update" | "delete" | "respond";
  calendar: CalendarReadScope;
  /** For a create, the temporary id of the optimistic event. */
  eventId: string;
  /** What the grid shows meanwhile; null for a delete. */
  optimistic: CalendarEvent | null;
  /**
   * What to put back if the write fails; null for a create, or once a read
   * asked while the write was out no longer listed the event. A read asked
   * after the write began replaces it with what the provider then held.
   */
  previous: CalendarEvent | null;
  /** Sequence number of the read `previous` was last taken from; 0 for the copy cached when the write began. */
  previousRead: number;
}

export interface AssistantState {
  /** People whose busy time is overlaid, lower-cased, at most `MAX_EVENT_ATTENDEES`. */
  attendees: string[];
  status: LoadStatus;
  error: string | null;
  busy: BusyBlock[];
  /** Range the busy blocks were fetched for; null before the first fetch. */
  busyStart: IsoInstant | null;
  busyEnd: IsoInstant | null;
  /** Busy bands per visible day, ready to draw. */
  overlays: Record<DayKey, BusyOverlay[]>;
  /** Meeting length the assistant searches for. */
  durationMinutes: number;
}

export interface ProposalDecline {
  proposal: Proposal;
  status: "undoable" | "saving" | "failed";
}

export interface CalendarState {
  preferences: CalendarPreferences;
  /** The zone the grid is drawn in: the preference, else the viewer's zone. */
  timeZone: string;
  /** Today's date in `timeZone`, as of the last navigation. */
  today: DayKey;
  range: ViewRange;

  accounts: CalendarAccount[];
  /** `visible` here is the effective choice: the owner's saved one, else the provider's. */
  calendars: CalendarInfo[];
  accountsStatus: LoadStatus;
  accountsError: string | null;
  /**
   * Ids of connected accounts whose calendars could not be listed. Their
   * events are unknown, so no free-time answer is given while any are here.
   */
  unreadAccounts: string[];
  /** True when more accounts are connected than `MAX_ACCOUNTS`; the ones past it are not read. */
  accountsOmitted: boolean;

  eventsStatus: LoadStatus;
  eventsError: string | null;
  /** Events of visible calendars in the current range, ordered by start. */
  events: CalendarEvent[];
  cache: EventCache;

  pending: PendingWrite[];
  /** Ids of events with an unconfirmed write, for a "saving" style. */
  pendingEventIds: string[];
  /** The last failed write, as a fixed sentence. */
  mutationError: string | null;

  draft: DraftState | null;
  assistant: AssistantState;
  /** Candidate slots on the grid, earliest first. */
  proposals: Proposal[];
  proposalDeclines: ProposalDecline[];
}

/** Connected accounts read at once: every one the host lists. */
export const MAX_ACCOUNTS = MAX_CALENDAR_ACCOUNTS;
export const MAX_CALENDARS_PER_ACCOUNT = 200;
/**
 * Calendars shown at once. Every shown calendar keeps its entries for the
 * grid's range and for one other read in the cache, so twice this stays
 * under `MAX_CACHE_ENTRIES` and neither set evicts the other.
 */
export const MAX_VISIBLE_CALENDARS = 50;
export const MAX_BUSY_BLOCKS = 5_000;
/** Shown when a range holds more events than the cache keeps for one calendar. */
export const TOO_MANY_EVENTS_MESSAGE = "This range has too many events to show. Choose a shorter range.";

export function emptyAssistant(durationMinutes: number): AssistantState {
  return {
    attendees: [],
    status: "idle",
    error: null,
    busy: [],
    busyStart: null,
    busyEnd: null,
    overlays: {},
    durationMinutes,
  };
}

export function rangeFor(preferences: CalendarPreferences, timeZone: string, anchor: DayKey, view = preferences.view): ViewRange {
  return viewRange(view, anchor, {
    timeZone,
    weekStart: preferences.weekStart,
    workDays: preferences.workDays,
    agendaDays: preferences.agendaDays,
  });
}

export function initialState(preferences: CalendarPreferences, now: number): CalendarState {
  const timeZone = resolveTimeZone(preferences.timeZone);
  const today = dayKeyAt(now, timeZone);
  return {
    preferences,
    timeZone,
    today,
    range: rangeFor(preferences, timeZone, today),
    accounts: [],
    calendars: [],
    accountsStatus: "idle",
    accountsError: null,
    unreadAccounts: [],
    accountsOmitted: false,
    eventsStatus: "idle",
    eventsError: null,
    events: [],
    cache: emptyCache(),
    pending: [],
    pendingEventIds: [],
    mutationError: null,
    draft: null,
    assistant: emptyAssistant(preferences.defaultDurationMinutes),
    proposals: [],
    proposalDeclines: [],
  };
}

/**
 * The proposals without the scheduling assistant's: they were found from
 * availability and events that are being replaced, and come back when the
 * search runs on the new ones. Returns the same array when there are none.
 */
export function withoutAssistantProposals(proposals: Proposal[]): Proposal[] {
  return proposals.some((proposal) => proposal.source === "assistant")
    ? proposals.filter((proposal) => proposal.source !== "assistant")
    : proposals;
}

/**
 * Why free time cannot be offered: more accounts connected than are read, or
 * the accounts whose calendars did not load, named by address. Null when every
 * connected account was read.
 */
export function unreadAccountsMessage(state: Pick<CalendarState, "accounts" | "unreadAccounts" | "accountsStatus" | "accountsOmitted">): string | null {
  if (state.accountsOmitted && state.accountsStatus === "ready") {
    return `You have more than ${MAX_ACCOUNTS} calendar accounts connected and only ${MAX_ACCOUNTS} are read — times may clash. Disconnect some to check them all.`;
  }
  if (state.unreadAccounts.length === 0) {
    // Until the accounts are listed, an empty calendar list does not mean an empty calendar.
    if (state.accountsStatus === "error") return "Couldn't read your calendar accounts — times may clash. Refresh to try again.";
    if (state.accountsStatus !== "ready") return "Your calendars are still loading. Try again in a moment.";
    return null;
  }
  const names = state.unreadAccounts.map((id) => {
    const account = state.accounts.find((item) => item.id === id);
    return account?.address || account?.displayName || "an account";
  });
  return `Couldn't read ${[...new Set(names)].join(", ")} — times may clash. Refresh to try again.`;
}

/** True when a visible calendar's entry for the shown range could not keep every event. */
export function shownRangeTruncated(state: CalendarState): boolean {
  const { start, end } = state.range;
  return state.calendars.some((calendar) => calendar.visible && state.cache.entries[cacheKey(calendar.id, start, end)]?.incomplete === true);
}

/**
 * Recomputes the fields derived from the cache, calendars, range and pending
 * writes. A shown range whose entry could not keep every event is never
 * reported ready: the grid says the range could not be loaded completely.
 */
export function withDerived(state: CalendarState): CalendarState {
  const visibleIds = state.calendars.filter((calendar) => calendar.visible).map((calendar) => calendar.id);
  const truncated = state.eventsStatus === "ready" && shownRangeTruncated(state);
  return {
    ...state,
    ...(truncated ? { eventsStatus: "error" as const, eventsError: TOO_MANY_EVENTS_MESSAGE } : {}),
    events: eventsInRange(state.cache, visibleIds, state.range.start, state.range.end, state.timeZone),
    pendingEventIds: [...new Set(state.pending.map((write) => write.eventId))],
  };
}

/** What the store's action groups share. Internal to the model. */
export interface StoreContext {
  get(): CalendarState;
  /** Applies an update and recomputes derived fields, then notifies subscribers. */
  set(update: (state: CalendarState) => CalendarState): void;
  connections(): readonly CalendarConnection[];
  connectionFor(accountId: string): CalendarConnection | null;
  assignmentFor(calendarId: string): CalendarReadScope | undefined;
  now(): number;
  /** A process-unique id with a prefix, for temporary event ids and write ids. */
  nextId(prefix: string): string;
  /** Logs the real error and returns the fixed sentence to show. */
  report(action: string, error: unknown): string;
}
