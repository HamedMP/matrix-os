import { randomUUID } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import { BroadcastRequestSchema, type Broadcast, type BroadcastRecipient, type BroadcastRequest } from "@matrix-os/contracts/agents-orchestration";
import type { AgentBroadcastRecipientsTable, AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import type { NodesService } from "./nodes-service.js";

type RecipientRow = Selectable<AgentBroadcastRecipientsTable>;

export interface BroadcastService {
  /** BRD-1: idempotent on clientRequestId; a retry sends only to pending and failed recipients. */
  send(ownerId: string, input: BroadcastRequest): Promise<Broadcast>;
  /** A deliberate Send again for uncertain or failed recipients. */
  sendAgain(ownerId: string, broadcastId: string, nodeIds: readonly string[]): Promise<Broadcast>;
  get(ownerId: string, broadcastId: string): Promise<Broadcast>;
}

function failureOf(error: unknown): NonNullable<BroadcastRecipient["failure"]> {
  if (error instanceof AgentsError) return error.code === "not_found" ? "not_found" : error.code === "conflict" ? "not_live" : "send_failed";
  return "send_failed";
}

export function createBroadcastService(options: {
  db: Kysely<AgentsDatabase>;
  nodes: NodesService;
  now?: () => Date;
}): BroadcastService {
  const { db, nodes } = options;
  const now = options.now ?? (() => new Date());

  async function load(ownerId: string, broadcastId: string): Promise<Broadcast> {
    const row = await db.selectFrom("agent_broadcasts").selectAll().where("owner_id", "=", ownerId).where("id", "=", broadcastId).executeTakeFirst();
    if (!row) throw new AgentsError("not_found");
    const recipients = await db.selectFrom("agent_broadcast_recipients").selectAll().where("broadcast_id", "=", broadcastId).orderBy("position").execute();
    const list: BroadcastRecipient[] = recipients.map((r) => ({ nodeId: r.node_id, name: r.name, state: r.state as BroadcastRecipient["state"], failure: (r.failure as BroadcastRecipient["failure"]) ?? null }));
    const count = (state: BroadcastRecipient["state"]) => list.filter((r) => r.state === state).length;
    return {
      id: row.id, recipients: list, createdAt: (row.created_at as Date).toISOString(),
      counts: { total: list.length, delivered: count("delivered"), failed: count("failed"), uncertain: count("uncertain"), pending: count("pending") + count("sending") },
    };
  }

  async function setState(broadcastId: string, nodeId: string, state: BroadcastRecipient["state"], failure: BroadcastRecipient["failure"], from?: readonly string[]): Promise<boolean> {
    let update = db.updateTable("agent_broadcast_recipients").set({ state, failure, updated_at: now() })
      .where("broadcast_id", "=", broadcastId).where("node_id", "=", nodeId);
    if (from) update = update.where("state", "in", [...from]);
    const rows = await update.returning("node_id").execute();
    return rows.length > 0;
  }

  /** `sending` is committed before the send, so a crash leaves a trace instead of a silent resend. */
  async function deliver(ownerId: string, broadcastId: string, text: string, recipients: readonly RecipientRow[]): Promise<void> {
    for (const recipient of recipients) {
      if (!(await setState(broadcastId, recipient.node_id, "sending", null, ["pending", "failed"]))) continue;
      try {
        await nodes.send(ownerId, recipient.node_id, text, { name: "you", tabId: "owner" });
        await setState(broadcastId, recipient.node_id, "delivered", null);
      } catch (error: unknown) {
        const failure = failureOf(error);
        if (failure === "send_failed") console.warn("[agents] broadcast send failed:", error instanceof Error ? error.name : "unknown_error");
        await setState(broadcastId, recipient.node_id, "failed", failure);
      }
    }
  }

  return {
    async send(ownerId, raw) {
      const input = BroadcastRequestSchema.parse(raw);
      const at = now();
      const names = new Map((await db.selectFrom("agent_nodes").select(["id", "name", "display_name"]).where("owner_id", "=", ownerId)
        .where("id", "in", input.nodeIds).where("deleted_at", "is", null).execute()).map((row) => [row.id, row.display_name ?? row.name]));
      const broadcastId = await db.transaction().execute(async (trx) => {
        const id = randomUUID();
        await trx.insertInto("agent_broadcasts").values({ id, owner_id: ownerId, client_request_id: input.clientRequestId, text: input.text, created_at: at })
          .onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).execute();
        const current = await trx.selectFrom("agent_broadcasts").select(["id"]).where("owner_id", "=", ownerId)
          .where("client_request_id", "=", input.clientRequestId).executeTakeFirstOrThrow();
        if (current.id === id) {
          await trx.insertInto("agent_broadcast_recipients").values(input.nodeIds.map((nodeId, position) => ({
            broadcast_id: id, position, node_id: nodeId, name: (names.get(nodeId) ?? "agent").slice(0, 64),
            state: names.has(nodeId) ? "pending" : "failed", failure: names.has(nodeId) ? null : "not_found", updated_at: at,
          }))).execute();
        } else {
          // A retry: anything still `sending` was interrupted mid-send and may have arrived.
          await trx.updateTable("agent_broadcast_recipients").set({ state: "uncertain", updated_at: at })
            .where("broadcast_id", "=", current.id).where("state", "=", "sending").execute();
        }
        return current.id;
      });
      const row = await db.selectFrom("agent_broadcasts").select(["text"]).where("id", "=", broadcastId).executeTakeFirstOrThrow();
      const due = await db.selectFrom("agent_broadcast_recipients").selectAll().where("broadcast_id", "=", broadcastId)
        .where("state", "in", ["pending", "failed"]).where((eb) => eb.or([eb("failure", "is", null), eb("failure", "!=", "not_found")])).orderBy("position").execute();
      await deliver(ownerId, broadcastId, row.text, due);
      return load(ownerId, broadcastId);
    },

    async sendAgain(ownerId, broadcastId, nodeIds) {
      const broadcast = await db.selectFrom("agent_broadcasts").select(["text"]).where("owner_id", "=", ownerId).where("id", "=", broadcastId).executeTakeFirst();
      if (!broadcast) throw new AgentsError("not_found");
      const chosen = await db.selectFrom("agent_broadcast_recipients").selectAll().where("broadcast_id", "=", broadcastId)
        .where("node_id", "in", [...nodeIds]).where("state", "in", ["uncertain", "failed"]).orderBy("position").execute();
      for (const recipient of chosen) await setState(broadcastId, recipient.node_id, "pending", null, ["uncertain", "failed"]);
      await deliver(ownerId, broadcastId, broadcast.text, chosen);
      return load(ownerId, broadcastId);
    },

    get: load,
  };
}
