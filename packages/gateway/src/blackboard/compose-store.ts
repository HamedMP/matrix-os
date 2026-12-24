/**
 * Compose turn rows in owner Postgres (spec 2797 → Tables). The in-memory turn
 * registry is the live truth; these rows are history and cost reporting. A row
 * still `running` or `waiting` after a restart belonged to a turn that died
 * with the process, so startup marks it `failed`: no partial revision exists,
 * because a commit is one transaction.
 */
import { sql, type Kysely } from "kysely";
import type { BlackboardComposeTurnTable, BlackboardDatabase } from "./tables.js";

export type ComposeTurnStatus = BlackboardComposeTurnTable["status"];
const MAX_PROMPT = 8_000;
const MAX_OUTCOME = 4_000;
export const MAX_HISTORY = 50;

/** One compose turn as the owner's history shows it. */
export interface ComposeHistoryEntry {
  id: string;
  viewId: string | null;
  prompt: string;
  outcome: string | null;
  status: ComposeTurnStatus;
  at: string;
}

export class ComposeTurnStore {
  constructor(private readonly db: Kysely<BlackboardDatabase>) {}

  async insert(input: { id: string; ownerId: string; viewId: string | null; prompt: string; model: string }): Promise<void> {
    await this.db.insertInto("blackboard_compose_turn").values({
      id: input.id, owner_id: input.ownerId, view_id: input.viewId,
      prompt: input.prompt.slice(0, MAX_PROMPT), model: input.model.slice(0, 200), status: "running",
    }).execute();
  }

  async finish(id: string, input: { status: Exclude<ComposeTurnStatus, "running">; errorCode?: string; viewId?: string; tokens?: number; outcome?: string }): Promise<void> {
    await this.db.updateTable("blackboard_compose_turn")
      .set({
        status: input.status,
        error_code: input.errorCode ?? null,
        ...(input.outcome !== undefined ? { outcome: input.outcome.slice(0, MAX_OUTCOME) } : {}),
        ...(input.viewId ? { view_id: input.viewId } : {}),
        ...(input.tokens ? { tokens: sql`tokens + ${Math.max(0, Math.floor(input.tokens))}` } : {}),
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
  }

  /** The owner's latest turns, newest first; on one view when `viewId` is given. */
  async recent(ownerId: string, options: { viewId?: string; limit: number }): Promise<ComposeHistoryEntry[]> {
    let query = this.db.selectFrom("blackboard_compose_turn")
      .select(["id", "view_id", "prompt", "outcome", "status", "created_at"])
      .where("owner_id", "=", ownerId);
    if (options.viewId) query = query.where("view_id", "=", options.viewId);
    const rows = await query.orderBy("created_at", "desc").orderBy("id", "desc").limit(Math.min(Math.max(1, options.limit), MAX_HISTORY)).execute();
    return rows.map((row) => ({
      id: row.id, viewId: row.view_id, prompt: row.prompt, outcome: row.outcome, status: row.status,
      at: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString(),
    }));
  }

  async resume(id: string): Promise<void> {
    await this.db.updateTable("blackboard_compose_turn").set({ status: "running", updated_at: sql`now()` }).where("id", "=", id).where("status", "=", "waiting").execute();
  }

  /** Startup step 3: turns left running or waiting by a previous process are failed. */
  async failOrphans(): Promise<number> {
    const rows = await this.db.updateTable("blackboard_compose_turn")
      .set({ status: "failed", error_code: "restarted", updated_at: sql`now()` })
      .where("status", "in", ["running", "waiting"])
      .returning("id")
      .execute();
    return rows.length;
  }
}
