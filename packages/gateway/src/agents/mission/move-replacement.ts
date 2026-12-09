import { sql, type Kysely } from "kysely";
import { MoveTargetSchema } from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import type { MissionDatabase } from "./database.js";
import { handoffExcerpt, type RedactHandoffText } from "./handoff-text.js";

/** Internal WS-1 launch receipt. Only the server-side launcher may supply the observed node and member.
 * The WS-1 first-turn adapter uses moveId as its idempotency key and receives only the committed summary.
 */
export async function checkpointMoveReplacement(
  deps: { db: Kysely<MissionDatabase>; redactHandoffText: RedactHandoffText },
  ownerId: string,
  moveId: string,
  observed: { nodeId: string; poolMemberId: string },
  fullSource: string,
): Promise<{ moveId: string; nodeId: string; summary: string }> {
  return deps.db.transaction().execute(async (trx) => {
    const move = await trx.selectFrom("mission_moves").selectAll()
      .where("owner_id", "=", ownerId).where("id", "=", moveId).forUpdate().executeTakeFirst();
    if (!move) throw new AgentsError("not_found");
    const target = MoveTargetSchema.parse(move.to_target);
    if (observed.poolMemberId !== target.accountId || observed.nodeId === move.node_id) throw new AgentsError("conflict");
    const replay = move.state === "verifying" && move.new_node_id === observed.nodeId && move.handoff_summary !== null;
    if (!replay && (move.state !== "starting" || move.new_node_id !== null)) throw new AgentsError("conflict");
    const rows = await trx.selectFrom("agent_nodes").select(["id", "state", "computer_id", "workspace_id", "harness", "pool_member_id"])
      .where("owner_id", "=", ownerId).where("id", "in", [move.node_id, observed.nodeId])
      .where("deleted_at", "is", null).orderBy("id").forUpdate().execute();
    const old = rows.find((row) => row.id === move.node_id);
    const replacement = rows.find((row) => row.id === observed.nodeId);
    if (!old || !replacement || old.computer_id !== replacement.computer_id || old.workspace_id !== replacement.workspace_id
        || replacement.harness !== target.harness || !["live", "starting"].includes(replacement.state)
        || (replacement.pool_member_id !== null && replacement.pool_member_id !== observed.poolMemberId)) throw new AgentsError("conflict");
    if (replay && move.handoff_summary !== null) return { moveId, nodeId: observed.nodeId, summary: move.handoff_summary };
    const prior = await trx.selectFrom("mission_moves").select("id")
      .where("owner_id", "=", ownerId).where("new_node_id", "=", observed.nodeId).executeTakeFirst();
    if (prior) throw new AgentsError("conflict");
    const summary = handoffExcerpt(fullSource, deps.redactHandoffText, 8192);
    await trx.updateTable("agent_nodes").set({ pool_member_id: observed.poolMemberId })
      .where("owner_id", "=", ownerId).where("id", "=", observed.nodeId).execute();
    await trx.updateTable("mission_moves").set({ new_node_id: observed.nodeId, state: "verifying", handoff_summary: summary,
      summary_bytes: Buffer.byteLength(summary), revision: sql`revision + 1` }).where("owner_id", "=", ownerId).where("id", "=", moveId).execute();
    return { moveId, nodeId: observed.nodeId, summary };
  });
}
