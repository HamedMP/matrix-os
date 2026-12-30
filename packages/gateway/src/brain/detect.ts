import type { BrainCaptureTarget, BrainDetection } from "@matrix-os/contracts/brain";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Local, model-free detection for capture (K-2): #tags, dates and people. A person counts only when
 * they are written as `@Name` or `[[Name]]`, or their name matches an existing `People/` note.
 */
export function detectCapture(text: string, today: string, knownPeople: readonly string[]): BrainDetection {
  const tags = [...new Set([...text.matchAll(/(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]{0,63})/gu)].map((m) => m[2]!.toLowerCase()))].slice(0, 20);
  const people = new Set<string>();
  for (const match of text.matchAll(/\[\[([^\]|#\n]{1,120})(?:[|#][^\]\n]*)?\]\]/g)) people.add(match[1]!.trim());
  for (const match of text.matchAll(/(^|\s)@([\p{Lu}][\p{L}'-]{1,40}(?:\s[\p{Lu}][\p{L}'-]{1,40})?)/gu)) people.add(match[2]!);
  const lower = text.toLowerCase();
  for (const name of knownPeople) {
    if (name.length < 2) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
    if (pattern.test(text)) people.add(name);
  }
  const dates: BrainDetection["dates"] = [];
  const push = (match: string, date: string) => { if (dates.length < 10 && !dates.some((d) => d.text === match)) dates.push({ text: match, date }); };
  if (/\btoday\b/.test(lower)) push("today", today);
  if (/\btomorrow\b/.test(lower)) push("tomorrow", addDays(today, 1));
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  for (const match of lower.matchAll(/\b(?:next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)) {
    // The next occurrence after today; "monday" said on a Monday means a week from now.
    const delta = (WEEKDAYS.indexOf(match[1]!) - weekday + 7) % 7 || 7;
    push(match[0], addDays(today, delta));
  }
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const iso = `${match[1]}-${match[2]}-${match[3]}`;
    if (!Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && new Date(`${iso}T00:00:00Z`).toISOString().startsWith(iso)) push(match[0], iso);
  }
  for (const match of lower.matchAll(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/g)) {
    const day = Number(match[1] ?? match[4]);
    const month = MONTHS.indexOf((match[2] ?? match[3])!);
    let year = Number(today.slice(0, 4));
    const candidate = (y: number) => `${y}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (candidate(year) < today) year++;
    const iso = candidate(year);
    if (day >= 1 && day <= 31 && new Date(`${iso}T00:00:00Z`).toISOString().startsWith(iso)) push(match[0], iso);
  }
  const peopleList = [...people].slice(0, 20);
  const known = peopleList.find((name) => knownPeople.some((person) => person.toLowerCase() === name.toLowerCase()));
  const suggestedTarget: BrainCaptureTarget = known ? { kind: "note", path: `People/${knownPeople.find((p) => p.toLowerCase() === known.toLowerCase())}.md` } : { kind: "daily" };
  return { people: peopleList, tags, dates, suggestedTarget };
}
