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
  if (!db) throw new Error("Subscriptions storage unavailable");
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
