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
  return {
    async handoff(ownerId, fromTab, input) {
      const receipt = db.selectFrom("agent_handoffs").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId);
      const existing = await receipt.executeTakeFirst();
      if (existing) return fromRow(existing);
      // The caller's own pane is the sender: a pane cannot hand off as another agent.
      const from = await options.spawn.forTab(ownerId, fromTab);
      if (!from) throw new AgentsError("forbidden");
      if (from.id === input.toNodeId) throw new AgentsError("invalid_request");
      const to = await options.spawn.get(ownerId, input.toNodeId);
      const at = now();
      const id = randomUUID();
      // Commit the claim before writing to the terminal. An unconfirmed send must never be retried.
      const claimed = await db.insertInto("agent_handoffs").values({
        id, owner_id: ownerId, client_request_id: input.clientRequestId, from_node_id: from.id, from_name: from.name.slice(0, 64),
        to_node_id: to.id, to_name: to.name.slice(0, 64), computer_id: options.computerId, delivered: false, created_at: at,
      }).onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).returning("id").executeTakeFirst();
      if (!claimed) return fromRow(await receipt.executeTakeFirstOrThrow());

      let delivered = false;
      try {
        await options.nodes.send(ownerId, to.id, `Handoff from ${from.name}: ${input.note}`, { name: from.name, tabId: from.tabId });
        delivered = true;
      } catch (error: unknown) {
        if (!(error instanceof AgentsError)) console.warn("[agents] handoff delivery failed:", error instanceof Error ? error.name : "unknown_error");
      }
      const row = await db.transaction().execute(async (trx) => {
        const updated = await trx.updateTable("agent_handoffs").set({ delivered }).where("owner_id", "=", ownerId)
          .where("id", "=", id).returningAll().executeTakeFirstOrThrow();
        await options.inbox.upsertIn(trx, ownerId, {
          source: "handoff", sourceRef: id, kind: "info", title: `${from.name} handed off to ${to.name}`.slice(0, 80),
          preview: (delivered ? input.note : `Not delivered: ${to.name} is not running`).slice(0, 180), computerId: options.computerId,
          target: { kind: "node", nodeId: to.id }, actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
        });
        await appendAgentEvent(trx, { ownerId, type: "handoff", subjectKind: "node", subjectId: to.id, revision: 1, payload: { handoffId: id, fromNodeId: from.id, toNodeId: to.id }, at });
        return updated;
      });
      options.onChange?.(ownerId);
      return fromRow(row);
    },
  };
}
