import { randomUUID } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import type { Handoff } from "@matrix-os/contracts/agents-orchestration";
import type { AgentHandoffsTable, AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import { appendAgentEvent } from "./events.js";
import type { InboxService } from "./inbox-service.js";
import type { NodesService } from "./nodes-service.js";
import type { SpawnService, TabRef } from "./spawn-service.js";

type Row = Selectable<AgentHandoffsTable>;

const MAX_UNRECORDED_DELIVERIES = 1_024;

export interface HandoffsService {
  /** ORC-2: the agent in `fromTab` hands its work to `toNodeId`. Idempotent on clientRequestId. */
  handoff(ownerId: string, fromTab: TabRef, input: { toNodeId: string; note: string; clientRequestId: string }): Promise<Handoff>;
}

function fromRow(row: Row): Handoff {
  return {
    id: row.id, delivered: row.delivered, createdAt: (row.created_at as Date).toISOString(),
    from: { nodeId: row.from_node_id, name: row.from_name, computerId: row.computer_id },
    to: { nodeId: row.to_node_id, name: row.to_name, computerId: row.computer_id },
  };
}

export function createHandoffsService(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  nodes: NodesService;
  spawn: SpawnService;
  computerId: string | null;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): HandoffsService {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  // Keep the terminal outcome through transient receipt write failures. After process loss
  // or eviction, the durable claim still prevents a resend and the outcome stays pending.
  const unrecordedDeliveries = new Map<string, boolean>();

  function rememberDelivery(id: string, delivered: boolean): void {
    unrecordedDeliveries.delete(id);
    unrecordedDeliveries.set(id, delivered);
    if (unrecordedDeliveries.size > MAX_UNRECORDED_DELIVERIES) {
      const oldest = unrecordedDeliveries.keys().next();
      if (!oldest.done) unrecordedDeliveries.delete(oldest.value);
    }
  }

  async function recordDelivery(row: Row, delivered: boolean): Promise<Row> {
    return await db.updateTable("agent_handoffs").set({ delivered })
      .where("owner_id", "=", row.owner_id).where("id", "=", row.id).where("delivered", "is", null)
      .returningAll().executeTakeFirst() ?? await db.selectFrom("agent_handoffs").selectAll()
      .where("owner_id", "=", row.owner_id).where("id", "=", row.id).where("delivered", "is not", null)
      .executeTakeFirstOrThrow();
  }

  async function acknowledge(row: Row): Promise<Handoff> {
    if (row.delivered === null) {
      const knownDelivery = unrecordedDeliveries.get(row.id);
      if (knownDelivery === undefined) return fromRow(row);
      rememberDelivery(row.id, knownDelivery);
      row = await recordDelivery(row, knownDelivery);
    }
    unrecordedDeliveries.delete(row.id);
    if (row.receipt_preview === null) return fromRow(row);
    const preview = row.delivered ? row.receipt_preview : `Not delivered: ${row.to_name} is not running`;
    const fresh = await db.transaction().execute(async (trx) => {
      const claimed = await trx.updateTable("agent_handoffs").set({ receipt_preview: null })
        .where("owner_id", "=", row.owner_id).where("id", "=", row.id)
        .where("receipt_preview", "is not", null).returning("id").executeTakeFirst();
      if (!claimed) return false;
      await options.inbox.upsertIn(trx, row.owner_id, {
        source: "handoff", sourceRef: row.id, kind: "info", title: `${row.from_name} handed off to ${row.to_name}`.slice(0, 80),
        preview, computerId: row.computer_id, target: { kind: "node", nodeId: row.to_node_id },
        actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
      });
      await appendAgentEvent(trx, { ownerId: row.owner_id, type: "handoff", subjectKind: "node", subjectId: row.to_node_id,
        revision: 1, payload: { handoffId: row.id, fromNodeId: row.from_node_id, toNodeId: row.to_node_id }, at: row.created_at as Date });
      return true;
    });
    if (fresh) options.onChange?.(row.owner_id);
    return fromRow(row);
  }

  return {
    async handoff(ownerId, fromTab, input) {
      const receipt = db.selectFrom("agent_handoffs").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId);
      const existing = await receipt.executeTakeFirst();
      if (existing) return acknowledge(existing);
      // The caller's own pane is the sender: a pane cannot hand off as another agent.
      const from = await options.spawn.forTab(ownerId, fromTab);
      if (!from) throw new AgentsError("forbidden");
      if (from.id === input.toNodeId) throw new AgentsError("invalid_request");
      const to = await options.spawn.get(ownerId, input.toNodeId);
      const at = now();
      const id = randomUUID();
      // Commit the claim before writing to the terminal. An unknown outcome is pending.
      const claimed = await db.insertInto("agent_handoffs").values({
        id, owner_id: ownerId, client_request_id: input.clientRequestId, from_node_id: from.id, from_name: from.name.slice(0, 64),
        to_node_id: to.id, to_name: to.name.slice(0, 64), computer_id: options.computerId, delivered: null,
        receipt_preview: input.note.slice(0, 180), created_at: at,
      }).onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).returningAll().executeTakeFirst();
      if (!claimed) return acknowledge(await receipt.executeTakeFirstOrThrow());

      let delivered = false;
      try {
        await options.nodes.send(ownerId, to.id, `Handoff from ${from.name}: ${input.note}`, { name: from.name, tabId: from.tabId });
        delivered = true;
      } catch (error: unknown) {
        if (!(error instanceof AgentsError)) console.warn("[agents] handoff delivery failed:", error instanceof Error ? error.name : "unknown_error");
      }
      // Save delivery ahead of the inbox acknowledgement, which can be retried independently.
      const row = await recordDelivery(claimed, delivered).catch((error: unknown) => {
        rememberDelivery(claimed.id, delivered);
        console.warn("[agents] retrying handoff delivery receipt:", error instanceof Error ? error.name : "unknown_error");
        return recordDelivery(claimed, delivered);
      });
      return acknowledge(row);
    },
  };
}
