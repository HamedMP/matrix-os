import { sql, type Transaction } from "kysely";
import type { AgentsEventType } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";

export const AGENT_EVENT_PAYLOAD_MAX_BYTES = 8 * 1024;

export interface AppendAgentEvent {
  ownerId: string;
  type: AgentsEventType;
  subjectKind: "inbox_item" | "approval" | "node" | "space" | "race" | "wait_edge" | "owner" | "decision";
  subjectId: string;
  revision: number;
  payload: unknown;
  /** Commit-side clock; defaults to the database's now(). */
  at?: Date;
  /** Kept outside the JSON payload so an older gateway can still replay it after rollback. */
  inboxNextRepingAt?: Date | null;
  nodeLastReplyAt?: Date | null;
}

/**
 * Appends one stream event. Call it LAST in a writing transaction: it takes the
 * owner's event-sequence advisory lock (always the last lock, spec LIV-6) and
 * holds it to commit, so `seq` order equals commit order and a reader at cursor
 * N never misses an event that commits later with a smaller seq.
 */
export async function appendAgentEvent(trx: Transaction<AgentsDatabase>, event: AppendAgentEvent): Promise<number> {
  const payload = JSON.stringify(event.payload ?? null);
  if (Buffer.byteLength(payload, "utf8") > AGENT_EVENT_PAYLOAD_MAX_BYTES) throw new Error("Agent event payload too large");
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-events:${event.ownerId}`}, 0))`.execute(trx);
  const row = await trx.insertInto("agent_events").values({
    owner_id: event.ownerId,
    type: event.type,
    subject_kind: event.subjectKind,
    subject_id: event.subjectId,
    revision: event.revision,
    payload,
    inbox_next_reping_at: event.inboxNextRepingAt,
    node_last_reply_at: event.nodeLastReplyAt,
    ...(event.at ? { created_at: event.at } : {}),
  }).returning("seq").executeTakeFirstOrThrow();
  return Number(row.seq);
}
