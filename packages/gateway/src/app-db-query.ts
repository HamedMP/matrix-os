import { isDeepStrictEqual } from "node:util";
import { sql } from "kysely";
import {
  AcceptChoreSwapResultSchema, MergePeopleResultSchema, UpdateBirthdayGiftIdeasResultSchema,
  type AcceptChoreSwapInput, type AcceptChoreSwapResult, type ChoreAssignmentSnapshot,
  type MergePeopleInput, type MergePeopleResult, type PeopleMergeSnapshot,
  type UpdateBirthdayGiftIdeasInput, type UpdateBirthdayGiftIdeasResult,
} from "@matrix-os/contracts/app-data";
import type { AppDb } from "./app-db.js";
import { parseSafeName, type FilterOp, type FilterValue } from "./app-db-types.js";

export type { FilterOp, FilterValue };

function qualifiedTable(schema: string, table: string): string {
  return `"${schema}"."${table}"`;
}

async function writeValueSerializer(
  db: AppDb,
  schema: string,
  table: string,
  rows: Record<string, unknown>[],
): Promise<(column: string, value: unknown) => unknown> {
  if (!rows.some((row) => Object.values(row).some(Array.isArray))) {
    return (_column, value) => value;
  }
  // node-postgres encodes JS arrays as SQL arrays. Only JSON destinations need
  // explicit JSON text; genuine SQL-array columns must retain driver handling.
  // Read current metadata per statement rather than caching across app migrations.
  const result = await db.raw(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2 AND data_type IN ('json', 'jsonb')`,
    [schema, table],
  );
  const jsonColumns = new Set(result.rows.map((row) => String(row.column_name)));
  return (column, value) => jsonColumns.has(column) && Array.isArray(value)
    ? JSON.stringify(value)
    : value;
}

export interface FindOptions {
  filter?: Record<string, FilterValue>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  offset?: number;
}

export interface QueryEngine {
  find(schema: string, table: string, opts?: FindOptions): Promise<Record<string, unknown>[]>;
  findOne(schema: string, table: string, id: string): Promise<Record<string, unknown> | null>;
  insert(schema: string, table: string, data: Record<string, unknown>): Promise<{ id: string }>;
  bulkInsert(
    schema: string,
    table: string,
    rows: Array<Record<string, unknown>>,
  ): Promise<{ ids: string[] }>;
  update(schema: string, table: string, id: string, data: Record<string, unknown>): Promise<void>;
  compareAndSwap(schema: string, table: string, id: string, expectedPayload: Record<string, unknown>, data: Record<string, unknown>): Promise<{ ok: boolean }>;
  bulkUpdate(
    schema: string,
    table: string,
    updates: Array<{ id: string; data: Record<string, unknown> }>,
  ): Promise<void>;
  mergePeople(input: MergePeopleInput): Promise<MergePeopleResult>;
  acceptChoreSwap(input: AcceptChoreSwapInput): Promise<AcceptChoreSwapResult>;
  declineChoreSwap(id: string): Promise<boolean>;
  updateBirthdayGiftIdeas(input: UpdateBirthdayGiftIdeasInput): Promise<UpdateBirthdayGiftIdeasResult>;
  delete(schema: string, table: string, id: string): Promise<void>;
  count(schema: string, table: string, filter?: Record<string, FilterValue>): Promise<number>;
}

interface WhereClause {
  sql: string;
  params: unknown[];
}

function buildWhere(filter: Record<string, FilterValue>, startIdx: number): WhereClause {
  const clauses: string[] = [];
  const params: unknown[] = [];
  let idx = startIdx;

  for (const [col, val] of Object.entries(filter)) {
    parseSafeName(col, "column");
    const quotedCol = `"${col}"`;

    if (val === null) {
      clauses.push(`${quotedCol} IS NULL`);
    } else if (typeof val !== "object") {
      clauses.push(`${quotedCol} = $${idx}`);
      params.push(val);
      idx++;
    } else {
      const ops = val as FilterOp;
      if ("$eq" in ops) { clauses.push(`${quotedCol} = $${idx}`); params.push(ops.$eq); idx++; }
      if ("$ne" in ops) { clauses.push(`${quotedCol} != $${idx}`); params.push(ops.$ne); idx++; }
      if ("$lt" in ops) { clauses.push(`${quotedCol} < $${idx}`); params.push(ops.$lt); idx++; }
      if ("$lte" in ops) { clauses.push(`${quotedCol} <= $${idx}`); params.push(ops.$lte); idx++; }
      if ("$gt" in ops) { clauses.push(`${quotedCol} > $${idx}`); params.push(ops.$gt); idx++; }
      if ("$gte" in ops) { clauses.push(`${quotedCol} >= $${idx}`); params.push(ops.$gte); idx++; }
      if ("$in" in ops && Array.isArray(ops.$in)) {
        if (ops.$in.length === 0) {
          clauses.push("FALSE");
        } else {
          const placeholders = ops.$in.map(() => `$${idx++}`).join(", ");
          clauses.push(`${quotedCol} IN (${placeholders})`);
          params.push(...ops.$in);
        }
      }
      if ("$like" in ops) { clauses.push(`${quotedCol} LIKE $${idx}`); params.push(ops.$like); idx++; }
      if ("$ilike" in ops) { clauses.push(`${quotedCol} ILIKE $${idx}`); params.push(ops.$ilike); idx++; }
    }
  }

  return { sql: clauses.join(" AND "), params };
}

const PEOPLE_COLUMNS = sql`id, name, relation, last_contact_on, last_contact_channel, rhythm_days, birthday, since, notes`;
const STALE_PERSONAL_WRITE = { ok: false, reason: "stale" } as const;
const MAX_MERGED_NOTES_LENGTH = 4_000;

function mergePeople(db: AppDb, input: MergePeopleInput): Promise<MergePeopleResult> {
  if (input.keep.id === input.duplicate.id) return Promise.resolve(STALE_PERSONAL_WRITE);
  return db.transaction(async (trx) => {
    const locked = await sql<PeopleMergeSnapshot>`
      SELECT ${PEOPLE_COLUMNS} FROM "brain-people".people
      WHERE id IN (${input.keep.id}, ${input.duplicate.id}) ORDER BY id FOR UPDATE
    `.execute(trx);
    const keep = locked.rows.find(({ id }) => id === input.keep.id);
    const duplicate = locked.rows.find(({ id }) => id === input.duplicate.id);
    if (!keep || !duplicate || !isDeepStrictEqual(keep, input.keep) || !isDeepStrictEqual(duplicate, input.duplicate)) {
      return STALE_PERSONAL_WRITE;
    }

    const notes = [keep.notes, duplicate.notes].filter(Boolean).join("\n");
    if (notes.length > MAX_MERGED_NOTES_LENGTH) return { ok: false, reason: "notes_too_long" };
    const contact = (duplicate.last_contact_on ?? "") > (keep.last_contact_on ?? "") ? duplicate : keep;
    const updated = await sql<PeopleMergeSnapshot>`
      UPDATE "brain-people".people SET relation = ${keep.relation?.trim() ? keep.relation : duplicate.relation},
        birthday = ${keep.birthday?.trim() ? keep.birthday : duplicate.birthday},
        since = ${keep.since?.trim() ? keep.since : duplicate.since},
        rhythm_days = ${keep.rhythm_days && keep.rhythm_days > 0 ? keep.rhythm_days : duplicate.rhythm_days},
        last_contact_on = ${contact.last_contact_on}, last_contact_channel = ${contact.last_contact_channel},
        notes = ${notes}, updated_at = now()
      WHERE id = ${keep.id} RETURNING ${PEOPLE_COLUMNS}
    `.execute(trx);
    const removed = await sql<{ id: string }>`
      DELETE FROM "brain-people".people WHERE id = ${duplicate.id} RETURNING id
    `.execute(trx);
    return MergePeopleResultSchema.parse({ ok: true, person: updated.rows[0], removedId: removed.rows[0]?.id });
  });
}

function acceptChoreSwap(db: AppDb, input: AcceptChoreSwapInput): Promise<AcceptChoreSwapResult> {
  const { swapId, chore, withChore } = input;
  if (chore.id === withChore.id) return Promise.resolve(STALE_PERSONAL_WRITE);
  return db.transaction(async (trx) => {
    const { rows: [swap] } = await sql<{ chore_id: string; with_chore_id: string; status: string }>`
      SELECT chore_id, with_chore_id, status FROM "chores".swaps WHERE id = ${swapId} FOR UPDATE
    `.execute(trx);
    if (!swap || swap.chore_id !== chore.id || swap.with_chore_id !== withChore.id) return STALE_PERSONAL_WRITE;
    if (swap.status === "accepted") return { ok: true, outcome: "already_accepted", swapId };
    if (swap.status !== "requested") return STALE_PERSONAL_WRITE;

    const locked = await sql<ChoreAssignmentSnapshot>`
      SELECT id, assignee FROM "chores".chores WHERE id IN (${chore.id}, ${withChore.id}) ORDER BY id FOR UPDATE
    `.execute(trx);
    if (!isDeepStrictEqual(locked.rows.find(({ id }) => id === chore.id), chore)
      || !isDeepStrictEqual(locked.rows.find(({ id }) => id === withChore.id), withChore)) {
      return STALE_PERSONAL_WRITE;
    }
    const updated = await sql<ChoreAssignmentSnapshot>`
      UPDATE "chores".chores
      SET assignee = CASE WHEN id = ${chore.id} THEN ${withChore.assignee}::text ELSE ${chore.assignee}::text END,
        updated_at = now()
      WHERE id IN (${chore.id}, ${withChore.id}) RETURNING id, assignee
    `.execute(trx);
    const accepted = await sql<{ status: string }>`
      UPDATE "chores".swaps SET status = 'accepted', updated_at = now()
      WHERE id = ${swapId} AND status = 'requested' RETURNING status
    `.execute(trx);
    const first = updated.rows.find(({ id }) => id === chore.id);
    const second = updated.rows.find(({ id }) => id === withChore.id);
    if (!first || !second || first.assignee !== withChore.assignee || second.assignee !== chore.assignee
      || accepted.rows[0]?.status !== "accepted") throw new Error("Chores swap write did not apply");
    return AcceptChoreSwapResultSchema.parse({ ok: true, outcome: "accepted", swapId, assignments: [first, second] });
  });
}

export function createQueryEngine(db: AppDb): QueryEngine {
  return {
    mergePeople: (input) => mergePeople(db, input),
    acceptChoreSwap: (input) => acceptChoreSwap(db, input),
    async updateBirthdayGiftIdeas({ dateId, expected, next }) {
      // Lock the snapshot and classify a missing row in the same statement as the guarded write.
      const { rows: [result] } = await db.raw(`
        WITH target AS MATERIALIZED (
          SELECT id, gift_ideas FROM "birthdays".dates WHERE id = $1 FOR UPDATE
        ), saved AS (
          UPDATE "birthdays".dates AS dates
          SET gift_ideas = $2::jsonb, updated_at = now()
          FROM target WHERE dates.id = target.id AND COALESCE(target.gift_ideas, 'null'::jsonb) = $3::jsonb
          RETURNING dates.gift_ideas
        )
        SELECT gift_ideas, 'saved' AS outcome FROM saved
        UNION ALL
        SELECT NULL::jsonb, CASE WHEN EXISTS (SELECT 1 FROM target) THEN 'stale' ELSE 'missing' END
        WHERE NOT EXISTS (SELECT 1 FROM saved)`, [dateId, JSON.stringify(next), JSON.stringify(expected)]);
      return UpdateBirthdayGiftIdeasResultSchema.parse(result?.outcome === "saved"
        ? { ok: true, giftIdeas: result.gift_ideas }
        : { ok: false, reason: result?.outcome });
    },
    async declineChoreSwap(id) {
      const { rows } = await db.raw(
        `UPDATE "chores".swaps SET status = 'declined', updated_at = now() WHERE id = $1 AND status = 'requested' RETURNING id`,
        [id],
      );
      return rows.length === 1;
    },
    async find(schema, table, opts) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      const qt = qualifiedTable(schema, table);

      let q = `SELECT * FROM ${qt}`;
      let params: unknown[] = [];

      if (opts?.filter && Object.keys(opts.filter).length > 0) {
        const where = buildWhere(opts.filter, 1);
        q += ` WHERE ${where.sql}`;
        params = where.params;
      }

      if (opts?.orderBy) {
        const parts = Object.entries(opts.orderBy).map(([col, dir]) => {
          parseSafeName(col, "column");
          return `"${col}" ${dir === "desc" ? "DESC" : "ASC"}`;
        });
        q += ` ORDER BY ${parts.join(", ")}`;
      }

      if (opts?.limit != null) {
        const n = parseInt(String(opts.limit), 10);
        if (!isNaN(n)) q += ` LIMIT ${Math.max(1, Math.min(n, 10000))}`;
      }
      if (opts?.offset != null) {
        const n = parseInt(String(opts.offset), 10);
        if (!isNaN(n)) q += ` OFFSET ${Math.max(0, n)}`;
      }

      const result = await db.raw(q, params);
      return result.rows;
    },

    async findOne(schema, table, id) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      const result = await db.raw(
        `SELECT * FROM ${qualifiedTable(schema, table)} WHERE id = $1`,
        [id],
      );
      return (result.rows[0] as Record<string, unknown>) ?? null;
    },

    async insert(schema, table, data) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      const cols = Object.keys(data).filter((c) => {
        parseSafeName(c, "column");
        return true;
      });
      if (cols.length === 0) throw new Error("insert: data must have at least one column");
      const serialize = await writeValueSerializer(db, schema, table, [data]);
      const vals = cols.map((c) => serialize(c, data[c]));
      const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
      const colNames = cols.map((c) => `"${c}"`).join(", ");

      const result = await db.raw(
        `INSERT INTO ${qualifiedTable(schema, table)} (${colNames}) VALUES (${placeholders}) RETURNING id`,
        vals,
      );
      return { id: (result.rows[0] as any).id };
    },

    async bulkInsert(schema, table, rows) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      if (rows.length === 0) return { ids: [] };
      if (rows.length > 200) throw new Error("bulkInsert: too many rows");

      const cols = Object.keys(rows[0]);
      for (const col of cols) parseSafeName(col, "column");
      if (cols.length === 0) throw new Error("bulkInsert: data must have at least one column");
      if (rows.length * cols.length > 65_535) {
        throw new Error("bulkInsert: too many bind parameters");
      }
      const columnSignature = [...cols].sort().join("\0");
      const params: unknown[] = [];
      const valueGroups = rows.map((row) => {
        if ([...Object.keys(row)].sort().join("\0") !== columnSignature) {
          throw new Error("bulkInsert: every row must have the same columns");
        }
        const placeholders = cols.map((col) => {
          if (row[col] === undefined) {
            throw new Error(`bulkInsert: value for column "${col}" must not be undefined`);
          }
          params.push(row[col]);
          return `$${params.length}`;
        });
        return `(${placeholders.join(", ")})`;
      });
      const colNames = cols.map((col) => `"${col}"`).join(", ");
      const serialize = await writeValueSerializer(db, schema, table, rows);
      for (let i = 0; i < params.length; i++) {
        params[i] = serialize(cols[i % cols.length], params[i]);
      }
      const result = await db.raw(
        `INSERT INTO ${qualifiedTable(schema, table)} (${colNames})
         VALUES ${valueGroups.join(", ")}
         ON CONFLICT DO NOTHING
         RETURNING id`,
        params,
      );
      return { ids: result.rows.map((row) => String(row.id)) };
    },

    async update(schema, table, id, data) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      const cols = Object.keys(data).filter((c) => {
        parseSafeName(c, "column");
        return true;
      });
      if (cols.length === 0) throw new Error("update: data must have at least one column");
      const sets = cols.map((c, i) => `"${c}" = $${i + 1}`).join(", ");
      const serialize = await writeValueSerializer(db, schema, table, [data]);
      const vals = [...cols.map((c) => serialize(c, data[c])), id];

      await db.raw(
        `UPDATE ${qualifiedTable(schema, table)} SET ${sets}, updated_at = now() WHERE id = $${vals.length}`,
        vals,
      );
    },

    async compareAndSwap(schema, table, id, expectedPayload, data) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      const cols = Object.keys(data);
      for (const col of cols) parseSafeName(col, "column");
      if (cols.length === 0) throw new Error("compareAndSwap: data must have at least one column");
      const sets = cols.map((col, index) => `"${col}" = $${index + 1}`).join(", ");
      const serialize = await writeValueSerializer(db, schema, table, [data]);
      const values = [...cols.map((col) => serialize(col, data[col])), id, JSON.stringify(expectedPayload)];
      // The snapshot predicate is part of the write, so competing edits cannot
      // both succeed even under PostgreSQL READ COMMITTED isolation.
      const result = await db.raw(
        `UPDATE ${qualifiedTable(schema, table)} SET ${sets}, updated_at = now() WHERE id = $${cols.length + 1} AND payload = $${cols.length + 2}::jsonb RETURNING id`,
        values,
      );
      return { ok: result.rows.length > 0 };
    },

    async bulkUpdate(schema, table, updates) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      if (updates.length === 0) return;
      // Parameter count scales with row count and changed column count
      // (up to 2 * rows * columns + rows), so keep this cap conservative.
      if (updates.length > 200) throw new Error("bulkUpdate: too many rows");
      const seenIds = new Set<string>();
      for (const update of updates) {
        if (typeof update.id !== "string" || update.id.length === 0) {
          throw new Error("bulkUpdate: id is required");
        }
        if (seenIds.has(update.id)) {
          throw new Error("bulkUpdate: duplicate id");
        }
        seenIds.add(update.id);
      }

      const cols = Array.from(new Set(updates.flatMap((update) => Object.keys(update.data))));
      for (const col of cols) {
        parseSafeName(col, "column");
      }
      if (cols.length === 0) throw new Error("bulkUpdate: data must have at least one column");
      for (const update of updates) {
        for (const col of Object.keys(update.data)) {
          if (update.data[col] === undefined) {
            throw new Error(`bulkUpdate: value for column "${col}" in id "${update.id}" must not be undefined`);
          }
        }
      }

      const serialize = await writeValueSerializer(db, schema, table, updates.map((update) => update.data));
      const params: unknown[] = [];
      const setClauses = cols.map((col) => {
        const cases: string[] = [];
        for (const update of updates) {
          if (Object.prototype.hasOwnProperty.call(update.data, col)) {
            params.push(update.id, serialize(col, update.data[col]));
            cases.push(`WHEN $${params.length - 1} THEN $${params.length}`);
          }
        }
        return `"${col}" = CASE "id"::text ${cases.join(" ")} ELSE "${col}" END`;
      });
      const whereIds = updates.map((update) => {
        params.push(update.id);
        return `$${params.length}`;
      });

      await db.raw(
        `UPDATE ${qualifiedTable(schema, table)}
         SET ${setClauses.join(", ")}, updated_at = now()
         WHERE "id"::text IN (${whereIds.join(", ")})`,
        params,
      );
    },

    async delete(schema, table, id) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      await db.raw(`DELETE FROM ${qualifiedTable(schema, table)} WHERE id = $1`, [id]);
    },

    async count(schema, table, filter) {
      parseSafeName(schema, "schema");
      parseSafeName(table, "table");
      let q = `SELECT count(*)::int as count FROM ${qualifiedTable(schema, table)}`;
      let params: unknown[] = [];

      if (filter && Object.keys(filter).length > 0) {
        const where = buildWhere(filter, 1);
        q += ` WHERE ${where.sql}`;
        params = where.params;
      }

      const result = await db.raw(q, params);
      return (result.rows[0] as any).count;
    },
  };
}
