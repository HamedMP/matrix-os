import type { PeopleSnapshot } from "./matrix-os";

/** The app's own Postgres tables through the injected `window.MatrixOS.db` bridge (never fetch/localStorage). */
export type Row = Record<string, unknown>;
const PAGE = 200;
const MAX_ROWS = 2_000;

export function appDb() {
  return window.MatrixOS?.db ?? null;
}

/** Reads every row (bounded at 2,000) in pages. */
export async function findAll(table: string, orderBy?: Record<string, "asc" | "desc">): Promise<Row[]> {
  const db = appDb();
  if (!db) return [];
  const rows: Row[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const page = await db.find(table, { orderBy, limit: PAGE, offset });
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

export const str = (value: unknown): string => (typeof value === "string" ? value : "");
export const num = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
};
export const day = (value: unknown): string | null => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);

export function errorText(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
/** Use the stored values for the write precondition, including nulls the view formats as blanks. */
export function personSnapshot(row: Row): PeopleSnapshot | null {
  const { id, name, relation, last_contact_on, last_contact_channel, rhythm_days, birthday, since, notes } = row;
  if (typeof id !== "string" || typeof name !== "string") return null;
  if (!(rhythm_days === null || (typeof rhythm_days === "number" && Number.isInteger(rhythm_days)))) return null;
  const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string";
  if (!nullableText(relation) || !nullableText(last_contact_on) || !nullableText(last_contact_channel)
    || !nullableText(birthday) || !nullableText(since) || !nullableText(notes)) return null;
  return { id, name, relation, last_contact_on, last_contact_channel, rhythm_days, birthday, since, notes };
}
