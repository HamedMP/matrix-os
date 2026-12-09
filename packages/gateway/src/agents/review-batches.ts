import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  REVIEW_BATCH_MAX_COMMENTS,
  type ReviewBatch, type ReviewCommentInput,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentReviewCommentsTable, AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import type { NodesService } from "./nodes-service.js";
import type { SpawnService, TabRef } from "./spawn-service.js";

type CommentRow = Selectable<AgentReviewCommentsTable>;
/** Text typed into an agent's pane; comment bodies are shortened to fit. */
const NOTE_MAX = 7_500;

export interface ReviewBatchesService {
  create(ownerId: string, input: { title: string; clientRequestId: string }): Promise<ReviewBatch>;
  /** At most 100 comments per batch, in one transaction. */
  add(ownerId: string, batchId: string, comments: readonly ReviewCommentInput[]): Promise<ReviewBatch>;
  /** Types the batch into each agent's pane; each gets an outcome. */
  send(ownerId: string, batchId: string, nodeIds: readonly string[]): Promise<ReviewBatch>;
  /** The agent in `tab` marks a comment addressed in `commit`; only an agent the batch was sent to. */
  markAddressed(ownerId: string, commentId: string, tab: TabRef, commit: string): Promise<ReviewBatch>;
  get(ownerId: string, batchId: string): Promise<ReviewBatch>;
}

function location(comment: Pick<CommentRow, "path" | "line" | "end_line">): string {
  if (comment.line === null) return comment.path;
  return comment.end_line && comment.end_line !== comment.line ? `${comment.path}:${comment.line}-${comment.end_line}` : `${comment.path}:${comment.line}`;
}

export function createReviewBatchesService(options: {
  db: Kysely<AgentsDatabase>;
  nodes: NodesService;
  spawn: SpawnService;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): ReviewBatchesService {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  async function load(ownerId: string, batchId: string): Promise<ReviewBatch> {
    const batch = await db.selectFrom("agent_review_batches").selectAll().where("owner_id", "=", ownerId).where("id", "=", batchId).executeTakeFirst();
    if (!batch) throw new AgentsError("not_found");
    const [comments, recipients] = await Promise.all([
      db.selectFrom("agent_review_comments").selectAll().where("batch_id", "=", batchId).orderBy("position").execute(),
      db.selectFrom("agent_review_recipients").selectAll().where("batch_id", "=", batchId).orderBy("name").execute(),
    ]);
    return {
      id: batch.id, title: batch.title, state: batch.state as ReviewBatch["state"], revision: batch.revision,
      comments: comments.map((c) => ({
        id: c.id, kind: c.kind as "diff" | "markdown", path: c.path, line: c.line, endLine: c.end_line, body: c.body,
        addressedBy: c.addressed_node_id ? { nodeId: c.addressed_node_id, name: c.addressed_name ?? "agent" } : null,
        addressedCommit: c.addressed_commit, addressedAt: c.addressed_at ? (c.addressed_at as Date).toISOString() : null,
      })),
      recipients: recipients.map((r) => ({ nodeId: r.node_id, name: r.name, state: r.state as "delivered" | "failed" })),
      counts: { total: comments.length, addressed: comments.filter((c) => c.addressed_commit !== null).length },
    };
  }

  function note(title: string, batchId: string, comments: readonly CommentRow[]): string {
    const lines = [`Review "${title}" (${comments.length} comments, batch ${batchId}). Fix each, then mark it addressed with its id and your commit.`];
    for (const comment of comments) {
      const room = Math.max(40, Math.floor((NOTE_MAX - lines.join("\n").length) / Math.max(1, comments.length)));
      const body = comment.body.length > room ? `${comment.body.slice(0, room - 1)}…` : comment.body;
      lines.push(`- [${comment.id}] ${location(comment)}: ${body}`);
    }
    return lines.join("\n").slice(0, NOTE_MAX);
  }

  return {
    async create(ownerId, input) {
      const id = randomUUID();
      await db.insertInto("agent_review_batches").values({ id, owner_id: ownerId, client_request_id: input.clientRequestId, title: input.title, state: "draft", revision: 1, created_at: now() })
        .onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).execute();
      const row = await db.selectFrom("agent_review_batches").select(["id"]).where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId).executeTakeFirstOrThrow();
      return load(ownerId, row.id);
    },

    async add(ownerId, batchId, comments) {
      await db.transaction().execute(async (trx) => {
        // Row lock: concurrent adds cannot both pass the cap.
        const batch = await trx.selectFrom("agent_review_batches").select(["id"]).where("owner_id", "=", ownerId).where("id", "=", batchId).forUpdate().executeTakeFirst();
        if (!batch) throw new AgentsError("not_found");
        const existing = await trx.selectFrom("agent_review_comments").select(sql<string>`count(*)`.as("n")).where("batch_id", "=", batchId).executeTakeFirstOrThrow();
        const count = Number(existing.n);
        if (count + comments.length > REVIEW_BATCH_MAX_COMMENTS) throw new AgentsError("conflict");
        await trx.insertInto("agent_review_comments").values(comments.map((comment, index) => ({
          id: randomUUID(), batch_id: batchId, position: count + index, kind: comment.kind, path: comment.path,
          line: comment.line ?? null, end_line: comment.endLine ?? null, body: comment.body,
          addressed_node_id: null, addressed_name: null, addressed_commit: null, addressed_at: null,
        }))).execute();
        await trx.updateTable("agent_review_batches").set({ revision: sql<number>`revision + 1` }).where("id", "=", batchId).execute();
      });
      options.onChange?.(ownerId);
      return load(ownerId, batchId);
    },

    async send(ownerId, batchId, nodeIds) {
      const batch = await db.selectFrom("agent_review_batches").selectAll().where("owner_id", "=", ownerId).where("id", "=", batchId).executeTakeFirst();
      if (!batch) throw new AgentsError("not_found");
      const comments = await db.selectFrom("agent_review_comments").selectAll().where("batch_id", "=", batchId).orderBy("position").execute();
      if (comments.length === 0) throw new AgentsError("conflict");
      const text = note(batch.title, batchId, comments);
      for (const nodeId of nodeIds) {
        let name = "agent";
        let state: "delivered" | "failed" = "failed";
        try {
          name = (await options.spawn.get(ownerId, nodeId)).name;
          await options.nodes.send(ownerId, nodeId, text, { name: "you", tabId: "owner" });
          state = "delivered";
        } catch (error: unknown) {
          if (!(error instanceof AgentsError)) console.warn("[agents] review send failed:", error instanceof Error ? error.name : "unknown_error");
        }
        await db.insertInto("agent_review_recipients").values({ batch_id: batchId, node_id: nodeId, name: name.slice(0, 64), state })
          .onConflict((conflict) => conflict.columns(["batch_id", "node_id"]).doUpdateSet({ state, name: name.slice(0, 64) })).execute();
      }
      await db.updateTable("agent_review_batches").set({ state: "sent", revision: sql<number>`revision + 1` }).where("id", "=", batchId).execute();
      options.onChange?.(ownerId);
      return load(ownerId, batchId);
    },

    async markAddressed(ownerId, commentId, tab, commit) {
      const node = await options.spawn.forTab(ownerId, tab);
      if (!node) throw new AgentsError("forbidden");
      const comment = await db.selectFrom("agent_review_comments as c").innerJoin("agent_review_batches as b", "b.id", "c.batch_id")
        .select(["c.batch_id", "c.addressed_node_id", "c.addressed_commit"]).where("c.id", "=", commentId).where("b.owner_id", "=", ownerId).executeTakeFirst();
      if (!comment) throw new AgentsError("not_found");
      // The agent's own principal: only an agent this batch was sent to marks its comments.
      const recipient = await db.selectFrom("agent_review_recipients").select(["node_id"]).where("batch_id", "=", comment.batch_id).where("node_id", "=", node.id).where("state", "=", "delivered").executeTakeFirst();
      if (!recipient) throw new AgentsError("forbidden");
      if (comment.addressed_node_id && (comment.addressed_node_id !== node.id || comment.addressed_commit !== commit)) throw new AgentsError("conflict");
      if (!comment.addressed_node_id) {
        const updated = await db.updateTable("agent_review_comments").set({ addressed_node_id: node.id, addressed_name: node.name, addressed_commit: commit, addressed_at: now() })
          .where("id", "=", commentId).where("addressed_node_id", "is", null).returning("id").execute();
        if (updated.length === 0) throw new AgentsError("conflict");
        options.onChange?.(ownerId);
      }
      return load(ownerId, comment.batch_id);
    },

    get: load,
  };
}
