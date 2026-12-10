import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { AgentNode, LabelSendOutcome, SpaceNote } from "@matrix-os/contracts/agents-orchestration";
import type { TerminalNodeReport } from "../terminal-agent/events.js";
import type { AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { terminalAgentsError } from "./terminal-errors.js";
import { AgentsError } from "./errors.js";
import { nodeFromRow, type TabRef } from "./spawn-service.js";

/** MSG-3: per space, 500 notes of at most 2 KiB; the oldest go, with a marker count. */
export const NOTES_MAX_PER_SPACE = 500;
export const NOTE_MAX_BYTES = 2 * 1024;
/** MSG-1: `send --label` reaches at most 20 children. */
export const LABEL_SEND_MAX = 20;
const LIST_MAX = 1_000;
const FINISHED_VISIBLE_MS = 24 * 3_600_000;

export interface NodeTabFacts {
  ref: TabRef;
  state: "live" | "finished";
  exitCode?: number | null;
  agentStatus?: string;
  statusMessage?: string;
  report?: TerminalNodeReport;
}

export interface NodesService {
  /** Live nodes and those finished in the last day, newest first (Running, child strips). */
  list(ownerId: string, includeLastReplyAt?: boolean): Promise<AgentNode[]>;
  /** A terminal fact arrived: keep the tab's node fresh (LIV-1) and tell every surface. */
  track(ownerId: string, facts: NodeTabFacts): Promise<void>;
  removed(ownerId: string, ref: TabRef): Promise<void>;
  /** MSG-1: text into a node's pane, wrapped in the sender envelope. */
  send(ownerId: string, nodeId: string, text: string, from: { name: string; tabId: string }): Promise<void>;
  /** MSG-1: every child of `parent` carrying all `labels`, at most 20, with an outcome each. */
  sendToLabelled(ownerId: string, parent: TabRef, labels: Record<string, string>, text: string): Promise<LabelSendOutcome[]>;
  stop(ownerId: string, nodeId: string): Promise<void>;
  /** LIV-2 Nudge: ask a stalled agent for its status, in the envelope from Matrix. */
  nudge(ref: TabRef): Promise<void>;
  /** LIV-2 Interrupt: the terminal's interrupt key. */
  interrupt(ref: TabRef): Promise<void>;
  notes(ownerId: string, nodeId: string): Promise<{ notes: SpaceNote[]; olderEvicted: number }>;
  appendNote(ownerId: string, nodeId: string, author: string, text: string): Promise<SpaceNote>;
}

export function createNodesService(options: {
  db: Kysely<AgentsDatabase>;
  sendText: (ref: TabRef, text: string) => Promise<void>;
  terminate: (ref: TabRef, expectedIncarnation?: string) => Promise<void>;
  interrupt?: (ref: TabRef) => Promise<void>;
  envelope: (from: { tabId: string; name: string }, text: string) => string;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): NodesService {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] nodes change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  async function load(ownerId: string, nodeId: string) {
    const row = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("id", "=", nodeId)
      .where("deleted_at", "is", null).executeTakeFirst();
    if (!row) throw new AgentsError("not_found");
    return row;
  }

  /** Notes belong to the node's space, or to its root when it has none. */
  async function scopeOf(ownerId: string, nodeId: string): Promise<string> {
    let row = await load(ownerId, nodeId);
    if (row.space_id) return `space:${row.space_id}`;
    for (let hops = 0; row.parent_node_id && hops < 5; hops += 1) {
      const parent = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("id", "=", row.parent_node_id).executeTakeFirst();
      if (!parent) break;
      if (parent.space_id) return `space:${parent.space_id}`;
      row = parent;
    }
    return `root:${row.id}`;
  }

  return {
    async list(ownerId, includeLastReplyAt) {
      const cutoff = new Date(now().getTime() - FINISHED_VISIBLE_MS);
      const rows = await db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("deleted_at", "is", null)
        .where("archived_at", "is", null)
        .where((eb) => eb.or([eb("state", "in", ["starting", "live"]), eb("last_progress_at", ">", cutoff)]))
        .orderBy("created_at", "desc").limit(LIST_MAX).execute();
      return rows.map((row) => ({ ...nodeFromRow(row), ...(includeLastReplyAt ? { lastReplyAt: row.last_reply_at?.toISOString() ?? null } : {}) }));
    },

    async track(ownerId, facts) {
      const at = now();
      const finished = facts.state === "finished";
      const status = finished ? null : (facts.agentStatus ?? null);
      const reportAt = facts.report?.reportedAt;
      const replyTime = (finished || (status && status !== "working")) && reportAt ? Date.parse(reportAt) : NaN;
      const lastReplyAt = Number.isFinite(replyTime) ? new Date(replyTime) : null;
      const message = facts.statusMessage ? facts.statusMessage.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 180) : null;
      const row = await db.transaction().execute(async (trx) => {
        let write = trx.updateTable("agent_nodes").set({
          agent_status: status, status_message: message, last_progress_at: at, last_reply_at: lastReplyAt,
          ...(finished ? { state: "finished", exit_code: facts.exitCode ?? null, finished_at: at } : {}),
          revision: sql<number>`revision + 1`,
        }).where("owner_id", "=", ownerId).where("workspace_id", "=", facts.ref.workspaceId).where("tab_id", "=", facts.ref.tabId)
          .where("deleted_at", "is", null).where("state", "in", ["starting", "live"])
          // Only real changes: the same status again writes nothing.
          .where(sql<boolean>`(agent_status, status_message, state, last_reply_at)
            IS DISTINCT FROM (${status}, ${message}, ${finished ? "finished" : "live"}, ${lastReplyAt}::timestamptz)`);
        if (facts.report) write = write.where("incarnation", "=", facts.report.incarnation);
        const updated = await write.returningAll().executeTakeFirst();
        if (!updated) return null;
        await appendAgentEvent(trx, {
          ownerId, type: finished ? "node.finished" : "node.status", subjectKind: "node", subjectId: updated.id, revision: updated.revision,
          payload: { node: nodeFromRow(updated) }, nodeLastReplyAt: updated.last_reply_at, at,
        });
        return updated;
      });
      if (row) changed(ownerId);
    },

    async removed(ownerId, ref) {
      const rows = await db.transaction().execute(async (trx) => {
        const updated = await trx.updateTable("agent_nodes").set({ state: "removed", finished_at: now(), revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("workspace_id", "=", ref.workspaceId).where("tab_id", "=", ref.tabId)
          .where("state", "in", ["starting", "live", "finished"]).where("deleted_at", "is", null).returningAll().execute();
        for (const row of updated) {
          await appendAgentEvent(trx, { ownerId, type: "node.removed", subjectKind: "node", subjectId: row.id, revision: row.revision, payload: { node: nodeFromRow(row) }, at: now() });
        }
        return updated;
      });
      if (rows.length > 0) changed(ownerId);
    },

    async send(ownerId, nodeId, text, from) {
      const row = await load(ownerId, nodeId);
      if (row.state !== "live" && row.state !== "starting") throw new AgentsError("conflict");
      await options.sendText({ workspaceId: row.workspace_id, tabId: row.tab_id }, options.envelope(from, text));
    },

    async sendToLabelled(ownerId, parent, labels, text) {
      const parentRow = await db.selectFrom("agent_nodes").select(["id", "name", "tab_id"]).where("owner_id", "=", ownerId)
        .where("workspace_id", "=", parent.workspaceId).where("tab_id", "=", parent.tabId).where("deleted_at", "is", null)
        .orderBy("created_at", "desc").executeTakeFirst();
      if (!parentRow) return [];
      let children = db.selectFrom("agent_nodes").selectAll().where("owner_id", "=", ownerId).where("parent_node_id", "=", parentRow.id)
        .where("deleted_at", "is", null).where("state", "in", ["starting", "live"]);
      for (const [key, value] of Object.entries(labels)) children = children.where(sql<boolean>`labels ->> ${key} = ${value}`);
      const rows = await children.orderBy("created_at", "asc").limit(LABEL_SEND_MAX).execute();
      const outcomes: LabelSendOutcome[] = [];
      for (const row of rows) {
        try {
          await options.sendText({ workspaceId: row.workspace_id, tabId: row.tab_id }, options.envelope({ tabId: parentRow.tab_id, name: parentRow.name }, text));
          outcomes.push({ nodeId: row.id, name: row.name, outcome: "delivered" });
        } catch (error: unknown) {
          const code = (error as { code?: unknown }).code;
          outcomes.push({ nodeId: row.id, name: row.name, outcome: code === "blocked" ? "blocked" : "failed" });
        }
      }
      return outcomes;
    },

    async stop(ownerId, nodeId) {
      const row = await load(ownerId, nodeId);
      if (row.state !== "live" && row.state !== "starting") return;
      try {
        await options.terminate({ workspaceId: row.workspace_id, tabId: row.tab_id }, row.incarnation);
      } catch (error) {
        throw terminalAgentsError(error);
      }
    },

    async nudge(ref) {
      await options.sendText(ref, options.envelope({ tabId: "matrix", name: "watchdog" }, "No progress for a while. Reply with your status, or say what you are waiting for."));
    },

    async interrupt(ref) {
      if (!options.interrupt) throw new AgentsError("unavailable");
      await options.interrupt(ref);
    },

    async notes(ownerId, nodeId) {
      const scope = await scopeOf(ownerId, nodeId);
      const rows = await db.selectFrom("agent_space_notes").selectAll().where("owner_id", "=", ownerId).where("scope", "=", scope)
        .orderBy("created_at", "asc").orderBy("id", "asc").limit(NOTES_MAX_PER_SPACE).execute();
      const marker = await db.selectFrom("agent_note_scopes").select("evicted").where("owner_id", "=", ownerId).where("scope", "=", scope).executeTakeFirst();
      return {
        notes: rows.map((row) => ({ id: row.id, author: row.author, text: row.text, createdAt: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString() })),
        olderEvicted: marker?.evicted ?? 0,
      };
    },

    async appendNote(ownerId, nodeId, author, text) {
      if (Buffer.byteLength(text, "utf8") > NOTE_MAX_BYTES) throw new AgentsError("payload_too_large");
      const scope = await scopeOf(ownerId, nodeId);
      const at = now();
      const note = await db.transaction().execute(async (trx) => {
        // Serialise appends per scope, so the cap and the eviction count stay exact.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-notes:${ownerId}:${scope}`}, 0))`.execute(trx);
        const id = randomUUID();
        await trx.insertInto("agent_space_notes").values({ id, owner_id: ownerId, scope, author: author.slice(0, 80), text, created_at: at }).execute();
        const count = await trx.selectFrom("agent_space_notes").select(sql<string>`count(*)`.as("n")).where("owner_id", "=", ownerId).where("scope", "=", scope).executeTakeFirstOrThrow();
        const excess = Number(count.n) - NOTES_MAX_PER_SPACE;
        if (excess > 0) {
          const victims = await trx.selectFrom("agent_space_notes").select("id").where("owner_id", "=", ownerId).where("scope", "=", scope)
            .orderBy("created_at", "asc").orderBy("id", "asc").limit(excess).execute();
          await trx.deleteFrom("agent_space_notes").where("id", "in", victims.map((victim) => victim.id)).execute();
          await trx.insertInto("agent_note_scopes").values({ owner_id: ownerId, scope, evicted: victims.length })
            .onConflict((conflict) => conflict.columns(["owner_id", "scope"]).doUpdateSet({ evicted: sql`agent_note_scopes.evicted + ${victims.length}` })).execute();
        }
        const result: SpaceNote = { id, author: author.slice(0, 80), text, createdAt: at.toISOString() };
        await appendAgentEvent(trx, { ownerId, type: "space.notes.appended", subjectKind: "node", subjectId: nodeId, revision: 0, payload: { scope, note: { ...result, text: result.text.slice(0, 2_048) } }, at });
        return result;
      });
      changed(ownerId);
      return note;
    },
  };
}
