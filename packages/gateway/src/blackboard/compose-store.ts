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

export class ComposeTurnStore {
  constructor(private readonly db: Kysely<BlackboardDatabase>) {}

  async insert(input: { id: string; ownerId: string; viewId: string | null; prompt: string; model: string }): Promise<void> {
    await this.db.insertInto("blackboard_compose_turn").values({
      id: input.id, owner_id: input.ownerId, view_id: input.viewId,
      prompt: input.prompt.slice(0, MAX_PROMPT), model: input.model.slice(0, 200), status: "running",
    }).execute();
  }

  async finish(id: string, input: { status: Exclude<ComposeTurnStatus, "running">; errorCode?: string; viewId?: string; tokens?: number }): Promise<void> {
    await this.db.updateTable("blackboard_compose_turn")
      .set({
        status: input.status,
        error_code: input.errorCode ?? null,
        ...(input.viewId ? { view_id: input.viewId } : {}),
        ...(input.tokens ? { tokens: sql`tokens + ${Math.max(0, Math.floor(input.tokens))}` } : {}),
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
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
