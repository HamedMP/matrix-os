import { sql, type Kysely } from "kysely";
import type { BrainNotedChip } from "@matrix-os/contracts/brain";

/**
 * When the person accepts People in Her onboarding, the People app starts with the people Matrix
 * heard about (name + relation), in place in the app's own table. Idempotent by name (case
 * insensitive): a person already in People is left as is. A People app without a table is skipped;
 * the person notes in ~/brain still exist.
 */
export async function seedPeopleApp(db: Kysely<any>, noted: readonly BrainNotedChip[]): Promise<number> {
  const people = noted.filter((chip) => chip.kind === "person").slice(0, 50);
  if (people.length === 0) return 0;
  const columns = await sql<{ column_name: string }>`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'brain-people' AND table_name = 'people'`.execute(db);
  const present = new Set(columns.rows.map((row) => row.column_name));
  if (!present.has("name")) return 0;
  return inTransaction(db, async (trx) => {
    const names = people.map((chip) => chip.label.toLowerCase());
    const existing = await sql<{ name: string }>`SELECT DISTINCT lower(name) AS name FROM "brain-people".people WHERE lower(name) = ANY(${names}::text[])`.execute(trx);
    const known = new Set(existing.rows.map((row) => row.name));
    let added = 0;
    for (const chip of people) {
      if (!(await claimAppName(trx, "brain-people", chip.label))) continue;
      if (known.has(chip.label.toLowerCase())) continue;
      known.add(chip.label.toLowerCase());
      if (present.has("relation") && chip.detail) {
        await sql`INSERT INTO "brain-people".people (name, relation) VALUES (${chip.label}, ${chip.detail})`.execute(trx);
      } else {
        await sql`INSERT INTO "brain-people".people (name) VALUES (${chip.label})`.execute(trx);
      }
      added++;
    }
    return added;
  });
}

export type AppSlug = "brain-people" | "brain-subscriptions";
type TrackAppRow = (app: AppSlug, appId: string) => Promise<void>;

/** The name as brain_app_links stores it: the key under which Brain put (or found) a row in an app. */
export function appNameKey(name: string): string {
  return name.trim().toLowerCase().slice(0, 200);
}

/** Runs `work` in the caller's transaction, or in a new one. */
function inTransaction<T>(db: Kysely<any>, work: (trx: Kysely<any>) => Promise<T>): Promise<T> {
  return db.isTransaction ? work(db) : db.transaction().execute(work);
}

/**
 * Claims a name for an app (ON CONFLICT on brain_app_links' primary key): true only for the first
 * claimant, so concurrent confirmations add one row, and a row the owner later deleted is not re-added.
 */
async function claimAppName(trx: Kysely<any>, app: AppSlug, name: string): Promise<boolean> {
  const claimed = await sql<{ name_key: string }>`INSERT INTO brain_app_links (app, name_key) VALUES (${app}, ${appNameKey(name)})
    ON CONFLICT (app, name_key) DO NOTHING RETURNING name_key`.execute(trx);
  return claimed.rows.length > 0;
}

async function appColumns(db: Kysely<any>, schema: string, table: string): Promise<Set<string>> {
  const columns = await sql<{ column_name: string }>`SELECT column_name FROM information_schema.columns
    WHERE table_schema = ${schema} AND table_name = ${table}`.execute(db);
  return new Set(columns.rows.map((row) => row.column_name));
}

/**
 * A confirmed subscription appears in the Subscriptions app (A-1), once by name. Runs inside the
 * confirming transaction; without the app's table it does nothing.
 */
export async function addSubscriptionToApp(trx: Kysely<any>, sub: { name: string; amountMinor: number | null; currency: string | null; cadence: string; nextRenewal: string | null; lastUsedAt: string | null }, track?: TrackAppRow): Promise<boolean> {
  const present = await appColumns(trx, "brain-subscriptions", "subscriptions");
  if (!present.has("name") || (track && !present.has("id"))) return false;
  return inTransaction(trx, async (tx) => {
  if (!(await claimAppName(tx, "brain-subscriptions", sub.name))) return false;
  const existing = await sql<{ n: string }>`SELECT count(*) AS n FROM "brain-subscriptions".subscriptions WHERE lower(name) = lower(${sub.name})`.execute(tx);
  if (Number(existing.rows[0]?.n ?? 0) > 0) return false;
  const values: Record<string, unknown> = { name: sub.name };
  if (present.has("amount_minor")) values.amount_minor = sub.amountMinor;
  if (present.has("currency")) values.currency = sub.currency;
  if (present.has("cadence")) values.cadence = sub.cadence;
  if (present.has("renews_on")) values.renews_on = sub.nextRenewal;
  if (present.has("used_on")) values.used_on = sub.lastUsedAt ? sub.lastUsedAt.slice(0, 10) : null;
  const keys = Object.keys(values);
  const inserted = await sql<{ id: string }>`INSERT INTO "brain-subscriptions".subscriptions (${sql.join(keys.map((key) => sql.ref(key)))})
    VALUES (${sql.join(keys.map((key) => sql`${values[key]}`))})${track ? sql` RETURNING id::text AS id` : sql``}`.execute(tx);
  if (track) await track("brain-subscriptions", inserted.rows[0]!.id);
  return true;
  });
}

/** A confirmed person appears in the People app (A-2), once by name; without its table it does nothing. */
export async function addPersonToApp(trx: Kysely<any>, person: { name: string; relation: string | null }, track?: TrackAppRow): Promise<boolean> {
  const present = await appColumns(trx, "brain-people", "people");
  if (!present.has("name") || (track && !present.has("id"))) return false;
  return inTransaction(trx, async (tx) => {
    if (!(await claimAppName(tx, "brain-people", person.name))) return false;
    const existing = await sql<{ n: string }>`SELECT count(*) AS n FROM "brain-people".people WHERE lower(name) = lower(${person.name})`.execute(tx);
    if (Number(existing.rows[0]?.n ?? 0) > 0) return false;
    const values = present.has("relation") && person.relation
      ? sql`(name, relation) VALUES (${person.name}, ${person.relation})`
      : sql`(name) VALUES (${person.name})`;
    const inserted = await sql<{ id: string }>`INSERT INTO "brain-people".people ${values}
      ${track ? sql` RETURNING id::text AS id` : sql``}`.execute(tx);
    if (track) await track("brain-people", inserted.rows[0]!.id);
    return true;
  });
}
