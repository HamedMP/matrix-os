/**
 * Optimistic writes: the grid changes at once, the provider is called, and on
 * failure the change is rolled back and a fixed sentence is shown.
 *
 * Writes run only from an explicit owner action. `sendInvites` is whatever
 * the owner confirmed in the app; the store never decides it.
 */
import {
  MAX_EVENT_RANGE_DAYS,
  ProviderError,
  eventDraftIssues,
  instantToMs,
  type CalendarEvent,
  type EventChanges,
  type EventResponse,
  type InviteOptions,
  type RespondOptions,
} from "../../../_shared/office-accounts/types/calendar";
import { MAX_EVENTS_PER_ENTRY, certainlyOverlaps, eventOverlaps, findCachedEvent, replaceEvent, type CalendarReadScope, type EventCache } from "./cache";
import { applyEventChanges, eventFromDraft, draftChanges, sameRecipients, updateRecipients, type DraftState } from "./drafts";
import type { CalendarConnection, CalendarState, PendingWrite, StoreContext } from "./store-state";
import { zonedInstant } from "./dates";
import type { CalendarPersistence } from "./preferences";

export const READ_ONLY_MESSAGE = "This calendar is read-only.";
export const NOT_FOUND_MESSAGE = "This event is no longer available.";
/** Shown when a write is asked for an event whose earlier write the provider has not confirmed yet. */
export const EVENT_SAVING_MESSAGE = "This event is still being saved. Try again when it is done.";

/** Shown when the guests an update would reach are not the ones the owner confirmed. */
export const GUEST_LIST_CHANGED_MESSAGE = "The guest list changed. Review who will get this update.";
/** Shown when the event could not be read to name who an update would reach. */
export const RECIPIENTS_UNREAD_MESSAGE = "Could not check who will get this update. Try again.";

const MS_PER_DAY = 86_400_000;

export interface SaveDraftOptions extends InviteOptions {
  /**
   * Edit drafts that send updates: the recipients the owner confirmed, as
   * `readDraftRecipients` named them. Required there; the save is refused,
   * and nothing is sent, when the provider's guest list now gives others.
   */
  recipients?: readonly string[];
  /**
   * The draft the owner confirmed sending for. When given and another draft is
   * now open, nothing is saved or sent: the confirmation belonged to that draft.
   */
  confirmedDraft?: DraftState["draft"];
}

/** At most this many confirmed writes are kept for reads still out; a read that outlives them fails instead of answering. */
export const MAX_CONFIRMED_WRITES = 200;

/** A write the provider confirmed: `confirmed` replaces `eventId` (null for a delete). */
export interface ConfirmedWrite {
  seq: number;
  calendar: CalendarReadScope;
  eventId: string;
  confirmed: CalendarEvent | null;
}

/**
 * Writes confirmed while event reads were out. A reply the provider gave
 * before a write landed must not undo that write once it has left `pending`,
 * so each read takes a mark when it asks and, when it answers, gets every
 * write confirmed since that mark to put on top of the reply.
 */
export interface WriteLog {
  /** Call just before a read asks the provider; returns its mark. */
  beginRead(): number;
  /** Ends the read: the writes confirmed since `mark`, oldest first, or null when the log no longer reaches back that far. */
  endRead(mark: number): ConfirmedWrite[] | null;
  record(calendar: CalendarReadScope, eventId: string, confirmed: CalendarEvent | null): void;
}

export function createWriteLog(limit = MAX_CONFIRMED_WRITES): WriteLog {
  let seq = 0;
  let reads = 0;
  /** Writes up to this seq are no longer in `log`. */
  let droppedThrough = 0;
  let log: ConfirmedWrite[] = [];
  return {
    beginRead() {
      reads += 1;
      return seq;
    },
    endRead(mark) {
      reads = Math.max(0, reads - 1);
      const writes = droppedThrough > mark ? null : log.filter((write) => write.seq > mark);
      if (reads === 0) {
        // No read is out, so no reply can need these any more.
        log = [];
        droppedThrough = seq;
      }
      return writes;
    },
    record(calendar, eventId, confirmed) {
      seq += 1;
      if (reads === 0) {
        droppedThrough = seq;
        return;
      }
      log.push({ seq, calendar, eventId, confirmed });
      while (log.length > Math.max(1, limit)) droppedThrough = log.shift()?.seq ?? droppedThrough;
    },
  };
}

/** A reply's events for one calendar and range with confirmed writes put on top, in the order they were confirmed. */
export function withConfirmedWrites(
  events: readonly CalendarEvent[],
  writes: readonly ConfirmedWrite[],
  calendar: CalendarReadScope,
  startMs: number,
  endMs: number,
): CalendarEvent[] {
  let next = [...events];
  for (const write of writes) {
    if (write.calendar !== calendar) continue;
    next = next.filter((event) => event.id !== write.eventId && event.id !== write.confirmed?.id);
    if (write.confirmed && write.confirmed.calendarId === calendar.id && eventOverlaps(write.confirmed, startMs, endMs)) next.push(write.confirmed);
  }
  return next;
}

/** One calendar's events in a read reply, with confirmed writes put on top. */
export interface ReadReply {
  calendar: CalendarReadScope;
  startMs: number;
  endMs: number;
  events: readonly CalendarEvent[];
}

/**
 * Pending writes whose rollback copy is brought up to date by a read. Only a
 * read asked while a write was out (`askedDuring` holds its write id) shows
 * the event as the provider held it after the write began, so only such a
 * read replaces `previous`, and of several the one asked last (`readSeq`)
 * wins, whatever order they answer in. A complete reply that should list the
 * event and does not means it is gone, so a failed write does not bring it
 * back. Creates have nothing to restore.
 */
export function rebasePending(
  pending: PendingWrite[],
  replies: readonly ReadReply[],
  readSeq: number,
  askedDuring: readonly string[],
): PendingWrite[] {
  let changed = false;
  const asked = new Set(askedDuring);
  const next = pending.map((write) => {
    if (write.kind === "create" || write.previousRead >= readSeq || !asked.has(write.id)) return write;
    let found: CalendarEvent | undefined;
    const matching = replies.filter(({ calendar }) => calendar === write.calendar);
    for (const reply of matching) {
      found = reply.events.find((event) => event.id === write.eventId);
      if (found) break;
    }
    const previous = write.previous;
    const gone = !found && previous !== null && matching.some((reply) => reply.events.length <= MAX_EVENTS_PER_ENTRY
      && certainlyOverlaps(previous, reply.startMs, reply.endMs));
    if (!found && !gone) return write;
    changed = true;
    return { ...write, previous: found ?? null, previousRead: readSeq };
  });
  return changed ? next : pending;
}

/** Puts every pending write back on top of the cache, so a reload cannot undo an unconfirmed change. */
export function reapplyPending(cache: EventCache, pending: readonly PendingWrite[], ctx: StoreContext): EventCache {
  let next = cache;
  for (const write of pending) {
    if (ctx.assignmentFor(write.calendar.id) === write.calendar) {
      next = replaceEvent(next, write.eventId, write.optimistic);
    }
  }
  return next;
}

/**
 * True, with the reason shown, when the event already has an unconfirmed
 * write. Writes to one event run one at a time, so a rollback can never put
 * back a copy older than a later write the provider confirmed.
 */
function busyWithWrite(ctx: StoreContext, eventId: string): boolean {
  if (!ctx.get().pending.some((write) => write.eventId === eventId)) return false;
  ctx.set((current) => ({ ...current, mutationError: EVENT_SAVING_MESSAGE }));
  return true;
}

function connectionForCalendar(ctx: StoreContext, state: CalendarState, calendarId: string, needsWrite: boolean): (CalendarConnection & { assignment: CalendarReadScope }) | string {
  const calendar = state.calendars.find((item) => item.id === calendarId);
  if (!calendar) return NOT_FOUND_MESSAGE;
  if (needsWrite && !calendar.writable) return READ_ONLY_MESSAGE;
  const assignment = ctx.assignmentFor(calendar.id);
  const connection = ctx.connectionFor(calendar.accountId);
  return assignment && connection ? { ...connection, assignment } : NOT_FOUND_MESSAGE;
}

function begin(ctx: StoreContext, write: PendingWrite): void {
  ctx.set((state) => ({
    ...state,
    mutationError: null,
    pending: [...state.pending, write],
    cache: replaceEvent(state.cache, write.eventId, write.optimistic),
  }));
}

function settle(ctx: StoreContext, log: WriteLog, write: PendingWrite, outcome: { confirmed: CalendarEvent | null } | { error: string }): void {
  const stillAssigned = ctx.assignmentFor(write.calendar.id) === write.calendar;
  if (stillAssigned && !("error" in outcome)) log.record(write.calendar, write.eventId, outcome.confirmed);
  ctx.set((state) => {
    const pending = state.pending.filter((item) => item.id !== write.id);
    if (!stillAssigned) {
      return { ...state, pending, ...("error" in outcome ? { mutationError: outcome.error } : {}) };
    }
    if ("error" in outcome) {
      // Roll back: drop the optimistic event and restore the newest copy known
      // from before it (a read asked meanwhile may have updated it).
      const previous = (state.pending.find((item) => item.id === write.id) ?? write).previous;
      const restored = reapplyPending(replaceEvent(state.cache, write.eventId, previous), pending, ctx);
      return { ...state, pending, cache: restored, mutationError: outcome.error };
    }
    let cache = replaceEvent(state.cache, write.eventId, outcome.confirmed);
    cache = reapplyPending(cache, pending, ctx);
    return { ...state, pending, cache };
  });
}

/**
 * A write to an existing event (including saving its edit draft) is refused,
 * with `EVENT_SAVING_MESSAGE`, while that event has an unconfirmed write.
 */
export interface WriteActions {
  /**
   * Everyone saving the open draft with invites would notify. For an edit the
   * event is read from the provider now, so guests added elsewhere since the
   * draft opened are named. Null, with the draft's error set, when it cannot be read.
   */
  readDraftRecipients(): Promise<string[] | null>;
  /** Creates the open draft, or saves the open edit draft. Returns true once the provider confirms. */
  saveDraft(options: SaveDraftOptions): Promise<boolean>;
  updateEvent(eventId: string, changes: EventChanges, options: InviteOptions): Promise<boolean>;
  /** Moves an event to a new start (drag on the grid), keeping its length. */
  moveEvent(eventId: string, startMs: number, options: InviteOptions): Promise<boolean>;
  deleteEvent(eventId: string, options: InviteOptions): Promise<boolean>;
  /** Answers an invitation as the owner. */
  respond(eventId: string, response: EventResponse, options?: RespondOptions): Promise<boolean>;
  clearMutationError(): void;
}

/** Shown when the owner saves a draft from an agent proposal whose start has passed (spec 2788 CAL-2). */
export const PROPOSAL_EXPIRED_MESSAGE = "This proposed time has passed. Pick another time or ask again.";

/** Shown when a proposal is saved to a calendar other than the one it was approved for (in any window). */
export const proposalElsewhereMessage = (calendarName: string | undefined) =>
  `This proposal was already added to ${calendarName ?? "another calendar"}. Choose that calendar instead.`;
/** Failures that mean a create never reached the calendar; any other may have made the event. */
const NEVER_SENT: readonly string[] = ["not_connected", "rate_limited"];

export function createWriteActions(ctx: StoreContext, hooks: {
  log: WriteLog; onProposalUsed(proposalId: string): void; onSeriesChanged(): void;
  /** The owner's record of which calendar each proposal was approved for, shared by their windows. */
  approvals: Pick<CalendarPersistence, "approveProposal" | "withdrawApproval">;
  /** Whether the CAL-2 expiry rule is on (office flag). */
  expiresAgentProposals?(): boolean;
}): WriteActions {
  /**
   * Refuses a draft from an agent proposal whose start (as the draft holds it now) has
   * passed, checked against the live clock right before the provider write. The draft
   * carries its own source and time, so a proposal pushed out of the list still counts,
   * and a draft the owner moved to a future time saves.
   */
  function refuseExpired(draftState: NonNullable<CalendarState["draft"]>): boolean {
    if (draftState.proposalSource !== "agent" || !hooks.expiresAgentProposals?.()) return false;
    if (instantToMs(draftState.draft.start) > ctx.now()) return false;
    ctx.set((current) => (current.draft?.draft === draftState.draft ? { ...current, draft: { ...current.draft, error: PROPOSAL_EXPIRED_MESSAGE } } : current));
    return true;
  }
  /**
   * Who saving `draftState` with invites reaches now, or a fixed sentence when
   * that cannot be known. An edit reads the event from the provider (a day
   * either side of where it was), never from the cache, which can be stale.
   */
  async function recipientsNow(draftState: DraftState): Promise<string[] | string> {
    if (draftState.mode === "create" || !draftState.eventId || !draftState.original) {
      return [...new Set(draftState.draft.attendees.map((attendee) => attendee.address.toLowerCase()))];
    }
    const state = ctx.get();
    const cached = findCachedEvent(state.cache, draftState.eventId);
    if (!cached) return NOT_FOUND_MESSAGE;
    const connection = connectionForCalendar(ctx, state, cached.calendarId, true);
    if (typeof connection === "string") return connection;
    const startMs = instantToMs(cached.start) - MS_PER_DAY;
    const endMs = Math.min(instantToMs(cached.end) + MS_PER_DAY, startMs + MAX_EVENT_RANGE_DAYS * MS_PER_DAY);
    let stored: CalendarEvent | undefined;
    try {
      const events = await connection.provider.listEvents({
        calendarIds: [cached.calendarId],
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString(),
      });
      stored = events.find((item) => item.id === draftState.eventId);
    } catch (error: unknown) {
      ctx.report("read event guests", error);
      return RECIPIENTS_UNREAD_MESSAGE;
    }
    // Moved out of reach or deleted elsewhere: who it reaches cannot be named.
    if (!stored || ctx.assignmentFor(cached.calendarId) !== connection.assignment) return GUEST_LIST_CHANGED_MESSAGE;
    return updateRecipients(stored, draftState.original, draftState.draft);
  }

  async function createFromDraft(options: InviteOptions): Promise<boolean> {
    const state = ctx.get();
    const draftState = state.draft;
    if (!draftState || draftState.status === "saving") return false;
    const issues = eventDraftIssues(draftState.draft);
    if (issues.length > 0) {
      ctx.set((current) => (current.draft ? { ...current, draft: { ...current.draft, issues } } : current));
      return false;
    }
    const connection = connectionForCalendar(ctx, state, draftState.draft.calendarId, true);
    if (typeof connection === "string") {
      ctx.set((current) => (current.draft ? { ...current, draft: { ...current.draft, error: connection } } : current));
      return false;
    }
    if (refuseExpired(draftState)) return false;
    const draft = draftState.draft;
    const proposalId = draftState.proposalId;
    const editing = (error: string) => ctx.set((current) => (current.draft?.draft === draft
      ? { ...current, draft: { ...current.draft, status: "editing", error } } : current));
    ctx.set((current) => (current.draft ? { ...current, draft: { ...current.draft, status: "saving", error: null } } : current));
    if (proposalId) {
      // The saving lock and the used-proposal history are this window's alone, and the event id a
      // proposal's create asks for is per calendar. The owner's one approval decides the calendar
      // before anything is created, so a window that chose another one creates nothing.
      const refusal = await approvalRefusal(proposalId, draft.calendarId);
      if (refusal !== null) {
        editing(refusal);
        return false;
      }
    }
    const tempId = ctx.nextId("pending");
    const calendar = connection.assignment;
    const write: PendingWrite = { id: ctx.nextId("write"), calendar, kind: "create", eventId: tempId, optimistic: eventFromDraft(draft, tempId), previous: null, previousRead: 0 };
    begin(ctx, write);
    try {
      // The proposal id goes to the provider so the same proposal saved from another window is still one event.
      const created = await connection.provider.createEvent(draft, {
        sendInvites: options.sendInvites === true,
        ...(proposalId ? { proposalId } : {}),
      });
      settle(ctx, hooks.log, write, { confirmed: created });
      ctx.set((current) => (current.draft?.draft === draft ? { ...current, draft: null } : current));
      if (proposalId) hooks.onProposalUsed(proposalId);
      // The provider returns one event for a new series; its other meetings load with the ranges read again.
      if (draft.recurrence) hooks.onSeriesChanged();
      return true;
    } catch (error: unknown) {
      const message = ctx.report("create event", error);
      settle(ctx, hooks.log, write, { error: message });
      if (proposalId && error instanceof ProviderError && NEVER_SENT.includes(error.code)) {
        await hooks.approvals.withdrawApproval(proposalId, draft.calendarId)
          .catch((failure: unknown) => { ctx.report("withdraw proposal approval", failure); });
      }
      editing(message);
      return false;
    }
  }

  /** Why this proposal cannot be saved to `calendarId`, or null once its approval for it is on record. */
  async function approvalRefusal(proposalId: string, calendarId: string): Promise<string | null> {
    let approvedFor: string;
    try {
      approvedFor = await hooks.approvals.approveProposal(proposalId, calendarId);
    } catch (error: unknown) {
      return ctx.report("approve proposal", error);
    }
    if (approvedFor === calendarId) return null;
    return proposalElsewhereMessage(ctx.get().calendars.find(({ id }) => id === approvedFor)?.name);
  }

  async function updateExisting(eventId: string, changes: EventChanges, options: InviteOptions): Promise<boolean> {
    if (busyWithWrite(ctx, eventId)) return false;
    const state = ctx.get();
    const previous = findCachedEvent(state.cache, eventId);
    if (!previous) {
      ctx.set((current) => ({ ...current, mutationError: NOT_FOUND_MESSAGE }));
      return false;
    }
    const connection = connectionForCalendar(ctx, state, previous.calendarId, true);
    if (typeof connection === "string") {
      ctx.set((current) => ({ ...current, mutationError: connection }));
      return false;
    }
    if (Object.keys(changes).length === 0) return true;
    const calendar = connection.assignment;
    const write: PendingWrite = { id: ctx.nextId("write"), calendar, kind: "update", eventId, optimistic: applyEventChanges(previous, changes), previous, previousRead: 0 };
    begin(ctx, write);
    try {
      const updated = await connection.provider.updateEvent(eventId, changes, { sendInvites: options.sendInvites === true });
      settle(ctx, hooks.log, write, { confirmed: updated });
      // A new repeat rule, or a move of a whole series, changes meetings the cache did not return.
      if (changes.recurrence !== undefined || (updated.seriesId === undefined && previous.recurrenceText !== undefined)) hooks.onSeriesChanged();
      return true;
    } catch (error: unknown) {
      settle(ctx, hooks.log, write, { error: ctx.report("update event", error) });
      return false;
    }
  }

  /** Puts the open draft back to editing with `message`, unless it was replaced meanwhile. */
  function refuseDraft(draft: DraftState["draft"], message: string): false {
    ctx.set((current) => (current.draft?.draft === draft ? { ...current, draft: { ...current.draft, status: "editing", error: message } } : current));
    return false;
  }

  return {
    async readDraftRecipients() {
      const draftState = ctx.get().draft;
      if (!draftState) return null;
      const recipients = await recipientsNow(draftState);
      if (typeof recipients !== "string") return recipients;
      ctx.set((current) => (current.draft?.draft === draftState.draft ? { ...current, draft: { ...current.draft, error: recipients } } : current));
      return null;
    },

    async saveDraft(options) {
      const draftState = ctx.get().draft;
      if (!draftState) return false;
      if (options.confirmedDraft !== undefined && options.confirmedDraft !== draftState.draft) return false;
      if (draftState.mode === "create" && options.sendInvites && options.recipients) {
        // A new event invites the draft's guests: a confirmed list naming others is not for this draft.
        const guests = draftState.draft.attendees.map((attendee) => attendee.address);
        if (!sameRecipients(guests, options.recipients)) return refuseDraft(draftState.draft, GUEST_LIST_CHANGED_MESSAGE);
      }
      if (draftState.mode === "create") return createFromDraft(options);
      if (!draftState.eventId || !draftState.original || draftState.status === "saving") return false;
      if (refuseExpired(draftState)) return false;
      const issues = eventDraftIssues(draftState.draft);
      if (issues.length > 0) {
        ctx.set((current) => (current.draft ? { ...current, draft: { ...current.draft, issues } } : current));
        return false;
      }
      const draft = draftState.draft;
      ctx.set((current) => (current.draft ? { ...current, draft: { ...current.draft, status: "saving", error: null } } : current));
      if (options.sendInvites) {
        // The update reaches whoever the provider lists when it writes. Read
        // that list again now and send only if it is still the one the owner
        // confirmed; otherwise the owner reviews the new list first.
        if (!options.recipients) return refuseDraft(draft, GUEST_LIST_CHANGED_MESSAGE);
        const now = await recipientsNow(draftState);
        if (typeof now === "string") return refuseDraft(draft, now);
        if (!sameRecipients(now, options.recipients)) return refuseDraft(draft, GUEST_LIST_CHANGED_MESSAGE);
        if (ctx.get().draft?.draft !== draft) return false;
      }
      const ok = await updateExisting(draftState.eventId, draftChanges(draftState.original, draft), { sendInvites: options.sendInvites });
      ctx.set((current) => {
        if (current.draft?.draft !== draft) return current;
        if (ok) return { ...current, draft: null };
        return { ...current, draft: { ...current.draft, status: "editing", error: current.mutationError } };
      });
      return ok;
    },

    updateEvent: updateExisting,

    async moveEvent(eventId, startMs, options) {
      if (busyWithWrite(ctx, eventId)) return false;
      const event = findCachedEvent(ctx.get().cache, eventId);
      if (!event) {
        ctx.set((current) => ({ ...current, mutationError: NOT_FOUND_MESSAGE }));
        return false;
      }
      const duration = instantToMs(event.end) - instantToMs(event.start);
      const zone = event.allDay ? "UTC" : event.timeZone;
      return updateExisting(eventId, {
        start: zonedInstant(startMs, zone),
        end: zonedInstant(startMs + duration, zone),
        allDay: event.allDay,
        timeZone: event.timeZone,
      }, options);
    },

    async deleteEvent(eventId, options) {
      if (busyWithWrite(ctx, eventId)) return false;
      const state = ctx.get();
      const previous = findCachedEvent(state.cache, eventId);
      if (!previous) {
        ctx.set((current) => ({ ...current, mutationError: NOT_FOUND_MESSAGE }));
        return false;
      }
      const connection = connectionForCalendar(ctx, state, previous.calendarId, true);
      if (typeof connection === "string") {
        ctx.set((current) => ({ ...current, mutationError: connection }));
        return false;
      }
      const calendar = connection.assignment;
      const write: PendingWrite = { id: ctx.nextId("write"), calendar, kind: "delete", eventId, optimistic: null, previous, previousRead: 0 };
      begin(ctx, write);
      try {
        await connection.provider.deleteEvent(eventId, { sendInvites: options.sendInvites === true });
        settle(ctx, hooks.log, write, { confirmed: null });
        return true;
      } catch (error: unknown) {
        settle(ctx, hooks.log, write, { error: ctx.report("delete event", error) });
        return false;
      }
    },

    async respond(eventId, response, options) {
      if (busyWithWrite(ctx, eventId)) return false;
      const state = ctx.get();
      const previous = findCachedEvent(state.cache, eventId);
      if (!previous) {
        ctx.set((current) => ({ ...current, mutationError: NOT_FOUND_MESSAGE }));
        return false;
      }
      // Answering an invitation does not need write access to the calendar.
      const connection = connectionForCalendar(ctx, state, previous.calendarId, false);
      if (typeof connection === "string") {
        ctx.set((current) => ({ ...current, mutationError: connection }));
        return false;
      }
      // An empty account address is unknown: no attendee is guessed to be the owner.
      const owner = connection.account.address.toLowerCase();
      const optimistic: CalendarEvent = {
        ...previous,
        myResponse: response,
        attendees: previous.attendees.map((attendee) => (owner && attendee.address.toLowerCase() === owner ? { ...attendee, response } : attendee)),
      };
      const calendar = connection.assignment;
      const write: PendingWrite = { id: ctx.nextId("write"), calendar, kind: "respond", eventId, optimistic, previous, previousRead: 0 };
      begin(ctx, write);
      try {
        await connection.provider.respond(eventId, response, options);
        settle(ctx, hooks.log, write, { confirmed: optimistic });
        return true;
      } catch (error: unknown) {
        settle(ctx, hooks.log, write, { error: ctx.report("respond to event", error) });
        return false;
      }
    },

    clearMutationError() {
      ctx.set((state) => ({ ...state, mutationError: null }));
    },
  };
}
