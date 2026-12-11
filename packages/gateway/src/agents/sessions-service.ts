import { sql, type Kysely } from "kysely";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import type { NodesService } from "./nodes-service.js";
import { nodeFromRow } from "./spawn-service.js";

/** A deleted session can be restored this long (the UI's 5 s undo, with margin), then it is gone for good. */
export const DELETE_UNDO_MS = 60_000;
const ARCHIVED_PAGE = 50;

export interface SessionsService {
  rename(ownerId: string, nodeId: string, name: string, baseRevision: number): Promise<AgentNode>;
  pin(ownerId: string, nodeId: string, pinned: boolean, baseRevision: number): Promise<AgentNode>;
  /** SES-1: archiving a running agent asks first (`confirmStop`), then stops it. */
  archive(ownerId: string, nodeId: string, confirmStop: boolean): Promise<AgentNode>;
  /** Undoes an archive, or a delete within its window. */
  restore(ownerId: string, nodeId: string): Promise<AgentNode>;
  /** Soft delete; a repeat delete never refreshes the tombstone. */
  remove(ownerId: string, nodeId: string): Promise<void>;
  /** SES-2 ArchivedKindProvider (WS-5): newest archived first, paged. */
  listArchived(ownerId: string, before?: string): Promise<{ nodes: AgentNode[]; nextBefore: string | null }>;
  /** Hard-deletes tombstones past the undo window. */
  sweep(ownerId: string): Promise<number>;
}

export function createSessionsService(options: {
  db: Kysely<AgentsDatabase>;
  nodes: Pick<NodesService, "stop">;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): SessionsService {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] sessions change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  /** One revision-checked write plus its event, in one transaction. */
  async function write(ownerId: string, nodeId: string, baseRevision: number | null, set: Record<string, unknown>, where: (qb: any) => any = (qb) => qb.where("deleted_at", "is", null)): Promise<AgentNode> {
    const row = await db.transaction().execute(async (trx) => {
      let query = trx.updateTable("agent_nodes").set({ ...set, revision: sql<number>`revision + 1` } as never)
        .where("owner_id", "=", ownerId).where("id", "=", nodeId);
      if (baseRevision !== null) query = query.where("revision", "=", baseRevision);
      const updated = await where(query).returningAll().executeTakeFirst();
      if (!updated) {
        const exists = await trx.selectFrom("agent_nodes").select(["revision", "deleted_at"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).executeTakeFirst();
        throw new AgentsError(!exists ? "not_found" : "stale_revision");
      }
      await appendAgentEvent(trx, { ownerId, type: "node.status", subjectKind: "node", subjectId: nodeId, revision: updated.revision, payload: { node: nodeFromRow(updated) }, at: now() });
      return updated;
    });
    changed(ownerId);
    return nodeFromRow(row);
  }

  return {
    rename: (ownerId, nodeId, name, baseRevision) => write(ownerId, nodeId, baseRevision, { display_name: name }),
    pin: (ownerId, nodeId, pinned, baseRevision) => write(ownerId, nodeId, baseRevision, { pinned }),

    async archive(ownerId, nodeId, confirmStop) {
      const row = await db.selectFrom("agent_nodes").select(["state"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).where("deleted_at", "is", null).executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      const running = row.state === "live" || row.state === "starting";
      if (running && !confirmStop) throw new AgentsError("conflict", { needsConfirm: "stop" });
      // Stop outside any transaction (no terminal call inside a lock, LIV-6).
      if (running) await options.nodes.stop(ownerId, nodeId);
      return write(ownerId, nodeId, null, { archived_at: now() });
    },

    restore(ownerId, nodeId) {
      const cutoff = new Date(now().getTime() - DELETE_UNDO_MS);
      return write(ownerId, nodeId, null, { archived_at: null, deleted_at: null },
        (qb) => qb.where((eb: any) => eb.or([eb("deleted_at", "is", null), eb("deleted_at", ">", cutoff)])));
    },

    async remove(ownerId, nodeId) {
      const row = await db.selectFrom("agent_nodes").select(["deleted_at", "state"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      if (row.deleted_at) return;
      if (row.state === "live" || row.state === "starting") throw new AgentsError("conflict", { needsConfirm: "stop" });
      await write(ownerId, nodeId, null, { deleted_at: now() });
    },

    async listArchived(ownerId, before) {
      let query = db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("deleted_at", "is", null).where("archived_at", "is not", null);
      if (before) {
        const at = new Date(before);
        if (Number.isNaN(at.getTime())) throw new AgentsError("invalid_request");
        query = query.where("archived_at", "<", at);
      }
      const rows = await query.orderBy("archived_at", "desc").limit(ARCHIVED_PAGE + 1).execute();
      const page = rows.slice(0, ARCHIVED_PAGE);
      const last = page.at(-1);
      return {
        nodes: page.map(nodeFromRow),
        nextBefore: rows.length > ARCHIVED_PAGE && last?.archived_at ? (last.archived_at instanceof Date ? last.archived_at : new Date(last.archived_at)).toISOString() : null,
      };
    },

    async sweep(ownerId) {
      const cutoff = new Date(now().getTime() - DELETE_UNDO_MS);
      return (await db.deleteFrom("agent_nodes").where("owner_id", "=", ownerId).where("deleted_at", "<", cutoff).returning("id").execute()).length;
    },
  };
}
