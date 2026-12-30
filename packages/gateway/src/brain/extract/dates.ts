import { BRAIN_ENTITY_EVIDENCE_MAX, type BrainCadence, type BrainEvidenceKind } from "@matrix-os/contracts/brain";
import { newest, pushNewest, type ExtractedEntity, type SourceDoc } from "./types.js";

export interface ImportantDateData {
  label: string;
  person: string | null;
  kind: "birthday" | "anniversary" | "other";
  month: number;
  day: number;
  year: number | null;
}
export interface RecurringData {
  title: string;
  cadence: BrainCadence;
  weekday: number | null;
  nextAt: string | null;
}
export type ExtractedImportantDate = ExtractedEntity<"important_date", ImportantDateData>;
export type ExtractedRecurring = ExtractedEntity<"recurring", RecurringData>;

const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE = String.raw`(?:(\d{1,2})(?:st|nd|rd|th)?\s+${MONTH}|${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?)`;
const NAME = String.raw`\p{L}[\p{L}'-]{0,40}(?:[ \t]+\p{L}[\p{L}'-]{0,40}){0,4}`;
const PARTICLE = /^(?:van|von|de|der|den|da|di|du|del|la|le)$/;

/** The trailing run of capitalised words (particles allowed inside): "Our friend Mia Park" → "Mia Park". */
function personName(raw: string): string | null {
  const words = raw.split(/[ \t]+/);
  let start = words.length;
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i]!;
    if (/^\p{Lu}/u.test(word)) start = i;
    else if (!(PARTICLE.test(word) && i > 0 && start === i + 1)) break;
  }
  while (start < words.length && PARTICLE.test(words[start]!)) start++;
  // Written in lower case ("mia's birthday"): the word right before 's is the name.
  if (start >= words.length) start = words.length - 1;
  const name = words.slice(start).join(" ");
  return name.length > 0 && name.length <= 120 ? name : null;
}
const POSSESSIVE = new RegExp(String.raw`\b(${NAME})'s\s+(birthday|anniversary)(?:\s+is)?(?:\s+on)?[\s:,-]+${DATE}`, "giu");
const GENERAL = new RegExp(String.raw`(?<!'s\s)\b(birthday|anniversary)(?:\s+is)?(?:\s+on)?[\s:,-]+${DATE}`, "giu");
const CALENDAR_TITLE = new RegExp(String.raw`^(?:(${NAME})'s\s+)?(birthday|anniversary)\b`, "iu");
const MAX_DATES = 2_000;
const MAX_RECURRING_TITLES = 5_000;

function monthDay(dayA: string | undefined, monthA: string | undefined, monthB: string | undefined, dayB: string | undefined): { month: number; day: number } | null {
  const monthText = (monthA ?? monthB ?? "").toLowerCase().slice(0, 3);
  const month = MONTHS.indexOf(monthText) + 1;
  const day = Number(dayA ?? dayB);
  if (month < 1 || !Number.isInteger(day) || day < 1 || day > 31) return null;
  if (new Date(Date.UTC(2024, month - 1, day)).getUTCMonth() !== month - 1) return null;
  return { month, day };
}

function evidenceKind(doc: SourceDoc): BrainEvidenceKind {
  if (doc.kind === "calendar") return "calendar";
  if (doc.kind === "email") return doc.direction === "sent" ? "sent_mail" : "received_mail";
  return "note";
}

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();

/** Birthdays and anniversaries from calendar titles ("Mia's birthday") and plain text ("Theo's birthday is on 2 May"). */
export function extractImportantDates(docs: readonly SourceDoc[]): ExtractedImportantDate[] {
  const found = new Map<string, ExtractedImportantDate>();
  // Evidence per stated date ("month-day") for each key. Docs arrive oldest first, so the date the
  // newest doc states wins, and the entity cites only the evidence that states that date.
  const stated = new Map<string, Map<string, ExtractedImportantDate["evidence"]>>();
  const add = (doc: SourceDoc, person: string | null, kindText: string, when: { month: number; day: number }) => {
    const kind = kindText.toLowerCase() as "birthday" | "anniversary";
    const label = person ? `${person}'s ${kind}` : titleCase(kind);
    const key = `important_date:${(person ?? "").toLowerCase()}:${kind}`;
    const existing = found.get(key);
    const evidence = { itemId: doc.itemId, kind: evidenceKind(doc), at: doc.date };
    if (!existing && found.size >= MAX_DATES) return; // bounded: first seen are kept
    const values = stated.get(key) ?? new Map<string, ExtractedImportantDate["evidence"]>();
    stated.set(key, values);
    const value = `${when.month}-${when.day}`;
    const agreeing = values.get(value) ?? [];
    // Bounded: at most 8 pointers per stated date, and the dates one key can state are at most 366.
    if (!agreeing.some((item) => item.itemId === doc.itemId)) values.set(value, [...agreeing, evidence].slice(-BRAIN_ENTITY_EVIDENCE_MAX));
    found.set(key, {
      kind: "important_date", key,
      data: { label: existing?.data.label ?? label, person: existing?.data.person ?? person, kind, month: when.month, day: when.day, year: null },
      evidence: values.get(value)!,
    });
  };
  for (const doc of [...docs].sort((a, b) => a.date.localeCompare(b.date))) {
    if (doc.kind === "calendar") {
      const title = CALENDAR_TITLE.exec(doc.subject.trim());
      const date = new Date(doc.date);
      if (title && !Number.isNaN(date.getTime())) add(doc, title[1] ? personName(title[1]) : null, title[2]!, { month: date.getUTCMonth() + 1, day: date.getUTCDate() });
      continue;
    }
    const text = `${doc.subject}\n${doc.snippet}`;
    for (const match of text.matchAll(POSSESSIVE)) {
      const when = monthDay(match[3], match[4], match[5], match[6]);
      const person = personName(match[1]!);
      if (when && person) add(doc, person, match[2]!, when);
    }
    for (const match of text.matchAll(GENERAL)) {
      const when = monthDay(match[2], match[3], match[4], match[5]);
      if (when) add(doc, null, match[1]!, when);
    }
  }
  return [...found.values()];
}

const WEEK = 7 * 86_400_000;
export const RECURRING_MIN_OCCURRENCES = 3;

/** Weekly calendar events (three or more, a week apart) become recurring candidates with their next time. */
export function extractRecurring(docs: readonly SourceDoc[]): ExtractedRecurring[] {
  const byTitle = new Map<string, SourceDoc[]>();
  for (const doc of docs) {
    if (doc.kind !== "calendar" || CALENDAR_TITLE.test(doc.subject.trim())) continue;
    const title = doc.subject.trim().replace(/\s+/g, " ");
    if (!title || Number.isNaN(Date.parse(doc.date))) continue;
    const key = title.toLowerCase();
    const list = byTitle.get(key);
    if (list) {
      pushNewest(list, doc, 500);
    } else if (byTitle.size < MAX_RECURRING_TITLES) {
      byTitle.set(key, [doc]);
    }
  }
  const found: ExtractedRecurring[] = [];
  for (const [key, list] of [...byTitle].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = newest(list, 500);
    if (sorted.length < RECURRING_MIN_OCCURRENCES) continue;
    const weekly = sorted.slice(1).every((doc, i) => Math.abs(Date.parse(doc.date) - Date.parse(sorted[i]!.date) - WEEK) <= 86_400_000);
    if (!weekly) continue;
    const last = new Date(sorted.at(-1)!.date);
    found.push({
      kind: "recurring",
      key: `recurring:${key}`,
      data: { title: sorted.at(-1)!.subject.trim().slice(0, 200), cadence: "weekly", weekday: last.getUTCDay(), nextAt: new Date(last.getTime() + WEEK).toISOString() },
      evidence: sorted.slice(-BRAIN_ENTITY_EVIDENCE_MAX).map((doc) => ({ itemId: doc.itemId, kind: "calendar" as const, at: doc.date })),
    });
  }
  return found;
}
