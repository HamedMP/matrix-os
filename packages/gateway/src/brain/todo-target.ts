import { sql, type Kysely } from "kysely";
import { BrainError } from "./errors.js";

/** Marks a task Brain created from a capture, so a replayed capture never adds it twice. */
const marker = (captureId: string) => `[brain-capture:${captureId}]`;

/**
 * Adds a captured thought to the Todo app's table (spec A-6), in place in the owner database. The
 * first line becomes the title, a locally detected date the due date. Idempotent per capture id.
 * A Todo app that never set up its table answers `unavailable` (open Todo once), never a fake task.
 */
export async function addCaptureTask(db: Kysely<any>, input: { captureId: string; text: string; due: string | null; dailyPath: string }): Promise<void> {
  const columns = await sql<{ column_name: string }>`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'todo' AND table_name = 'tasks'`.execute(db);
  const present = new Set(columns.rows.map((row) => row.column_name));
  if (!present.has("title") || !present.has("notes")) throw new BrainError("unavailable");
  const [first = "", ...rest] = input.text.trim().split(/\r?\n/);
  const title = first.slice(0, 200);
  const notes = [rest.join("\n").trim(), `From Brain capture in ${input.dailyPath} ${marker(input.captureId)}`].filter(Boolean).join("\n\n");
  await db.transaction().execute(async (trx) => {
    const existing = await sql<{ n: string }>`SELECT count(*) AS n FROM todo.tasks WHERE notes LIKE ${`%${marker(input.captureId)}%`}`.execute(trx);
    if (Number(existing.rows[0]?.n ?? 0) > 0) return;
    const values: Record<string, unknown> = { title, notes };
    if (present.has("status")) values.status = "open";
    if (present.has("priority")) values.priority = "0";
    if (present.has("due") && input.due) values.due = `${input.due}T09:00:00.000Z`;
    const keys = Object.keys(values);
    await sql`INSERT INTO todo.tasks (${sql.join(keys.map((key) => sql.ref(key)))}) VALUES (${sql.join(keys.map((key) => sql`${values[key]}`))})`.execute(trx);
  });
}
