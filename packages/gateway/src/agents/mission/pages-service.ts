import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import {
  AgentBlockSchema, MENTION_INJECT_MAX_BYTES, type AgentBlock, type AgentPage, type AgentRef, type Backlink, type MentionTarget, type MissionActivity,
  type NeedsYouItem, type PageSendRequest,
} from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import type { ApprovalDecisionPort } from "../approvals/decision-port.js";
import { classifySummary } from "./command-kind.js";
import { redactHandoffText } from "../../ai-accounts/handoff-text.js";
import type { MissionDatabase } from "./database.js";

const PAGE_LIMIT = 200;
const MAX_DEPTH = 16;
const SUGGEST_AFTER = 3;
const DAY_MS = 86_400_000;
/** Inbox kinds that land in Needs you, mapped to MC-7 kinds; anything else stays in WS-4's own Activity. */
const NEEDS_YOU_KIND: Record<string, NeedsYouItem["kind"]> = {
  question: "question", decision: "question", stalled: "stalled", deadlock: "deadlock", "agents.auth": "auth", "agents.out_of_usage": "out_of_usage", "agents.maybe_input": "maybe_input",
};

/** Sends text to a running agent (WS-4 `nodes.send`). */
export type NodeSender = (ownerId: string, nodeId: string, text: string) => Promise<void>;

function limitUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes - Buffer.byteLength("…");
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString("utf8", 0, end) + "…";
}

// Keep real newlines (including terminal line boundaries) when forming the complete text for the redactor.
function sourceText(value: unknown): string {
  if (Array.isArray(value)) return value.map(sourceText).join("\n");
  if (value !== null && typeof value === "object") {
    return Object.entries(value).map(([field, content]) => field + ": " + sourceText(content)).join("\n");
  }
  return value == null ? "" : String(value);
}

function publicBlockContent(stored: unknown): Record<string, unknown> {
  const content = { ...(stored as Record<string, unknown>) };
  // Delivery belongs to the gateway. A stored owner message has the same public shape in a page and a mention.
  delete content.delivery;
  delete content.refsKey;
  delete content.claimedAt;
  return content;
}

const POSITION_DIGITS = 20;
const NUMERIC_POSITION = /^z\d{20}$/;

/**
 * Fixed-width positions that always grow: the clock in milliseconds, or one past the last position when the clock
 * did not move, prefixed "z" so they sort after fractional-index positions ("a0", "a1") a projector writes.
 */
export function nextPosition(last: string | null, now: Date): string {
  const clock = BigInt(now.getTime()) * 1_000n;
  const after = last && NUMERIC_POSITION.test(last) ? BigInt(last.slice(1)) + 1n : 0n;
  return `z${(clock > after ? clock : after).toString().padStart(POSITION_DIGITS, "0")}`;
}

/** A claim older than this is treated as uncertain (the gateway may have crashed mid-send): never re-sent automatically. */
const SEND_CLAIM_STALE_MS = 5 * 60_000;

/** The owner message as stored: the block shape plus the gateway's own delivery bookkeeping. */
interface StoredMessage {
  text?: string;
  /** Ordered `lineage/block` references the message was first sent with; absent on rows from before it was recorded. */
  refsKey?: string;
  delivery?: "pending" | "sending" | "sent";
  claimedAt?: string;
}

function refKey(refs: ReadonlyArray<{ lineageId: string; blockId: string | null }>): string {
  return refs.map((ref) => `${ref.lineageId}/${ref.blockId ?? ""}`).join(",");
}

/** The references of a row stored before `refsKey` existed, from `agent_refs` (their order was not recorded). */
async function legacyRefKey(db: Kysely<MissionDatabase>, ownerId: string, blockId: string): Promise<string> {
  const rows = await db.selectFrom("agent_refs").select(["to_lineage_id", "to_block_id"]).where("owner_id", "=", ownerId).where("from_block_id", "=", blockId).limit(16).execute();
  return refKey(rows.map((row) => ({ lineageId: row.to_lineage_id, blockId: row.to_block_id })));
}

/** Same references; a legacy row without a recorded order compares as a set. */
function sameRefs(stored: string, incoming: string, legacy: boolean): boolean {
  if (!legacy) return stored === incoming;
  const sort = (key: string) => key.split(",").filter(Boolean).sort().join(",");
  return sort(stored) === sort(incoming);
}

export function createPagesService(deps: { db: Kysely<MissionDatabase>; send: NodeSender; decisions: ApprovalDecisionPort; now?: () => Date }) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  async function node(ownerId: string, id: string) {
    return db.selectFrom("agent_nodes").select(["id", "name", "harness", "parent_node_id", "computer_id", "workspace_id", "deleted_at"])
      .where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
  }

  function toBlock(row: { id: string; position: string; revision: number; created_at: Date | string; kind: string; content: unknown }): AgentBlock {
    const createdAt = new Date(row.created_at).toISOString();
    const parsed = AgentBlockSchema.safeParse({ ...publicBlockContent(row.content), id: row.id, position: row.position, revision: row.revision, createdAt, kind: row.kind });
    // A block a newer harness wrote in a shape this gateway doesn't know shows as a marker, never a crash.
    return parsed.success ? parsed.data : { id: row.id, position: row.position, revision: row.revision, createdAt, kind: "marker" as const, text: "Unsupported block" };
  }

  /** The newest page of blocks, oldest first; `nextCursor` reads the page before it (positions before the cursor). */
  async function blocksFor(ownerId: string, lineageId: string, before?: string): Promise<{ blocks: AgentBlock[]; nextCursor: string | null }> {
    let query = db.selectFrom("agent_blocks").selectAll().where("owner_id", "=", ownerId).where("lineage_id", "=", lineageId).where("archived_at", "is", null);
    if (before) query = query.where("position", "<", before);
    const rows = await query.orderBy("position", "desc").limit(PAGE_LIMIT + 1).execute();
    const page = rows.slice(0, PAGE_LIMIT).reverse();
    return { blocks: page.map(toBlock), nextCursor: rows.length > PAGE_LIMIT ? page[0]!.position : null };
  }

  return {
    async page(ownerId: string, lineageId: string, cursor?: string): Promise<AgentPage> {
      const me = await node(ownerId, lineageId);
      if (!me || me.deleted_at) throw new AgentsError("not_found");
      const chain: AgentRef[] = [];
      let parentId = me.parent_node_id;
      // Breadcrumbs walk parents inside the owner's own nodes only, bounded by depth.
      while (parentId && chain.length < MAX_DEPTH - 1) {
        const parent = await node(ownerId, parentId);
        if (!parent || parent.deleted_at) break;
        chain.unshift({ lineageId: parent.id, label: parent.name, harness: parent.harness });
        parentId = parent.parent_node_id;
      }
      const agent: AgentRef = { lineageId: me.id, label: me.name, harness: me.harness };
      const { blocks, nextCursor } = await blocksFor(ownerId, lineageId, cursor);
      return { agent, computerName: me.computer_id, location: me.workspace_id, parent: chain.at(-1) ?? null, breadcrumbs: [...chain, agent], blocks, nextCursor, catchingUp: false };
    },

    async send(ownerId: string, input: PageSendRequest): Promise<{ sent: true; blockId: string }> {
      const target = await node(ownerId, input.lineageId);
      if (!target || target.deleted_at) throw new AgentsError("not_found");
      // Refs resolve only inside this owner's agents; each injected copy is capped (BM-4) and the whole message too.
      const refs: Array<{ lineageId: string; blockId: string | null; text: string }> = [];
      for (const ref of input.refs) {
        const source = await node(ownerId, ref.lineageId);
        if (!source || source.deleted_at) throw new AgentsError("not_found");
        const block = ref.blockId
          ? await db.selectFrom("agent_blocks").select(["id", "kind", "position", "revision", "created_at", "content"]).where("owner_id", "=", ownerId).where("lineage_id", "=", ref.lineageId).where("id", "=", ref.blockId).where("archived_at", "is", null).executeTakeFirst()
          : null;
        if (ref.blockId && !block) throw new AgentsError("not_found");
        let content = `agent ${source.name}`;
        if (block) {
          const publicContent = publicBlockContent(block.content);
          const parsed = AgentBlockSchema.safeParse({ ...publicContent, id: block.id, kind: block.kind,
            position: block.position, revision: block.revision, createdAt: new Date(block.created_at).toISOString() });
          content = parsed.success ? sourceText(publicContent) : "[Unsupported block]";
        }
        refs.push({ ...ref, text: limitUtf8(redactHandoffText(content), MENTION_INJECT_MAX_BYTES) });
      }
      const blockId = `b-${input.clientRequestId.replaceAll("-", "").slice(0, 24)}`;
      const refsKey = refKey(input.refs);
      const claim = await db.transaction().execute(async (trx): Promise<"sent" | "claimed"> => {
        // One writer per page: positions and delivery claims happen under a per-page lock.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`agent_blocks:${ownerId}:${input.lineageId}`}))`.execute(trx);
        const existing = await trx.selectFrom("agent_blocks").select(["lineage_id", "content", "created_at"]).where("owner_id", "=", ownerId).where("id", "=", blockId).executeTakeFirst();
        if (existing) {
          const content = existing.content as StoredMessage;
          // A retry is the same request: same agent, same text, same references in the same order.
          const storedRefs = content.refsKey ?? await legacyRefKey(trx, ownerId, blockId);
          if (existing.lineage_id !== input.lineageId || content.text !== input.text || !sameRefs(storedRefs, refsKey, content.refsKey === undefined)) {
            throw new AgentsError("conflict");
          }
          // Rows written before delivery tracking were sent when they were stored.
          const delivery = content.delivery ?? "sent";
          if (delivery === "sent") return "sent";
          if (delivery === "sending") {
            // In flight elsewhere: never dispatched twice. A claim left by a crash is uncertain and never re-sent automatically.
            const claimedAt = content.claimedAt ? Date.parse(content.claimedAt) : new Date(existing.created_at).getTime();
            throw new AgentsError(now().getTime() - claimedAt > SEND_CLAIM_STALE_MS ? "conflict" : "rate_limited");
          }
          const claimed = await trx.updateTable("agent_blocks")
            .set({ content: sql`content || jsonb_build_object('delivery', 'sending', 'claimedAt', ${now().toISOString()}::text)`, revision: sql`revision + 1` })
            .where("owner_id", "=", ownerId).where("id", "=", blockId).where(sql<boolean>`content->>'delivery' = 'pending'`)
            .returning("id").executeTakeFirst();
          if (!claimed) throw new AgentsError("rate_limited");
          return "claimed";
        }
        const last = await trx.selectFrom("agent_blocks").select("position").where("owner_id", "=", ownerId).where("lineage_id", "=", input.lineageId)
          .orderBy("position", "desc").limit(1).executeTakeFirst();
        await trx.insertInto("agent_blocks").values({
          id: blockId, owner_id: ownerId, lineage_id: input.lineageId, parent_block_id: null, kind: "message", position: nextPosition(last?.position ?? null, now()),
          content: JSON.stringify({ author: "user", from: null, relation: null, headline: null, text: input.text, refsKey, delivery: "sending", claimedAt: now().toISOString() }),
          revision: 0, created_at: now(), archived_at: null,
        }).execute();
        if (refs.length > 0) {
          await trx.insertInto("agent_refs").values(refs.map((ref) => ({
            id: randomUUID(), owner_id: ownerId, from_lineage_id: input.lineageId, from_block_id: blockId, to_lineage_id: ref.lineageId, to_block_id: ref.blockId,
            kind: "mention", excerpt: limitUtf8(redactHandoffText(input.text), 280), created_at: now(),
          }))).execute();
        }
        return "claimed";
      });
      if (claim === "sent") return { sent: true, blockId };
      // Only the invocation that claimed the message dispatches it, once; a failure hands it back for a retry.
      const settle = (delivery: "sent" | "pending") => db.updateTable("agent_blocks")
        .set({ content: sql`jsonb_set(content, '{delivery}', ${JSON.stringify(delivery)}::jsonb)`, revision: sql`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", blockId).where(sql<boolean>`content->>'delivery' = 'sending'`).execute();
      try {
        const appendix = refs.map((ref) => `\n[ref ${ref.lineageId}${ref.blockId ? `/${ref.blockId}` : ""}]\n${ref.text}`).join("");
        await deps.send(ownerId, input.lineageId, limitUtf8(`${input.text}${appendix}`, 16_384));
      } catch (error: unknown) {
        await settle("pending");
        throw error;
      }
      await settle("sent");
      return { sent: true, blockId };
    },

    async search(ownerId: string, q: string): Promise<MentionTarget[]> {
      const needle = `%${q.replaceAll(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const [agents, results] = await Promise.all([
        db.selectFrom("agent_nodes").select(["id", "name", "harness", "state", "computer_id"]).where("owner_id", "=", ownerId).where("deleted_at", "is", null)
          .where("name", "ilike", needle).orderBy("created_at", "desc").limit(15).execute(),
        db.selectFrom("agent_blocks").innerJoin("agent_nodes", (join) => join.onRef("agent_nodes.id", "=", "agent_blocks.lineage_id").onRef("agent_nodes.owner_id", "=", "agent_blocks.owner_id"))
          .select(["agent_blocks.id", "agent_blocks.lineage_id", "agent_blocks.content", "agent_nodes.name"]).where("agent_blocks.owner_id", "=", ownerId)
          .where("agent_blocks.kind", "=", "result").where("agent_blocks.archived_at", "is", null).where("agent_nodes.deleted_at", "is", null)
          .where((eb) => eb.or([eb("agent_nodes.name", "ilike", needle), sql<boolean>`agent_blocks.content->>'title' ILIKE ${needle}`]))
          .orderBy("agent_blocks.created_at", "desc").limit(15).execute(),
      ]);
      return [
        ...results.map((row) => ({ kind: "result" as const, lineageId: row.lineage_id, blockId: row.id, label: `${row.name}/result · ${String((row.content as { title?: string }).title ?? "").slice(0, 80)}`.slice(0, 120), detail: String((row.content as { resultKind?: string }).resultKind ?? "result"), archived: false })),
        ...agents.map((row) => ({ kind: "agent" as const, lineageId: row.id, blockId: null, label: row.name.slice(0, 120), detail: [row.harness, row.state, row.computer_id].filter(Boolean).join(" · ").slice(0, 120), archived: false })),
      ].slice(0, 30);
    },

    async backlinks(ownerId: string, lineageId: string): Promise<Backlink[]> {
      const rows = await db.selectFrom("agent_refs").innerJoin("agent_nodes", (join) => join.onRef("agent_nodes.id", "=", "agent_refs.from_lineage_id").onRef("agent_nodes.owner_id", "=", "agent_refs.owner_id"))
        .leftJoin("agent_blocks", (join) => join
          .onRef("agent_blocks.owner_id", "=", "agent_refs.owner_id")
          .onRef("agent_blocks.lineage_id", "=", "agent_refs.from_lineage_id")
          .onRef("agent_blocks.id", "=", "agent_refs.from_block_id")
          .on("agent_blocks.archived_at", "is", null))
        .select(["agent_refs.from_lineage_id", "agent_refs.from_block_id", "agent_refs.kind", "agent_refs.excerpt",
          "agent_refs.created_at", "agent_nodes.name", "agent_nodes.harness", "agent_blocks.id as sourceBlockId",
          sql<string | null>`agent_blocks.content->>'text'`.as("sourceText")])
        .where("agent_refs.owner_id", "=", ownerId).where("agent_refs.to_lineage_id", "=", lineageId).where("agent_nodes.deleted_at", "is", null)
        .orderBy("agent_refs.created_at", "desc").limit(100).execute();
      return rows.map((row) => {
        // Earlier mention writers stored a raw prefix. Rebuild it from the complete message.
        const source = row.kind === "mention" ? row.sourceText ?? "" : row.excerpt;
        return {
          from: { lineageId: row.from_lineage_id, label: row.name, harness: row.harness },
          blockId: row.from_block_id, kind: row.kind as Backlink["kind"], at: new Date(row.created_at).toISOString(),
          excerpt: row.sourceBlockId === null ? "" : limitUtf8(redactHandoffText(source), 280),
        };
      });
    },

    async activity(ownerId: string, rules: { count: number; uses: number }): Promise<MissionActivity> {
      const since = new Date(now().getTime() - DAY_MS);
      const [pending, recent, inbox] = await Promise.all([
        db.selectFrom("agent_approvals").innerJoin("agent_nodes", (join) => join.onRef("agent_nodes.id", "=", "agent_approvals.node_id").onRef("agent_nodes.owner_id", "=", "agent_approvals.owner_id"))
          .select(["agent_approvals.id", "agent_approvals.action_summary", "agent_approvals.harness", "agent_approvals.workspace_id", "agent_approvals.expires_at", "agent_nodes.name", "agent_nodes.computer_id"])
          .where("agent_approvals.owner_id", "=", ownerId).where("agent_approvals.state", "=", "pending").orderBy("agent_approvals.created_at", "asc").limit(50).execute(),
        db.selectFrom("agent_approvals").innerJoin("agent_nodes", (join) => join.onRef("agent_nodes.id", "=", "agent_approvals.node_id").onRef("agent_nodes.owner_id", "=", "agent_approvals.owner_id"))
          .select(["agent_approvals.action_summary", "agent_approvals.decision", "agent_approvals.harness", "agent_nodes.name"])
          .where("agent_approvals.owner_id", "=", ownerId).where("agent_approvals.created_at", ">", since).limit(500).execute(),
        db.selectFrom("agent_inbox_items").select(["id", "kind", "title", "preview", "harness", "computer_id", "target", "created_at"])
          .where("owner_id", "=", ownerId).where("resolved_at", "is", null).orderBy("created_at", "desc").limit(100).execute(),
      ]);
      const approvals = pending.map((row) => {
        const classified = classifySummary(row.action_summary);
        const left = Math.max(0, Math.round((new Date(row.expires_at).getTime() - now().getTime()) / 1000));
        return {
          approvalId: row.id, agentLabel: row.name, harness: row.harness, computerName: row.computer_id ?? "This computer", projectLabel: row.workspace_id,
          command: row.action_summary.slice(0, 240), commandKind: classified.hardDeny ? null : classified.kind, hardDeny: classified.hardDeny,
          detail: classified.hardDeny ? "hard deny · approve once only" : `bound · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`,
          suggestedPrefix: classified.argv.slice(0, 3), ruleCapReached: false,
        };
      });
      const byAgent = new Map<string, { harness: string; total: number; kinds: Map<string, number>; denied: number }>();
      for (const row of recent) {
        const entry = byAgent.get(row.name) ?? { harness: row.harness, total: 0, kinds: new Map(), denied: 0 };
        const kind = classifySummary(row.action_summary).kind ?? "unknown";
        entry.total += 1;
        entry.kinds.set(kind, (entry.kinds.get(kind) ?? 0) + 1);
        if (row.decision === "deny") entry.denied += 1;
        byAgent.set(row.name, entry);
      }
      // MC-5.3: counts only, no model call; the hint points at a pending prompt of the repeated kind.
      const suggestion = approvals.map((approval) => ({ approval, count: approval.commandKind && approval.commandKind !== "unknown" ? byAgent.get(approval.agentLabel)?.kinds.get(approval.commandKind) ?? 0 : 0 }))
        .filter((entry) => entry.count >= SUGGEST_AFTER).sort((a, b) => b.count - a.count)[0];
      return {
        suggestion: suggestion ? { approvalId: suggestion.approval.approvalId, agentLabel: suggestion.approval.agentLabel, commandKind: suggestion.approval.commandKind!, count: suggestion.count } : null,
        approvals,
        today: [...byAgent].slice(0, 20).map(([agentLabel, entry]) => ({ agentLabel, harness: entry.harness, summary: `${entry.total} asked${entry.denied ? ` · ${entry.denied} denied` : ""}` })),
        ruleCount: rules.count, ruleUses: rules.uses,
        needsYou: inbox.flatMap((row) => {
          const kind = NEEDS_YOU_KIND[row.kind];
          if (!kind) return [];
          const target = row.target as { nodeId?: string };
          return [{
            id: row.id, kind, nodeId: target?.nodeId ?? row.id, agentLabel: row.title.slice(0, 80), harness: row.harness ?? "agent", computerName: row.computer_id ?? "This computer",
            title: row.title.slice(0, 160), detail: (row.preview ?? "").slice(0, 160), actionTarget: null, at: new Date(row.created_at).toISOString(),
          }];
        }),
      };
    },

    async decide(ownerId: string, approvalId: string, decision: "allow_once" | "allow_session" | "deny"): Promise<{ decided: true }> {
      const approval = await db.selectFrom("agent_approvals").select(["id", "revision", "action_digest", "session_generation", "state", "action_summary"])
        .where("owner_id", "=", ownerId).where("id", "=", approvalId).executeTakeFirst();
      if (!approval) throw new AgentsError("not_found");
      if (approval.state !== "pending") throw new AgentsError("stale_approval");
      // A hard-deny prompt can be approved once, never for the session.
      if (decision === "allow_session" && classifySummary(approval.action_summary).hardDeny) throw new AgentsError("invalid_request");
      await deps.decisions.decide({ approvalId, revision: approval.revision, decision, actionDigest: approval.action_digest, sessionGeneration: approval.session_generation, clientRequestId: randomUUID(), actor: { kind: "human", via: "studio" } });
      return { decided: true };
    },
  };
}

export type PagesService = ReturnType<typeof createPagesService>;
