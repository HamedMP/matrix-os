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
  return db.transaction().execute(async (trx) => {
    const existing = await sql<{ name: string }>`SELECT lower(name) AS name FROM "brain-people".people`.execute(trx);
    const known = new Set(existing.rows.map((row) => row.name));
    let added = 0;
    for (const chip of people) {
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
