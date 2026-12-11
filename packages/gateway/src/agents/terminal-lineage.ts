import { SpawnHarnessSchema, spawnedNodeId } from "@matrix-os/contracts/agents-orchestration";
import type { Transaction } from "kysely";
import type { TerminalLineageEndpoint } from "../terminal-agent/agents.js";
import type { AgentsDatabase } from "./database.js";

/** Insert the node for one physical terminal. Only the winning insert earns a stream event. */
export function insertTerminalLineageNode(trx: Transaction<AgentsDatabase>, input: {
  ownerId: string;
  computerId: string | null;
  endpoint: TerminalLineageEndpoint;
  at: Date;
  createdBy: "user" | "agent";
  parent?: { id: string; depth: number };
  outliveParent?: boolean;
}) {
  const { ownerId, computerId, endpoint, at, parent, createdBy, outliveParent } = input;
  const harness = SpawnHarnessSchema.safeParse(endpoint.harness);
  return trx.insertInto("agent_nodes").values({
    id: spawnedNodeId(computerId, endpoint.ref, endpoint.incarnation),
    owner_id: ownerId, computer_id: computerId, workspace_id: endpoint.ref.workspaceId, tab_id: endpoint.ref.tabId,
    incarnation: endpoint.incarnation, parent_node_id: parent?.id ?? null,
    space_id: null, name: endpoint.name.slice(0, 64).toWellFormed(), labels: "{}",
    harness: harness.success ? harness.data : null, template: null,
    placement: "tab", focus: false, pin_side: false, lifetime: outliveParent === false ? "end_with_parent" : "outlive",
    keep: true, state: "live", exit_code: null, created_by: createdBy, depth: parent ? parent.depth + 1 : 0,
    agent_status: null, status_message: null, display_name: null, pinned: false, archived_at: null,
    deleted_at: null, revision: 1, last_progress_at: at, created_at: at, finished_at: null,
  }).onConflict((conflict) => conflict.doNothing()).returningAll().executeTakeFirst();
}
