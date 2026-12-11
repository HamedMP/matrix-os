import type { Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import type { ChatOwner } from "../chat/records.js";

export type SharedBotHostedLaunchObservation = "not_submitted" | "possibly_submitted";

export interface SharedBotHostedLaunchIdentity {
  owner: ChatOwner;
  scopeId: string;
  chatId: string;
  runId: string;
}

/** The trusted gateway changes this marker before it can request a hosted worker. */
export async function recordSharedBotHostedLaunch(
  db: Kysely<ChatDatabase>, identity: SharedBotHostedLaunchIdentity, observation: SharedBotHostedLaunchObservation,
): Promise<void> {
  const previous = observation === "possibly_submitted" ? "not_submitted" : "possibly_submitted";
  const updated = await exactSharedBotRun(db, identity)
    .set({ shared_bot_hosted_launch: observation })
    .where("shared_bot_hosted_launch", "=", previous)
    .where("status", "=", "running")
    .where("started_at", "is not", null)
    .returning("id").executeTakeFirst();
  if (!updated) throw new Error("Shared Bot launch is fenced");
}

/** Prevent a future submission in the same write that proves no submission could have happened. */
export async function preventUnsubmittedSharedBotLaunch(db: Kysely<ChatDatabase>, identity: SharedBotHostedLaunchIdentity): Promise<boolean> {
  return await exactSharedBotRun(db, identity)
    .set({ shared_bot_hosted_launch: "prevented" })
    .where((eb) => eb.or([
      eb("shared_bot_hosted_launch", "in", ["not_submitted", "prevented"]),
      eb.and([eb("started_at", "is", null), eb("shared_bot_hosted_launch", "is", null)]),
    ]))
    .returning("id").executeTakeFirst() !== undefined;
}

function exactSharedBotRun(db: Kysely<ChatDatabase>, identity: SharedBotHostedLaunchIdentity) {
  const { owner, scopeId, chatId, runId } = identity;
  return db.updateTable("chat_runs")
    .where("id", "=", runId).where("chat_id", "=", chatId).where("driver_kind", "=", "matrix_bot")
    .where((eb) => eb.exists(eb.selectFrom("chat_queued_turns as queued")
      .innerJoin("chats as chat", "chat.id", "queued.chat_id")
      .select("queued.id")
      .whereRef("queued.claimed_run_id", "=", "chat_runs.id")
      .whereRef("queued.chat_id", "=", "chat_runs.chat_id")
      .where("queued.collaboration_scope_id", "=", scopeId)
      .where("chat.owner_type", "=", owner.type).where("chat.owner_id", "=", owner.ownerId)));
}
