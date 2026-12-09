/**
 * The Calendar store: one serialisable state object with `subscribe` and
 * `getSnapshot` (ready for React's `useSyncExternalStore`), plus actions.
 *
 * Navigation, accounts, calendar visibility and event loading live here;
 * writes are in `store-writes.ts`, drafts, the scheduling assistant and
 * proposals in `store-schedule.ts`.
 */
import {
  MAX_EVENT_RANGE_DAYS,
  ProviderError,
  instantToMs,
  toProviderError,
  type CalendarEvent,
  type CalendarInfo,
  type IsoInstant,
} from "../../../_shared/office-accounts/types/calendar";
import { applyCalendarVisibility, listingFrom } from "./calendar-list";
import { cacheKey, eventReadKey, eventsInRange, freshEntry, markStale, putEntry, retainCalendarAccounts, touchEntries, type CalendarReadScope, type EventCache } from "./cache";
import { dayKeyAt, isDayKey, resolveTimeZone, type DayKey } from "./dates";
import {
  DEFAULT_PREFERENCES,
  createMemoryPersistence,
  parsePreferences,
  withCalendarVisibility,
  type CalendarPersistence,
  type CalendarPreferences,
} from "./preferences";
import { isCalendarView, shiftAnchor, type CalendarView } from "./ranges";
import { busyNeedsReload, createScheduleActions, type ScheduleActions } from "./store-schedule";
import {
  MAX_ACCOUNTS,
  MAX_VISIBLE_CALENDARS,
  TOO_MANY_EVENTS_MESSAGE,
  initialState,
  rangeFor,
  withDerived,
  withoutAssistantProposals,
  type CalendarConnection,
  type CalendarState,
  type StoreContext,
  unreadAccountsMessage,
} from "./store-state";
import {
  createWriteActions,
  createWriteLog,
  reapplyPending,
  rebasePending,
  withConfirmedWrites,
  type ConfirmedWrite,
  type ReadReply,
  type WriteActions,
} from "./store-writes";

export { oneCopyPerCalendar } from "./calendar-list";

export const MAX_SUBSCRIBERS = 64;
/** How many preference changes made while the stored preferences load are put back on top of them. */
const MAX_EDITS_DURING_LOAD = 64;
const MS_PER_DAY = 86_400_000;

export interface CalendarStoreOptions {
  /** Lists connected accounts with their provider adapters. */
  connect(): Promise<CalendarConnection[]>;
  persistence?: CalendarPersistence;
  now?: () => number;
  /** Where real errors are logged; the state only ever holds fixed sentences. */
  log?: (action: string, error: unknown) => void;
}

/** Preference fields the owner can change from settings. */
export type PreferenceChanges = Partial<Pick<CalendarPreferences,
  "weekStart" | "workDays" | "workingHours" | "agendaDays" | "timeZone" | "defaultDurationMinutes">>;

export interface CalendarEventRead {
  key: string;
  events: CalendarEvent[];
  /** The oldest provider fetch covering this range, or null when no calendar was visible. */
  fetchedAt: number | null;
  /** Accounts whose meetings this read could not include; their events are left out, never guessed. */
  uncovered: string[];
}

export interface CalendarStore extends WriteActions, ScheduleActions {
  getSnapshot(): CalendarState;
  /** Returns an unsubscribe function. At most `MAX_SUBSCRIBERS` at once. */
  subscribe(listener: () => void): () => void;
  /** Loads preferences, accounts, calendars, events and agent proposals. */
  init(): Promise<void>;
  loadAccounts(): Promise<void>;
  /** Loads events of visible calendars for the current range; cached ranges are reused unless `force`. */
  loadEvents(options?: { force?: boolean }): Promise<void>;
  /**
   * Events of visible calendars in `[start, end)`, at most `MAX_EVENT_RANGE_DAYS`
   * long, fetched for exactly that range (fresh cache entries are reused) and
   * with unconfirmed writes applied. The grid does not move. Rejects, instead
   * of answering in part, when any calendar cannot be read.
   */
  readEvents(start: IsoInstant, end: IsoInstant): Promise<CalendarEvent[]>;
  /**
   * Today's read: the range, calendar set and provider freshness it represents. It answers in part
   * when an account fails, naming that account in `uncovered`, so one account never blanks the others.
   */
  readEventRange(start: IsoInstant, end: IsoInstant): Promise<CalendarEventRead>;
  /**
   * Reads the shown range again, and the composer's guests' busy time when it
   * has guests, and marks every other cached range to be read again when
   * shown. What is cached stays until a newer reply replaces it.
   */
  refresh(): Promise<void>;
  setView(view: CalendarView): void;
  goToDate(day: DayKey): void;
  /** Moves whole views forward (positive) or back. */
  shift(steps: number): void;
  goToToday(): void;
  /**
   * Turns on the spec 2788 CAL-2 rule (office flag): a draft from an agent proposal
   * whose start has passed is refused when it is saved, not only when it is opened.
   */
  setProposalExpiry(enabled: boolean): void;
  setCalendarVisible(calendarId: string, visible: boolean): void;
  setPreferences(changes: PreferenceChanges): void;
  /** Resolves when every queued preference write has finished. */
  flush(): Promise<void>;
}

function defaultLog(action: string, error: unknown): void {
  console.warn(`[calendar] ${action} failed`, error);
}

/** The cache keys of the visible calendars for a range. */
function visibleKeys(state: CalendarState, start: IsoInstant, end: IsoInstant): string[] {
  return state.calendars.filter((calendar) => calendar.visible).map((calendar) => cacheKey(calendar.id, start, end));
}

export function createCalendarStore(options: CalendarStoreOptions): CalendarStore {
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultLog;
  const persistence = options.persistence ?? createMemoryPersistence();
  let state = initialState(DEFAULT_PREFERENCES, now());
  let connections: CalendarConnection[] = [];
  // One stable object for each serving assignment, bounded by the current calendar listing.
  let assignments = new Map<string, CalendarReadScope>();
  let assignmentsVersion = 0;
  const listeners: Array<() => void> = [];
  let idCounter = 0;
  let eventsToken = 0;
  let accountsToken = 0;
  /** Numbers event reads in the order they are asked. */
  let readSeq = 0;
  let saveQueue: Promise<void> = Promise.resolve();
  type PreferenceEdit = (preferences: CalendarPreferences) => CalendarPreferences;
  /**
   * The owner's preference changes since the stored preferences were asked
   * for, put back on top of them when they arrive; null while none is out,
   * "too many" when they did not fit, and the stored reply is then dropped.
   */
  let editsDuringLoad: PreferenceEdit[] | "too many" | null = null;

  function recordEdit(edit: PreferenceEdit): void {
    if (editsDuringLoad === null || editsDuringLoad === "too many") return;
    if (editsDuringLoad.length >= MAX_EDITS_DURING_LOAD) editsDuringLoad = "too many";
    else editsDuringLoad.push(edit);
  }
  let inflight: { key: string; promise: Promise<void> } | null = null;

  const ctx: StoreContext = {
    get: () => state,
    set(update) {
      const next = update(state);
      if (next === state) return;
      state = withDerived(next);
      for (const listener of [...listeners]) listener();
    },
    connections: () => connections,
    connectionFor: (accountId) => connections.find((connection) => connection.account.id === accountId) ?? null,
    assignmentFor: (id) => assignments.get(id),
    now,
    nextId(prefix) {
      idCounter += 1;
      return `${prefix}:${idCounter}`;
    },
    report(action, error) {
      log(action, error);
      return toProviderError(error).message;
    },
  };

  const schedule = createScheduleActions(ctx, persistence);
  const writeLog = createWriteLog();
  let expireProposals = false;
  const writes = createWriteActions(ctx, {
    log: writeLog,
    approvals: persistence,
    onProposalUsed: (id) => schedule.proposalUsed(id),
    expiresAgentProposals: () => expireProposals,
    // A series changes meetings the cache never held: every range is read again before it counts as complete.
    onSeriesChanged: () => {
      ctx.set((current) => ({ ...current, cache: markStale(current.cache) }));
      void loadEvents({ force: true });
    },
  });

  function savePreferences(): void {
    const snapshot = state.preferences;
    saveQueue = saveQueue
      .then(() => persistence.savePreferences(snapshot))
      .catch((error: unknown) => log("save preferences", error));
  }

  /** After the range changed: overlays follow, events and stale busy time are fetched. */
  function afterNavigation(): void {
    if (busyNeedsReload(state)) {
      ctx.set((current) => ({ ...current, assistant: { ...current.assistant, overlays: {} } }));
      void schedule.loadBusy();
    }
    void loadEvents();
  }

  function navigate(anchor: DayKey, view: CalendarView = state.preferences.view): void {
    ctx.set((current) => ({
      ...current,
      today: dayKeyAt(now(), current.timeZone),
      range: rangeFor(current.preferences, current.timeZone, anchor, view),
    }));
    afterNavigation();
  }

  /** The same request while one is in flight returns that request instead of fetching twice. */
  function loadEvents(loadOptions: { force?: boolean } = {}): Promise<void> {
    const { range, calendars, timeZone } = state;
    const key = `${loadOptions.force === true}:${assignmentsVersion}:${eventReadKey(range.start, range.end, timeZone, calendars)}`;
    if (inflight?.key === key) return inflight.promise;
    const promise = runLoadEvents(loadOptions).finally(() => {
      if (inflight?.promise === promise) inflight = null;
    });
    inflight = { key, promise };
    return promise;
  }

  interface Fetched {
    results: PromiseSettledResult<{ accountId: string; calendarIds: string[]; events: CalendarEvent[] }>[];
    assignments: ReadonlyMap<string, CalendarReadScope>;
    /** When the reply was asked for, so a later reply for an overlapping range wins. */
    askedAt: number;
    /**
     * The write log's mark for this read. It is ended in the same step that
     * stores the reply, so no write can be confirmed in between and missed.
     */
    mark: number;
    /** This read's place in the order reads were asked. */
    seq: number;
    /** Ids of the writes that were out when the read was asked. */
    askedDuring: string[];
  }

  /** One `listEvents` call per account for the given calendars and range. */
  async function fetchEvents(calendars: readonly CalendarInfo[], start: IsoInstant, end: IsoInstant): Promise<Fetched> {
    const serving = assignments;
    const byAccount: Record<string, string[]> = {};
    for (const calendar of calendars) (byAccount[calendar.accountId] ??= []).push(calendar.id);
    const askedAt = now();
    const seq = ++readSeq;
    const askedDuring = state.pending.map((write) => write.id);
    const mark = writeLog.beginRead();
    const results = await Promise.allSettled(Object.entries(byAccount).map(async ([accountId, calendarIds]) => {
      const connection = ctx.connectionFor(accountId);
      if (!connection) throw new ProviderError("not_connected");
      const events = await connection.provider.listEvents({ calendarIds, start, end });
      return { accountId, calendarIds, events };
    }));
    return { results, assignments: serving, askedAt, mark, seq, askedDuring };
  }

  /**
   * The state with every fulfilled result stored for the range, writes
   * confirmed meanwhile put on top, unconfirmed writes put back, and their
   * rollback copies brought up to date; plus the first failure, reported, as
   * a fixed sentence. The visible calendars' entries for the shown range and
   * for this range are never evicted to make room.
   */
  function withResults(current: CalendarState, fetched: Fetched, start: IsoInstant, end: IsoInstant, action: string): { state: CalendarState; error: string | null } {
    // Writes confirmed while the read was out; null when too many were to keep track of.
    const confirmed = writeLog.endRead(fetched.mark);
    const stored = storeResults(current, fetched, confirmed, start, end, action);
    const pending = rebasePending(current.pending, stored.replies, fetched.seq, fetched.askedDuring);
    return { state: { ...current, pending, cache: reapplyPending(stored.cache, pending, ctx) }, error: stored.error };
  }

  function storeResults(
    current: CalendarState,
    fetched: Fetched,
    confirmed: ConfirmedWrite[] | null,
    start: IsoInstant,
    end: IsoInstant,
    action: string,
  ): { cache: EventCache; replies: ReadReply[]; error: string | null } {
    const cache = current.cache;
    const keep = [...visibleKeys(current, current.range.start, current.range.end), ...visibleKeys(current, start, end)];
    if (confirmed === null) {
      // The reply may predate writes no longer on record; storing it could undo them.
      return { cache, replies: [], error: ctx.report(action, new ProviderError("failed")) };
    }
    let error: string | null = null;
    const replies: ReadReply[] = [];
    let nextCache = cache;
    const startMs = instantToMs(start);
    const endMs = instantToMs(end);
    for (const result of fetched.results) {
      if (result.status === "rejected") {
        error ??= ctx.report(action, result.reason);
        continue;
      }
      const { accountId, calendarIds, events: fetchedEvents } = result.value;
      for (const calendarId of calendarIds) {
        const calendar = fetched.assignments.get(calendarId);
        if (!calendar || calendar.accountId !== accountId || ctx.assignmentFor(calendarId) !== calendar) continue;
        const events = withConfirmedWrites(fetchedEvents.filter((event) => event.calendarId === calendarId), confirmed, calendar, startMs, endMs);
        nextCache = putEntry(nextCache, { calendarId, start, end, events, fetchedAt: fetched.askedAt }, { keep });
        replies.push({ calendar, startMs, endMs, events });
      }
    }
    return { cache: nextCache, replies, error };
  }

  async function runLoadEvents(loadOptions: { force?: boolean }): Promise<void> {
    // Every load supersedes the one before, including one answered from the cache,
    // so an abandoned range's late reply never sets the shown range's status.
    const token = ++eventsToken;
    const { range, calendars, cache } = state;
    const visible = calendars.filter((calendar) => calendar.visible);
    const keys = visible.map((calendar) => cacheKey(calendar.id, range.start, range.end));
    const at = now();
    const missing = visible.filter((_, index) => loadOptions.force || !freshEntry(cache, keys[index], at));
    ctx.set((current) => ({ ...current, cache: touchEntries(current.cache, keys) }));
    if (missing.length === 0) {
      ctx.set((current) => ({ ...current, eventsStatus: "ready", eventsError: null }));
      return;
    }
    ctx.set((current) => ({ ...current, eventsStatus: "loading", eventsError: null, proposals: withoutAssistantProposals(current.proposals) }));
    const fetched = await fetchEvents(missing, range.start, range.end);
    ctx.set((current) => {
      const { state: next, error } = withResults(current, fetched, range.start, range.end, "load events");
      if (token !== eventsToken) return next;
      return { ...next, eventsStatus: error ? "error" : "ready", eventsError: error };
    });
  }

  async function readEventRange(start: IsoInstant, end: IsoInstant): Promise<CalendarEventRead> {
    const startMs = instantToMs(start);
    const endMs = instantToMs(end);
    if (!(endMs > startMs) || endMs - startMs > MAX_EVENT_RANGE_DAYS * MS_PER_DAY) {
      throw new RangeError(`An event range must end after it starts and span at most ${MAX_EVENT_RANGE_DAYS} days`);
    }
    // Until the accounts are listed, an empty calendar list does not mean an empty calendar.
    if (state.accountsStatus !== "ready") throw new ProviderError("failed", unreadAccountsMessage(state) ?? undefined);
    const { calendars, timeZone } = state;
    const serving = assignments;
    const unreadAtStart = [...state.unreadAccounts];
    const key = eventReadKey(start, end, timeZone, calendars);
    const visible = calendars.filter((calendar) => calendar.visible);
    const ids = visible.map((calendar) => calendar.id);
    const keys = ids.map((id) => cacheKey(id, start, end));
    const at = now();
    const missing = visible.filter((_, index) => !freshEntry(state.cache, keys[index], at));
    // One account failing never blanks the others (spec 2788 CAL-3): its calendars are left out and named.
    if (missing.length > 0) {
      const fetched = await fetchEvents(missing, start, end);
      ctx.set((current) => withResults(current, fetched, start, end, "read events").state);
    }
    ctx.set((current) => ({ ...current, cache: touchEntries(current.cache, keys) }));
    const { cache } = state;
    // A changed scope or a reassigned calendar invalidates the original read.
    if (key !== eventReadKey(start, end, state.timeZone, state.calendars)
      || ids.some((id) => serving.get(id) !== assignments.get(id))
      || state.unreadAccounts.some((id) => !unreadAtStart.includes(id))) throw new ProviderError("failed");
    // A calendar counts only with a current, complete entry for this range: a failed read, or one that
    // could not keep every event, would hide meetings. Its whole account is then left out.
    const uncovered = new Set(unreadAtStart);
    for (const calendar of visible) {
      if (freshEntry(cache, cacheKey(calendar.id, start, end), at) === null) uncovered.add(calendar.accountId);
    }
    const covered = visible.filter((calendar) => !uncovered.has(calendar.accountId)).map((calendar) => calendar.id);
    const coveredKeys = covered.map((id) => cacheKey(id, start, end));
    const fetchedAt = coveredKeys.length > 0 ? Math.min(...coveredKeys.map((entry) => cache.entries[entry].fetchedAt)) : null;
    return { key, events: eventsInRange(cache, covered, start, end, timeZone), fetchedAt, uncovered: [...uncovered] };
  }

  async function loadAccounts(): Promise<void> {
    // Each load supersedes the one before: a reply, or a failure, from a replaced load is dropped.
    const token = ++accountsToken;
    ctx.set((current) => ({ ...current, accountsStatus: "loading", accountsError: null }));
    let listed: CalendarConnection[];
    let accountsOmitted: boolean;
    try {
      const connected = await options.connect();
      // Accounts past the limit are not read; their meetings are unknown, so no free-time answer is given.
      accountsOmitted = connected.length > MAX_ACCOUNTS;
      listed = connected.slice(0, MAX_ACCOUNTS);
    } catch (error: unknown) {
      const message = ctx.report("list accounts", error);
      if (token !== accountsToken) return;
      ctx.set((current) => ({ ...current, accountsStatus: "error", accountsError: message }));
      return;
    }
    const results = await Promise.allSettled(listed.map((connection) => connection.provider.listCalendars()));
    const { calendars, unreadAccounts, error } = listingFrom(listed, results, (reason) => ctx.report("list calendars", reason));
    if (token !== accountsToken) return;
    connections = listed;
    const nextAssignments = new Map(calendars.map(({ id, accountId }) => {
      const current = assignments.get(id);
      return [id, current?.accountId === accountId ? current : { id, accountId }];
    }));
    if (assignments.size !== nextAssignments.size || calendars.some(({ id }) => assignments.get(id) !== nextAssignments.get(id))) {
      assignmentsVersion++;
    }
    assignments = nextAssignments;
    ctx.set((current) => ({
      ...current,
      accounts: listed.map((connection) => ({ ...connection.account })),
      calendars: applyCalendarVisibility(calendars, current.preferences),
      cache: retainCalendarAccounts(current.cache, current.calendars, calendars),
      accountsStatus: error && calendars.length === 0 ? "error" : "ready",
      accountsError: error,
      unreadAccounts,
      accountsOmitted,
    }));
    await loadEvents();
  }

  function applyPreferences(preferences: CalendarPreferences, anchor: DayKey): void {
    const timeZone = resolveTimeZone(preferences.timeZone);
    ctx.set((current) => ({
      ...current,
      preferences,
      timeZone,
      today: dayKeyAt(now(), timeZone),
      range: rangeFor(preferences, timeZone, anchor),
      calendars: applyCalendarVisibility(current.calendars, preferences),
      assistant: current.assistant.attendees.length > 0
        ? current.assistant
        : { ...current.assistant, durationMinutes: preferences.defaultDurationMinutes },
    }));
  }

  return {
    ...writes,
    ...schedule,
    getSnapshot: () => state,
    subscribe(listener) {
      if (listeners.length >= MAX_SUBSCRIBERS) throw new RangeError("Too many calendar store subscribers");
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    },

    async init() {
      editsDuringLoad = [];
      try {
        const stored = parsePreferences(await persistence.loadPreferences());
        // Read again: the owner may have made changes while the reply was out.
        const edits = editsDuringLoad as PreferenceEdit[] | "too many" | null;
        if (Array.isArray(edits)) {
          // Changes the owner made while the reply was out are newer than it.
          const preferences = edits.reduce((current, edit) => edit(current), stored);
          applyPreferences(preferences, dayKeyAt(now(), resolveTimeZone(preferences.timeZone)));
        }
      } catch (error: unknown) {
        log("load preferences", error);
      } finally {
        editsDuringLoad = null;
      }
      await Promise.all([loadAccounts(), schedule.loadAgentProposals()]);
    },

    loadAccounts,
    loadEvents,
    async readEvents(start, end) {
      // The agent's read answers in full or not at all: an account it cannot see has meetings nobody can see.
      const unread = unreadAccountsMessage(state);
      if (unread) throw new ProviderError("failed", unread);
      const read = await readEventRange(start, end);
      if (read.uncovered.length === 0) return read.events;
      // An entry that could not keep every event would hide meetings from the answer.
      const truncated = state.calendars.some((calendar) => calendar.visible && state.cache.entries[cacheKey(calendar.id, start, end)]?.incomplete);
      if (truncated) throw new ProviderError("not_supported", TOO_MANY_EVENTS_MESSAGE);
      throw new ProviderError("failed", unreadAccountsMessage(state) ?? undefined);
    },
    readEventRange,

    async refresh() {
      ctx.set((current) => ({ ...current, cache: markStale(current.cache) }));
      // The open composer's guests may have booked time since; their busy time is read again with the events.
      const busy = state.assistant.attendees.length > 0 ? schedule.loadBusy() : Promise.resolve();
      // An account whose calendars did not load is listed again; its events then load with the rest.
      const events = state.unreadAccounts.length > 0 ? loadAccounts() : loadEvents({ force: true });
      await Promise.all([events, busy]);
    },

    setView(view) {
      if (!isCalendarView(view) || view === state.preferences.view) return;
      recordEdit((current) => ({ ...current, view }));
      ctx.set((current) => ({ ...current, preferences: { ...current.preferences, view } }));
      savePreferences();
      navigate(state.range.anchor, view);
    },

    goToDate(day) {
      if (!isDayKey(day)) return;
      navigate(day);
    },

    shift(steps) {
      if (!Number.isInteger(steps) || steps === 0) return;
      const { range, preferences, timeZone } = state;
      navigate(shiftAnchor(range.view, range.anchor, steps, {
        timeZone,
        weekStart: preferences.weekStart,
        workDays: preferences.workDays,
        agendaDays: preferences.agendaDays,
      }));
    },

    setProposalExpiry(enabled) {
      expireProposals = enabled;
    },

    goToToday() {
      navigate(dayKeyAt(now(), state.timeZone));
    },

    setCalendarVisible(calendarId, visible) {
      const calendar = state.calendars.find((item) => item.id === calendarId);
      if (!calendar || calendar.visible === visible) return;
      if (visible && state.calendars.filter((item) => item.visible).length >= MAX_VISIBLE_CALENDARS) return;
      recordEdit((current) => withCalendarVisibility(current, calendarId, visible));
      ctx.set((current) => {
        const preferences = withCalendarVisibility(current.preferences, calendarId, visible);
        return { ...current, preferences, calendars: applyCalendarVisibility(current.calendars, preferences) };
      });
      savePreferences();
      if (visible) void loadEvents();
    },

    setPreferences(changes) {
      const merged = parsePreferences({ ...state.preferences, ...changes });
      recordEdit((current) => parsePreferences({ ...current, ...changes }));
      applyPreferences(merged, state.range.anchor);
      savePreferences();
      afterNavigation();
    },

    flush() {
      return saveQueue;
    },
  };
}
