/**
 * Defensive parsing of the model's reply into a `CalendarIntent`.
 *
 * The reply is untrusted text. It may wrap the JSON in prose or a code fence,
 * be cut off, or contain fields we never asked for. We take the first complete
 * JSON object, validate every field against the shapes we accept, cap every
 * string and list, and drop event aliases the prompt did not offer. Anything
 * that does not fit becomes null, which the caller turns into a fixed message.
 *
 * A field that holds a value we cannot use (a two-day length, "25:00", a
 * repeat with an unreadable end) is never read as "not said": it is listed in
 * the intent's `unsupported`, and the answer asks the owner to choose again.
 */
import {
  MAX_RECURRENCE_COUNT,
  MAX_RECURRENCE_INTERVAL,
  RECURRENCE_FREQUENCIES,
  WEEKDAYS,
  type RecurrenceFrequency,
  type Weekday,
} from "../../../_shared/office-accounts/types/calendar";
import { MINUTES_PER_DAY } from "../model/dates";
import { cleanText as cleanModelText } from "../model/proposals";
import { MAX_WINDOW_DAYS, given, parseDateRef, parseWallTime, parseWindowRef } from "./relative-dates";
import type {
  AgendaIntent,
  CalendarIntent,
  DateRef,
  DraftEventIntent,
  FindSlotsIntent,
  PeopleRef,
  ProposeTimesIntent,
  RecurrenceRef,
  RescheduleIntent,
  UnsupportedValue,
  WindowRef,
} from "./types";

/** Replies longer than the bridge's cap are cut before scanning. */
export const MAX_REPLY_CHARS = 64_000;
export const MAX_INTENT_ATTENDEES = 20;
export const MAX_SLOT_COUNT = 10;
export const MAX_TITLE_LENGTH = 200;
export const MAX_LOCATION_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 2_000;
export const MAX_QUESTION_LENGTH = 300;
/** Event lengths the agent can draft or search for, in minutes. */
export const MIN_DURATION_MINUTES = 5;
export const MAX_DURATION_MINUTES = MINUTES_PER_DAY;
const MAX_JSON_DEPTH = 8;
const MAX_PARSE_ATTEMPTS = 20;

/**
 * The first balanced `{...}` in `text`, parsed. Strings are scanned so braces
 * inside them do not count. Returns null when there is none or it does not parse.
 */
export function extractJsonObject(text: unknown): unknown {
  if (typeof text !== "string") return null;
  const source = text.slice(0, MAX_REPLY_CHARS);
  let attempts = 0;
  for (let start = source.indexOf("{"); start !== -1 && attempts < MAX_PARSE_ATTEMPTS; start = source.indexOf("{", start + 1)) {
    attempts += 1;
    const end = matchingBrace(source, start);
    if (end === -1) continue;
    try {
      const value: unknown = JSON.parse(source.slice(start, end + 1));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return null;
}

function matchingBrace(source: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") {
      depth += 1;
      if (depth > MAX_JSON_DEPTH) return -1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Plain one-line text: line breaks become spaces, control and direction characters go, length is capped. */
export function cleanText(value: unknown, maxLength: number): string {
  return cleanModelText(typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ") : value, maxLength);
}

function wholeIn(value: unknown, minimum: number, maximum: number): number | null {
  if (typeof value === "string" && /^\d{1,5}$/.test(value.trim())) value = Number(value.trim());
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum ? value : null;
}

/** Collects the fields of one reply that hold values we cannot use. */
type Unsupported = UnsupportedValue[];

function people(value: Record<string, unknown>, aliases: Readonly<Record<string, string>>, unsupported: Unsupported): PeopleRef {
  // A guest list that is not a list, or a guest we cannot read, would leave people off the invite.
  if (given(value.attendees) && !Array.isArray(value.attendees)) unsupported.push({ field: "attendees" });
  const list = Array.isArray(value.attendees) ? value.attendees : [];
  const attendees = new Set<string>();
  let cut = false;
  let unreadable = false;
  for (const item of list.slice(0, MAX_INTENT_ATTENDEES * 5)) {
    const raw = typeof item === "string" ? item : item && typeof item === "object" ? (item as { address?: unknown; name?: unknown }).address ?? (item as { name?: unknown }).name : null;
    const text = cleanText(raw, 254);
    if (!text && given(item) && !(typeof item === "string" && !item.trim())) unreadable = true;
    if (!text || attendees.has(text)) continue;
    // A person past the cap is reported as left out, never dropped silently.
    if (attendees.size >= MAX_INTENT_ATTENDEES) {
      cut = true;
      break;
    }
    attendees.add(text);
  }
  if (list.length > MAX_INTENT_ATTENDEES * 5) cut = true;
  if (unreadable) unsupported.push({ field: "attendees" });
  // Guests "from" an event the prompt did not offer would be left off the invite.
  const fromEvent = alias(value.attendeesFromEvent, aliases);
  if (!fromEvent && given(value.attendeesFromEvent)) unsupported.push({ field: "attendees" });
  return { attendees: [...attendees], attendeesFromEvent: fromEvent, ...(cut ? { attendeesCut: true } : {}) };
}

function alias(value: unknown, aliases: Readonly<Record<string, string>>): string | null {
  return typeof value === "string" && /^e\d{1,3}$/.test(value) && Object.hasOwn(aliases, value) ? value : null;
}

/** A length in range, or null when none was said. A length out of range or unreadable is recorded as unsupported. */
function duration(value: unknown, unsupported: Unsupported): number | null {
  const minutes = wholeIn(value, MIN_DURATION_MINUTES, MAX_DURATION_MINUTES);
  if (minutes === null && given(value)) {
    const asked = typeof value === "number" && Number.isInteger(value) ? value : wholeIn(value, 0, Number.MAX_SAFE_INTEGER);
    unsupported.push({ field: "durationMinutes", minutes: asked });
  }
  return minutes;
}

function date(value: unknown, unsupported: Unsupported): DateRef | null {
  const ref = parseDateRef(value);
  if (!ref && given(value)) unsupported.push({ field: "date" });
  return ref;
}

function wallTime(value: unknown, unsupported: Unsupported): string | null {
  if (parseWallTime(value) !== null) return (value as string).trim();
  if (given(value)) unsupported.push({ field: "time" });
  return null;
}

function windowRef(value: unknown, unsupported: Unsupported): WindowRef | null {
  const ref = parseWindowRef(value);
  if (ref || !given(value)) return ref;
  // "The next 90 days" is clear but too long to read; the answer says how long a stretch can be.
  const days = value && typeof value === "object" && (value as { type?: unknown }).type === "next_days"
    ? wholeIn((value as { days?: unknown }).days, MAX_WINDOW_DAYS + 1, Number.MAX_SAFE_INTEGER)
    : null;
  unsupported.push(days === null ? { field: "window" } : { field: "windowDays", days });
  return null;
}

type CheckedIntent = AgendaIntent | FindSlotsIntent | ProposeTimesIntent | DraftEventIntent | RescheduleIntent;

function withUnsupported<T extends CheckedIntent>(intent: T, unsupported: Unsupported): T {
  return unsupported.length > 0 ? { ...intent, unsupported } : intent;
}

/** How many times to offer, or null when none was said. A number out of range or unreadable is recorded as unsupported. */
function count(value: unknown, unsupported: Unsupported): number | null {
  const times = wholeIn(value, 1, MAX_SLOT_COUNT);
  if (times === null && given(value)) unsupported.push({ field: "count" });
  return times;
}

/**
 * A repeat exactly as asked, or null when none was asked for. Any part we
 * cannot use (an unknown frequency, an interval or count out of range, an end
 * we cannot read, a weekday we do not know) makes the whole repeat
 * unsupported: dropping that part would book a different series, such as one
 * that never ends.
 */
function recurrence(raw: unknown, unsupported: Unsupported): RecurrenceRef | null {
  if (!given(raw)) return null;
  const fail = () => {
    unsupported.push({ field: "recurrence" });
    return null;
  };
  if (typeof raw !== "object" || Array.isArray(raw)) return fail();
  const value = raw as Record<string, unknown>;
  const freq = typeof value.freq === "string" ? value.freq.toLowerCase() : "";
  if (!RECURRENCE_FREQUENCIES.includes(freq as RecurrenceFrequency)) return fail();
  const interval = given(value.interval) ? wholeIn(value.interval, 1, MAX_RECURRENCE_INTERVAL) : 1;
  if (interval === null) return fail();
  const result: RecurrenceRef = { freq: freq as RecurrenceFrequency, interval };
  if (given(value.byDay)) {
    if (!Array.isArray(value.byDay) || value.byDay.length > 7) return fail();
    const named = value.byDay.map((day) => (typeof day === "string" ? day.trim().toUpperCase().slice(0, 2) : ""));
    if (!named.every((day) => WEEKDAYS.includes(day as Weekday))) return fail();
    const days = [...new Set(named)] as Weekday[];
    if (days.length > 0) {
      // Days of the week only shape a weekly repeat; on any other one they would be ignored.
      if (result.freq !== "weekly") return fail();
      result.byDay = days;
    }
  }
  const until = parseDateRef(value.until);
  if (!until && given(value.until)) return fail();
  const times = given(value.count) ? wholeIn(value.count, 1, MAX_RECURRENCE_COUNT) : null;
  if (times === null && given(value.count)) return fail();
  // A series ends on a date or after a number of meetings, not both; keeping one would drop the other.
  if (until && times !== null) return fail();
  if (until) result.until = until;
  else if (times !== null) result.count = times;
  return result;
}

/**
 * Validates a parsed reply. `aliases` are the event aliases the prompt offered;
 * an intent that needs an event the prompt did not list becomes a question.
 */
export function validateIntent(raw: unknown, aliases: Readonly<Record<string, string>>): CalendarIntent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const intent = typeof value.intent === "string" ? value.intent : typeof value.type === "string" ? value.type : "";
  const unsupported: Unsupported = [];
  switch (intent) {
    case "agenda":
      return withUnsupported({ type: "agenda", window: windowRef(value.window, unsupported) }, unsupported);
    case "find_slots":
      return withUnsupported({
        type: "find_slots",
        ...people(value, aliases, unsupported),
        time: wallTime(value.time, unsupported),
        durationMinutes: duration(value.durationMinutes, unsupported),
        window: windowRef(value.window, unsupported),
        count: count(value.count, unsupported),
      }, unsupported);
    case "propose_times":
      return withUnsupported({
        type: "propose_times",
        title: cleanText(value.title, MAX_TITLE_LENGTH),
        ...people(value, aliases, unsupported),
        time: wallTime(value.time, unsupported),
        durationMinutes: duration(value.durationMinutes, unsupported),
        window: windowRef(value.window, unsupported),
        count: count(value.count, unsupported),
      }, unsupported);
    case "draft_event":
      return withUnsupported({
        type: "draft_event",
        title: cleanText(value.title, MAX_TITLE_LENGTH),
        date: date(value.date, unsupported),
        time: wallTime(value.time, unsupported),
        durationMinutes: duration(value.durationMinutes, unsupported),
        window: windowRef(value.window, unsupported),
        ...people(value, aliases, unsupported),
        recurrence: recurrence(value.recurrence, unsupported),
        location: cleanText(value.location, MAX_LOCATION_LENGTH),
        description: cleanText(value.description, MAX_DESCRIPTION_LENGTH),
        onlineMeeting: value.onlineMeeting === true,
      }, unsupported);
    case "reschedule": {
      const event = alias(value.event ?? value.eventId, aliases);
      if (!event) return { type: "clarify", question: "Which event should I move? I could not find it on your calendar." };
      return withUnsupported({
        type: "reschedule",
        event,
        date: date(value.date, unsupported),
        time: wallTime(value.time, unsupported),
        window: windowRef(value.window, unsupported),
        count: count(value.count, unsupported),
        // A move keeps the event's length and guests; the answer says so when they were asked for, whatever the value.
        ...(given(value.durationMinutes) || (Array.isArray(value.attendees) ? value.attendees.length > 0 : given(value.attendees)) ? { asksForChanges: true } : {}),
      }, unsupported);
    }
    case "clarify": {
      const question = cleanText(value.question, MAX_QUESTION_LENGTH);
      return { type: "clarify", question: question || "Could you say that another way?" };
    }
    default:
      return null;
  }
}

/** `extractJsonObject` then `validateIntent`. */
export function parseIntentReply(text: unknown, aliases: Readonly<Record<string, string>>): CalendarIntent | null {
  return validateIntent(extractJsonObject(text), aliases);
}
