/** People (personal CRM), pure logic. Dates are `YYYY-MM-DD`; birthday is `MM-DD`. */

export interface Person {
  id: string;
  name: string;
  relation: string;
  lastContactOn: string | null;
  lastContactChannel: string;
  rhythmDays: number | null;
  birthday: string;
  since: string;
  notes: string;
}

const DAY_MS = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export function todayLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Overdue: more than 1.25 x the rhythm has passed since the last contact. No rhythm or no contact: never overdue. */
export function isOverdue(person: Pick<Person, "rhythmDays" | "lastContactOn">, today: string): boolean {
  if (!person.rhythmDays || !person.lastContactOn) return false;
  return daysBetween(person.lastContactOn, today) > 1.25 * person.rhythmDays;
}

export function overdueBy(person: Pick<Person, "rhythmDays" | "lastContactOn">, today: string): number {
  if (!person.rhythmDays || !person.lastContactOn) return 0;
  return daysBetween(person.lastContactOn, today) - person.rhythmDays;
}

export function rhythmLabel(days: number | null): string {
  if (!days) return "When it comes up";
  const named: Record<number, string> = { 1: "Daily", 7: "Weekly", 14: "Every 2 weeks", 30: "Monthly", 90: "Every 3 months", 365: "Yearly" };
  return named[days] ?? `Every ${days} days`;
}

export function lastContactLabel(day: string | null, today: string): string {
  if (!day) return "—";
  const days = daysBetween(day, today);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

/** Up to three people to reach out to, most overdue first. */
export function nudges(people: readonly Person[], today: string): Person[] {
  return people.filter((person) => isOverdue(person, today))
    .sort((a, b) => overdueBy(b, today) - overdueBy(a, today))
    .slice(0, 3);
}

/** The explicit "Merge" action: keeps the first person's values and fills blanks from the second. */
export function mergePeople(keep: Person, other: Person): Person {
  const pick = <K extends keyof Person>(key: K): Person[K] => (keep[key] === "" || keep[key] === null ? other[key] : keep[key]);
  const notes = [keep.notes, other.notes].map((note) => note.trim()).filter(Boolean).join("\n");
  const lastContact = [keep.lastContactOn, other.lastContactOn].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  return {
    ...keep, relation: pick("relation"), birthday: pick("birthday"), since: pick("since"), rhythmDays: pick("rhythmDays"),
    lastContactOn: lastContact, lastContactChannel: lastContact === keep.lastContactOn ? keep.lastContactChannel : other.lastContactChannel, notes,
  };
}

export function initials(name: string): string {
  const words = name.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words.at(-1)![0] : "")).toUpperCase();
}
