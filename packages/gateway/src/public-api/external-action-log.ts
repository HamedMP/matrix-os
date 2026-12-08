import { sql, type Kysely } from "kysely";
import type { ExternalAction } from "@matrix-os/contracts/public-api";

export const EXTERNAL_ACTION_RETENTION_DAYS = 90;
export const EXTERNAL_ACTION_MAX_ROWS = 100_000;
export const EXTERNAL_ACTION_PAGE = 50;

export interface ExternalActionInput {
  tokenId: string;
  tokenName: string;
  viewId?: string;
  operation: string;
  targetSummary: string;
  computer: string;
}

/**
 * Every call an outside token makes, denied ones included (spec 2773 K5).
 * A mutation is recorded `pending` first, then settled; a row a crash left
 * pending becomes `unknown` after 2 minutes. Owner DB, pool never closed here.
 */
export class ExternalActionLog {
  constructor(private readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS external_action_log (
        id BIGSERIAL PRIMARY KEY,
        token_id TEXT NOT NULL,
        token_name TEXT NOT NULL,
        view_id TEXT,
        operation TEXT NOT NULL,
        target_summary TEXT NOT NULL CHECK (char_length(target_summary) <= 200),
        computer TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('ok', 'denied', 'error', 'pending', 'unknown')),
        error_code TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_external_action_log_token ON external_action_log (token_id, at DESC)`.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_external_action_log_at ON external_action_log (at DESC)`.execute(this.db);
  }

  async record(input: ExternalActionInput, result: "pending" | "denied" | "ok" | "error", errorCode: string | null = null): Promise<string> {
    const rows = await sql<{ id: string }>`
      INSERT INTO external_action_log (token_id, token_name, view_id, operation, target_summary, computer, result, error_code)
      VALUES (${input.tokenId}, ${input.tokenName.slice(0, 80)}, ${input.viewId ?? null}, ${input.operation.slice(0, 128)},
        ${input.targetSummary.slice(0, 200)}, ${input.computer.slice(0, 32)}, ${result}, ${errorCode})
      RETURNING id
    `.execute(this.db);
    return String(rows.rows[0]!.id);
  }

  async settle(id: string, result: "ok" | "error", errorCode: string | null): Promise<void> {
    await sql`UPDATE external_action_log SET result = ${result}, error_code = ${errorCode} WHERE id = ${id} AND result = 'pending'`.execute(this.db);
  }

  /** Newest first, 50 a page; `before` is the id of the last row seen. */
  async page(options: { tokenId?: string; before?: string } = {}): Promise<ExternalAction[]> {
    const rows = await sql<{ id: string; token_id: string; token_name: string; operation: string; target_summary: string; computer: string; result: ExternalAction["result"]; error_code: string | null; at: Date | string }>`
      SELECT * FROM external_action_log
      WHERE (${options.tokenId ?? null}::text IS NULL OR token_id = ${options.tokenId ?? null})
        AND (${options.before ?? null}::bigint IS NULL OR id < ${options.before ?? null}::bigint)
      ORDER BY id DESC LIMIT ${EXTERNAL_ACTION_PAGE}
    `.execute(this.db);
    return rows.rows.map((row) => ({
      id: String(row.id), at: (row.at instanceof Date ? row.at : new Date(row.at)).toISOString(), tokenId: row.token_id, tokenName: row.token_name,
      operation: row.operation, targetSummary: row.target_summary, computer: row.computer, result: row.result, errorCode: row.error_code,
    }));
  }

  /** Marks crash leftovers unknown and prunes to 90 days and 100k rows. */
  async sweep(): Promise<void> {
    await sql`UPDATE external_action_log SET result = 'unknown' WHERE result = 'pending' AND at < now() - interval '2 minutes'`.execute(this.db);
    await sql`DELETE FROM external_action_log WHERE at < now() - make_interval(days => ${EXTERNAL_ACTION_RETENTION_DAYS})`.execute(this.db);
    await sql`
      DELETE FROM external_action_log WHERE id <= (
        SELECT id FROM external_action_log ORDER BY id DESC OFFSET ${EXTERNAL_ACTION_MAX_ROWS} LIMIT 1
      )
    `.execute(this.db);
  }
}
