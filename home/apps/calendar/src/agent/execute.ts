/**
 * Runs a validated intent against the calendar.
 *
 * Read intents (agenda, find slots) answer with events and slots by id so the
 * UI can highlight them. Write intents (propose times, draft event, reschedule)
 * only ever produce proposals or an `EventDraft` for the composer: the deps
 * give this module no way to create, change or delete an event.
 */
import {
  MAX_EVENT_ATTENDEES,
  eventDraftIssues,
  instantToMs,
  isValidRecurrence,
  WEEKDAYS,
  type EventDraft,
  type Recurrence,
} from "../../../_shared/office-accounts/types/calendar";
import { showsOnDays } from "../model/cache";
import { MS_PER_MINUTE, addDays, weekdayOf, zonedInstant } from "../model/dates";
import { parseProposals } from "../model/proposals";
import { NO_CALENDAR_MESSAGE, defaultCalendar } from "../model/store-schedule";
import { cappedAddresses, resolvePeople, searchAtTime, searchAvailability, startsAtTime, type ResolvedPeople } from "./availability";
import { clockLabel, dayLabel, durationLabel, eventLabel, eventRef, firstOf, plural, rangeLabel, slotRef, windowLabel } from "./describe";
import { MAX_DURATION_MINUTES, MAX_INTENT_ATTENDEES, MAX_SLOT_COUNT, MIN_DURATION_MINUTES } from "./parse-intent";
import type { PeopleEntry } from "./prompt";
import { MAX_WINDOW_DAYS, endOfDayInstant, instantOnDay, parseWallTime, resolveDateRef, resolveWindow, resolveWindowDetail, todayKey } from "./relative-dates";
import type {
  AgendaIntent,
  CalendarAgentAnswer,
  CalendarAgentContext,
  CalendarAgentDeps,
  CalendarIntent,
  DraftEventIntent,
  FindSlotsIntent,
  PeopleRef,
  ProposeTimesIntent,
  RecurrenceRef,
  RescheduleIntent,
  ResolvedWindow,
  UnsupportedValue,
  WindowRef,
} from "./types";

export interface ExecuteOptions {
  context: CalendarAgentContext;
  deps: CalendarAgentDeps;
  people: readonly PeopleEntry[];
  aliases: Readonly<Record<string, string>>;
}

const DEFAULT_SLOT_COUNT = 5;
const DEFAULT_RESCHEDULE_COUNT = 3;
/** An agenda lists at most this many events; the answer still counts all of them. */
export const MAX_AGENDA_EVENTS = 50;
const DEFAULT_SEARCH: WindowRef = { type: "next_days", days: 7 };
const UNCLEAR_WINDOW = "I could not work out which days you meant. Try naming them, for example \"this week\" or \"before Friday\".";
const NOTHING_SENT = "Nothing is sent until you open it and send it yourself.";

function blank(kind: "clarify" | "error", text: string, notes: string[] = []): CalendarAgentAnswer {
  return { kind, text, notes, events: [], slots: [] };
}

interface WindowChoice {
  window: ResolvedWindow;
  /** Says when the window was cut to the longest one searched, so a partial answer never reads as the whole range. */
  notes: string[];
}

function windowFor(ref: WindowRef | null, fallback: WindowRef, context: CalendarAgentContext, fromNow: boolean): WindowChoice | null {
  const detail = resolveWindowDetail(ref ?? fallback, context, { fromNow });
  if (!detail) return null;
  const notes = detail.cut ? [`That is more than ${MAX_WINDOW_DAYS} days, so I looked at ${windowLabel(detail.window, context.timeZone)} only.`] : [];
  return { window: detail.window, notes };
}

/** One day, from now on; never cut. */
function dayWindow(day: string, context: CalendarAgentContext): WindowChoice | null {
  const window = resolveWindow({ type: "day", date: { type: "date", date: day } }, context, { fromNow: true });
  return window ? { window, notes: [] } : null;
}

function leftOutNote(leftOut: number): string[] {
  return leftOut > 0 ? [`An event can have at most ${MAX_EVENT_ATTENDEES} guests, so ${plural(leftOut, "person", "people")} ${leftOut === 1 ? "was" : "were"} left out.`] : [];
}

/** Everything the owner should know about the people a request named: unknown names, and anyone left out. */
function peopleNotes(people: ResolvedPeople, ref: PeopleRef): string[] {
  const notes = people.unresolved.length > 0 ? [`I could not find an address for ${people.unresolved.join(", ")}. Add them by address to include them.`] : [];
  if (ref.attendeesCut) notes.push(`I used up to ${MAX_INTENT_ATTENDEES} of the people you named. Add the others in the draft.`);
  return [...notes, ...leftOutNote(people.leftOut)];
}

async function agenda(intent: AgendaIntent, { context, deps }: ExecuteOptions): Promise<CalendarAgentAnswer> {
  const chosen = windowFor(intent.window, { type: "day", date: { type: "today" } }, context, false);
  if (!chosen) return blank("clarify", UNCLEAR_WINDOW);
  const { window } = chosen;
  let events;
  try {
    events = await deps.listEvents(window.start, window.end);
  } catch (error: unknown) {
    deps.log?.("agent: list events", error);
    return blank("error", "Could not read your calendar. Try again.");
  }
  // An all-day event counts on its own dates only, never on a neighbouring day its instants touch.
  const startMs = instantToMs(window.start);
  const endMs = instantToMs(window.end);
  const sorted = events
    .filter((event) => showsOnDays(event, startMs, endMs, context.timeZone))
    .sort((a, b) => instantToMs(a.start) - instantToMs(b.start));
  const shown = sorted.slice(0, MAX_AGENDA_EVENTS);
  const label = windowLabel(window, context.timeZone);
  // The count is the whole range; a shortened list says it is one.
  const partial = shown.length < sorted.length ? ` Showing the first ${shown.length} of ${sorted.length}.` : "";
  const text = sorted.length === 0
    ? `Nothing on your calendar for ${label}.`
    : `${plural(sorted.length, "event")} on your calendar for ${label}.${partial}`;
  return { kind: "agenda", text, notes: chosen.notes, events: shown.map(eventRef), slots: [], window };
}

async function slotsFor(
  intent: FindSlotsIntent | ProposeTimesIntent,
  options: ExecuteOptions,
): Promise<{ window: ResolvedWindow; addresses: string[]; duration: number; count: number; minute: number | null; slots: CalendarAgentAnswer["slots"]; notes: string[]; failed: boolean } | null> {
  const { context, deps } = options;
  const chosen = windowFor(intent.window, DEFAULT_SEARCH, context, true);
  if (!chosen) return null;
  const { window } = chosen;
  const people = resolvePeople(intent, context, options.people, options.aliases);
  const named = people.addresses.length > 0 || intent.attendees.length > 0 || intent.attendeesFromEvent;
  // "We" with no names means the people already in the scheduling assistant, every one of them.
  const assistant = named ? null : cappedAddresses(context.assistantAttendees.map((address) => address.trim().toLowerCase()), context.ownerAddress?.toLowerCase() ?? null);
  const addresses = assistant ? assistant.addresses : people.addresses;
  const duration = intent.durationMinutes ?? context.defaultDurationMinutes;
  const count = intent.count ?? DEFAULT_SLOT_COUNT;
  // A named time of day is kept: every offered time starts then, never at another time.
  const minute = parseWallTime(intent.time);
  const result = minute !== null
    ? await searchAtTime({ addresses, window, minuteOfDay: minute, lengthMs: duration * MS_PER_MINUTE, count }, context, deps)
    : await searchAvailability({ addresses, window, durationMinutes: duration, count }, context, deps);
  const notes = [...chosen.notes, ...peopleNotes(people, intent), ...leftOutNote(assistant?.leftOut ?? 0), ...result.notes];
  return { window, addresses, duration, count, minute, slots: result.slots, notes, failed: result.failed };
}

async function findSlotsAnswer(intent: FindSlotsIntent, options: ExecuteOptions): Promise<CalendarAgentAnswer> {
  const found = await slotsFor(intent, options);
  if (!found) return blank("clarify", UNCLEAR_WINDOW);
  if (found.failed) return blank("error", "Could not read your calendar. Try again.", found.notes);
  const who = found.addresses.length > 0 ? `you and ${plural(found.addresses.length, "other person", "other people")} are` : "you are";
  const label = windowLabel(found.window, options.context.timeZone);
  const at = found.minute !== null ? ` at ${clockLabel(found.minute)}` : "";
  const text = found.slots.length === 0
    ? `No ${durationLabel(found.duration)} slot where ${who} free${at || " in working hours"}, ${label}.`
    : `${firstOf(found.slots.length, found.count, "time")} when ${who} free for ${durationLabel(found.duration)}${at}, ${label}.`;
  return { kind: "slots", text, notes: found.notes, events: [], slots: found.slots, window: found.window, attendees: found.addresses };
}

async function proposeAnswer(intent: ProposeTimesIntent, options: ExecuteOptions): Promise<CalendarAgentAnswer> {
  const found = await slotsFor(intent, options);
  if (!found) return blank("clarify", UNCLEAR_WINDOW);
  if (found.failed) return blank("error", "Could not read your calendar. Try again.", found.notes);
  const calendar = defaultCalendar(options.context.calendars);
  const proposals = parseProposals(found.slots.map((slot) => ({
    start: slot.start,
    end: slot.end,
    title: intent.title,
    attendees: found.addresses.map((address) => ({ address })),
    note: "Suggested by the agent",
    calendarId: calendar?.id,
    timeZone: options.context.timeZone,
  })), "agent");
  const text = proposals.length === 0
    ? `No free ${durationLabel(found.duration)} slot to suggest${found.minute !== null ? ` at ${clockLabel(found.minute)}` : ""}, ${windowLabel(found.window, options.context.timeZone)}.`
    : `${plural(proposals.length, "suggested time")} for ${intent.title ? `"${intent.title}"` : "the meeting"} on your calendar. Pick one to open a draft. ${NOTHING_SENT}`;
  return { kind: "proposals", text, notes: found.notes, events: [], slots: found.slots, window: found.window, proposals };
}

/** The series to draft, or the question to ask when it cannot be drafted exactly as asked. */
type RecurrenceChoice = { recurrence?: Recurrence; ask?: never } | { ask: string; recurrence?: never };

/**
 * The repeat exactly as asked. Its end (a date or a number of meetings) is
 * never dropped or moved: a series whose first meeting would fall after its end
 * date is asked about again, because the composer cannot set an end date and a
 * series with no end would invite people forever.
 */
function recurrenceFor(ref: RecurrenceRef | null, startMs: number, context: CalendarAgentContext): RecurrenceChoice {
  if (!ref) return {};
  let recurrence: Recurrence = { freq: ref.freq, interval: ref.interval, ...(ref.byDay ? { byDay: ref.byDay } : {}) } as Recurrence;
  if (ref.until) {
    const day = resolveDateRef(ref.until, context);
    if (!day) return { ask: UNSUPPORTED_ASKS.recurrence };
    const until = endOfDayInstant(day, context);
    if (instantToMs(until) < startMs) {
      const first = dayLabel(zonedInstant(startMs, context.timeZone), context.timeZone);
      const last = dayLabel(until, context.timeZone);
      return { ask: `The first meeting would be on ${first}, after the series ends on ${last}. Tell me another start or end date for the series.` };
    }
    recurrence = { ...recurrence, until } as Recurrence;
  } else if (ref.count !== undefined) {
    recurrence = { ...recurrence, count: ref.count } as Recurrence;
  }
  return isValidRecurrence(recurrence) ? { recurrence } : { ask: UNSUPPORTED_ASKS.recurrence };
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The weekdays (0 Sunday) a weekly series meets on, or undefined when it names none. */
function seriesDays(ref: RecurrenceRef | null): number[] | undefined {
  if (!ref?.byDay || ref.byDay.length === 0) return undefined;
  return ref.byDay.map((day) => (WEEKDAYS.indexOf(day) + 1) % 7);
}

/** "Friday", "Wednesday or Friday". */
function seriesDaysLabel(days: readonly number[]): string {
  const names = days.map((day) => DAY_NAMES[day]);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

async function draftAnswer(intent: DraftEventIntent, options: ExecuteOptions): Promise<CalendarAgentAnswer> {
  const { context, deps } = options;
  const calendar = defaultCalendar(context.calendars);
  if (!calendar) return blank("error", NO_CALENDAR_MESSAGE);
  const people = resolvePeople(intent, context, options.people, options.aliases);
  const notes = peopleNotes(people, intent);
  const duration = intent.durationMinutes ?? context.defaultDurationMinutes;
  const day = intent.date ? resolveDateRef(intent.date, context) : null;
  if (intent.date && !day) return blank("clarify", UNCLEAR_WINDOW);
  const minute = parseWallTime(intent.time);
  // A series on named weekdays starts on one of them: Google would add any other first day to the series.
  const onDays = seriesDays(intent.recurrence);
  const meets = onDays ? seriesDaysLabel(onDays) : "";
  const onDaySet = onDays ? new Set(onDays) : null;
  if (day && onDays && !onDays.includes(weekdayOf(day))) {
    return blank("clarify", `The series meets on ${meets}, but ${DAY_NAMES[weekdayOf(day)]} ${day} is not one of those days. Tell me the date of the first meeting.`, notes);
  }

  let startMs: number | null = null;
  if (day && minute !== null) {
    startMs = instantToMs(instantOnDay(day, minute, context));
  } else if (minute !== null && intent.window) {
    // A time within a stretch of days: that exact time, on the first of those days everyone is free.
    const chosen = windowFor(intent.window, DEFAULT_SEARCH, context, true);
    if (!chosen) return blank("clarify", UNCLEAR_WINDOW);
    const { window } = chosen;
    notes.unshift(...chosen.notes);
    const starts = startsAtTime(window, minute, context, { onDays });
    if (starts.length === 0) {
      const when = onDays ? `There is no ${meets} at ${clockLabel(minute)} left in the days you named.` : `${clockLabel(minute)} has passed on every day you named.`;
      return blank("clarify", `${when} Tell me the date.`, notes);
    }
    const lengthMs = duration * MS_PER_MINUTE;
    // The meeting must also end inside the window the owner named.
    const fitting = startsAtTime(window, minute, context, { lengthMs, onDays });
    if (fitting.length === 0) return blank("clarify", `A ${durationLabel(duration)} meeting at ${clockLabel(minute)} would end after the days you named. Tell me the date.`, notes);
    const found = await searchAtTime({ addresses: people.addresses, window, minuteOfDay: minute, lengthMs, count: 1, onDays }, context, deps);
    notes.push(...found.notes);
    if (found.slots[0]) startMs = instantToMs(found.slots[0].start);
    else if (onDays && !found.failed) {
      return blank("clarify", `I found no ${meets} when everyone is free at ${clockLabel(minute)}, ${windowLabel(window, context.timeZone)}. Tell me the date of the first meeting.`, notes);
    } else {
      startMs = fitting[0];
      // A failed read already says so; it is not a finding that nobody is free.
      if (!found.failed) notes.push(`I found no day when everyone is free at ${clockLabel(minute)}, so check the time in the draft.`);
    }
  } else if (minute !== null) {
    // The next day that time is still ahead, on a day the series meets when it names any.
    const today = todayKey(context);
    for (let offset = 0; offset <= 7 && startMs === null; offset += 1) {
      const candidate = addDays(today, offset);
      const at = instantToMs(instantOnDay(candidate, minute, context));
      if (at > context.now && (!onDaySet || onDaySet.has(weekdayOf(candidate)))) startMs = at;
    }
    if (startMs === null) return blank("clarify", UNCLEAR_WINDOW, notes);
  } else {
    const chosen = day ? dayWindow(day, context) : windowFor(intent.window, DEFAULT_SEARCH, context, true);
    if (!chosen) return blank("clarify", UNCLEAR_WINDOW);
    const { window } = chosen;
    notes.unshift(...chosen.notes);
    const found = await searchAvailability({ addresses: people.addresses, window, durationMinutes: duration, count: 1, onDays }, context, deps);
    notes.push(...found.notes);
    if (found.slots[0]) startMs = instantToMs(found.slots[0].start);
    else {
      // The fallback stays inside the window: the first working-hours start there with room for the whole meeting.
      const fallback = startsAtTime(window, context.workingHours.startMinute, context, { lengthMs: duration * MS_PER_MINUTE, onDays })[0];
      if (found.failed && fallback === undefined) return blank("error", "Could not read your calendar. Try again.", notes);
      if (fallback === undefined || (onDays && !found.failed)) {
        const on = onDays ? ` on a ${meets}` : "";
        return blank("clarify", `I found no ${durationLabel(duration)} time${on} when everyone is free, ${windowLabel(window, context.timeZone)}. Tell me the time you want.`, notes);
      }
      startMs = fallback;
      // A failed read already says so; it is not a finding that nobody is free.
      if (!found.failed) notes.push("I found no free time for everyone, so pick a time in the draft.");
    }
  }

  const start = zonedInstant(startMs, context.timeZone);
  const end = zonedInstant(startMs + duration * MS_PER_MINUTE, context.timeZone);
  const draft: EventDraft = {
    calendarId: calendar.id,
    title: intent.title,
    start,
    end,
    allDay: false,
    timeZone: context.timeZone,
    location: intent.location,
    descriptionText: intent.description,
    attendees: people.addresses.map((address) => ({ address })),
    addOnlineMeeting: intent.onlineMeeting,
  };
  const repeat = recurrenceFor(intent.recurrence, startMs, context);
  if (repeat.ask !== undefined) return blank("clarify", repeat.ask, notes);
  const { recurrence } = repeat;
  if (recurrence) draft.recurrence = recurrence;
  if (eventDraftIssues(draft).length > 0) return blank("error", "I could not put that draft together. Try again with a date and time.");
  const repeats = recurrence ? " (repeats)" : "";
  const text = `Draft ready: ${intent.title ? `"${intent.title}", ` : ""}${rangeLabel(start, end, context.timeZone)}${repeats}${people.addresses.length > 0 ? ` with ${plural(people.addresses.length, "person", "people")}` : ""}. ${NOTHING_SENT}`;
  return { kind: "draft", text, notes, events: [], slots: [slotRef(start, end)], draft };
}

async function rescheduleAnswer(intent: RescheduleIntent, options: ExecuteOptions): Promise<CalendarAgentAnswer> {
  const { context, deps } = options;
  const id = options.aliases[intent.event];
  const event = context.events.find((item) => item.id === id);
  if (!event) return blank("clarify", "Which event should I move? I could not find it on your calendar.");
  if (event.allDay) return blank("clarify", "All-day events are moved in the event editor. Open the event to change its dates.");
  if (!context.calendars.some((calendar) => calendar.id === event.calendarId && calendar.writable)) {
    return blank("error", "That event is on a calendar you cannot change.");
  }
  // The move keeps the event's exact length; every slot offered is that long.
  const lengthMs = Math.max(0, instantToMs(event.end) - instantToMs(event.start));
  const duration = lengthMs / MS_PER_MINUTE;
  const slotFrom = (startMs: number) => slotRef(zonedInstant(startMs, context.timeZone), zonedInstant(startMs + lengthMs, context.timeZone));
  const ref = eventRef(event);
  const day = intent.date ? resolveDateRef(intent.date, context) : null;
  if (intent.date && !day) return blank("clarify", UNCLEAR_WINDOW);
  const minute = parseWallTime(intent.time);
  // A move keeps the event's length and guests; asking to change them is answered, not dropped.
  const keeps = intent.asksForChanges ? [`Moving "${event.title}" keeps its length and guests. Change those in the draft.`] : [];
  if (day && minute !== null) {
    const startMs = instantToMs(instantOnDay(day, minute, context));
    const slot = slotFrom(startMs);
    // The time the event already has is not a new time.
    if (startMs === instantToMs(event.start)) {
      return blank("clarify", `"${event.title}" is already at ${rangeLabel(slot.start, slot.end, context.timeZone)}. Tell me the new time.`, keeps);
    }
    return {
      kind: "reschedule", eventId: event.id, durationMinutes: duration, events: [ref], slots: [slot], notes: keeps,
      text: `Move "${event.title}" to ${rangeLabel(slot.start, slot.end, context.timeZone)}? Open the draft to check and send the update. ${NOTHING_SENT}`,
    };
  }
  const chosen = day ? dayWindow(day, context) : windowFor(intent.window, DEFAULT_SEARCH, context, true);
  if (!chosen) return blank("clarify", UNCLEAR_WINDOW);
  const { window } = chosen;
  const lead = [...chosen.notes, ...keeps];
  const owner = context.ownerAddress?.toLowerCase() ?? null;
  // Every guest is checked (the app reads them in batches), so "everyone is free" means everyone.
  const guests = cappedAddresses(event.attendees.map((attendee) => attendee.address.trim().toLowerCase()), owner);
  const addresses = guests.addresses;
  const count = intent.count ?? DEFAULT_RESCHEDULE_COUNT;
  const label = windowLabel(window, context.timeZone);
  if (minute !== null) {
    // A time with no date: that exact time on the days ahead, never another time of day.
    const clock = clockLabel(minute);
    const found = await searchAtTime(
      { addresses, window, minuteOfDay: minute, lengthMs, count, excludeEventId: event.id, skipStartMs: instantToMs(event.start) },
      context,
      deps,
    );
    if (found.failed) return blank("error", "Could not read your calendar. Try again.", found.notes);
    const notes = [...lead, ...leftOutNote(guests.leftOut), ...found.notes];
    const text = found.slots.length === 0
      ? `No day when everyone on "${event.title}" is free at ${clock}, ${label}. Tell me the date to move it to.`
      : `${firstOf(found.slots.length, count, "time")} to move "${event.title}" (${eventLabel(ref, context.timeZone)}) to ${clock} when everyone is free. Pick one to open the draft. ${NOTHING_SENT}`;
    return { kind: "reschedule", eventId: event.id, durationMinutes: duration, events: [ref], slots: found.slots, notes, text };
  }
  // Free time is searched inside working hours, whole minutes at a time; a longer event cannot fit, so the owner names the time.
  const searchMinutes = Math.max(1, Math.ceil(duration));
  if (searchMinutes > context.workingHours.endMinute - context.workingHours.startMinute) {
    return blank("clarify", `"${event.title}" lasts ${durationLabel(searchMinutes)}, longer than your working hours, so I cannot look for a free time for it. Tell me the date and time to move it to.`);
  }
  const found = await searchAvailability({ addresses, window, durationMinutes: searchMinutes, count: count + 1, excludeEventId: event.id }, context, deps);
  if (found.failed) return blank("error", "Could not read your calendar. Try again.", found.notes);
  // The event's current time is not a new time. A free slot of the rounded-up length holds the exact one.
  found.slots = found.slots
    .filter((slot) => instantToMs(slot.start) !== instantToMs(event.start))
    .slice(0, count)
    .map((slot) => slotFrom(instantToMs(slot.start)));
  const text = found.slots.length === 0
    ? `No time when everyone on "${event.title}" is free, ${label}.`
    : `${firstOf(found.slots.length, count, "time")} to move "${event.title}" (${eventLabel(ref, context.timeZone)}) when everyone is free. Pick one to open the draft. ${NOTHING_SENT}`;
  return { kind: "reschedule", eventId: event.id, durationMinutes: duration, events: [ref], slots: found.slots, notes: [...lead, ...leftOutNote(guests.leftOut), ...found.notes], text };
}

const UNSUPPORTED_ASKS: Record<Exclude<UnsupportedValue["field"], "durationMinutes" | "windowDays">, string> = {
  date: "I could not work out the date you meant. Tell me the day, for example \"Thursday\" or \"3 March\".",
  time: "I could not read the time. Tell me a time of day, for example \"9:30\" or \"14:00\".",
  window: UNCLEAR_WINDOW,
  recurrence: "I cannot set up that repeat exactly as asked. Tell me how often it repeats and when it ends, or set the repeat in the draft.",
  attendees: "I could not read everyone you want to invite. Name each person by name or email address.",
  count: `I can offer up to ${MAX_SLOT_COUNT} times at once. Tell me how many you want, from 1 to ${MAX_SLOT_COUNT}.`,
};

/**
 * The question for a request that gave a value the agent cannot use. It asks
 * the owner to choose again; nothing is drafted or searched with a stand-in.
 */
function unsupportedQuestion(values: readonly UnsupportedValue[]): string {
  const range = `${durationLabel(MIN_DURATION_MINUTES)} to ${durationLabel(MAX_DURATION_MINUTES)}`;
  return values.map((value) => {
    if (value.field === "windowDays") return `I can look at up to ${MAX_WINDOW_DAYS} days at a time, not ${value.days}. Ask about a shorter stretch, for example "the next 30 days".`;
    if (value.field !== "durationMinutes") return UNSUPPORTED_ASKS[value.field];
    const asked = value.minutes !== null && value.minutes > 0 ? `${durationLabel(value.minutes)} is not a length I can use. ` : "I could not read how long it should be. ";
    return `${asked}Choose a length from ${range}.`;
  }).filter((text, index, all) => all.indexOf(text) === index).join(" ");
}

/** Runs one intent. Never throws for provider failures; they become an "error" answer with a fixed sentence. */
export async function executeIntent(intent: CalendarIntent, options: ExecuteOptions): Promise<CalendarAgentAnswer> {
  if ("unsupported" in intent && intent.unsupported && intent.unsupported.length > 0) return blank("clarify", unsupportedQuestion(intent.unsupported));
  // An account whose calendars did not load hides its meetings: no list or time is offered without them.
  const unread = options.context.unreadAccountsMessage;
  if (unread && intent.type !== "clarify") return blank("error", unread);
  switch (intent.type) {
    case "agenda":
      return agenda(intent, options);
    case "find_slots":
      return findSlotsAnswer(intent, options);
    case "propose_times":
      return proposeAnswer(intent, options);
    case "draft_event":
      return draftAnswer(intent, options);
    case "reschedule":
      return rescheduleAnswer(intent, options);
    case "clarify":
      return blank("clarify", intent.question);
  }
}
