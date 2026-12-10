import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { safeAnalytics, type AgentsAnalytics } from "./analytics.js";
import { sql, type Expression, type Kysely, type Selectable, type Transaction } from "kysely";
import {
  AgentApprovalSchema, APPROVAL_AWAIT_MAX_MS, APPROVAL_HOLD_DEFAULT_MS, APPROVAL_HOOK_LEASE_MS, DEFAULT_APPROVAL_OPTIONS,
  type AgentApproval, type ApprovalActor, type AwaitApprovalResponse, type DecideApprovalRequest,
  type DecideApprovalResponse, type RegisterApprovalRequest, type RevokeApprovalRequest,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentApprovalsTable, AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import type { InboxService } from "./inbox-service.js";

/** Pending approvals per owner (spec Resource management). */
export const MAX_PENDING_APPROVALS = 256;
/** Held `await` polls in memory, one per pending approval at most. */
export const MAX_HELD_AWAITS = 256;
/** A decision that was never applied stops being returned after this. */
const DECIDED_EXPIRY_MS = 30 * 60_000;
/** A hook that hung up mid-poll gets this long to poll again (a retry after a blip) before its card stops answering. */
const ABANDONED_POLL_LEASE_MS = 5_000;
const SOURCE = "approval";

type Row = Selectable<AgentApprovalsTable>;
/** `incarnation` is what the terminal runtime reports for the tab, never what a caller says. */
export interface TerminalTabRef { workspaceId: string; tabId: string; incarnation?: string | null }
/** A hook proves it raised the approval with the request id it made up (APR-1a). */
export type ApprovalHookCaller = TerminalTabRef & { requestId: string };

const digestOf = (value: string) => createHash("sha256").update("matrix-approval-request-v1\0").update(value).digest();
/** What surfaces see of the hook's request id: stable per request, useless as the hook's proof. */
function publicRequestId(requestId: string): string {
  return digestOf(requestId).toString("hex").slice(0, 32);
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function approvalFromRow(row: Row): AgentApproval {
  return AgentApprovalSchema.parse({
    id: row.id, nodeId: row.node_id, workspaceId: row.workspace_id, tabId: row.tab_id, harness: row.harness,
    requestId: publicRequestId(row.request_id), sessionGeneration: row.session_generation, actionSummary: row.action_summary,
    actionDigest: row.action_digest, options: typeof row.options === "string" ? JSON.parse(row.options) : row.options,
    state: row.state, decision: row.decision, decidedVia: row.decided_via, decisionId: row.client_request_id, revision: row.revision,
    holdUntil: iso(row.hold_until as Date)!, expiresAt: iso(row.expires_at as Date)!, createdAt: iso(row.created_at as Date)!,
    decidedAt: iso(row.decided_at as Date | null), appliedAt: iso(row.applied_at as Date | null),
  });
}

export type StageApprovalWrite = (transaction: Transaction<AgentsDatabase>) => Promise<void>;

export interface ApprovalsService {
  /** The single writer; surfaces reach it through `ApprovalDecisionPort` (approvals/decision-port.ts). */
  decide(ownerId: string, approvalId: string, request: DecideApprovalRequest, actor: ApprovalActor, stage?: StageApprovalWrite): Promise<DecideApprovalResponse>;
  register(ownerId: string, tab: TerminalTabRef & { title: string }, input: RegisterApprovalRequest): Promise<AgentApproval>;
  get(ownerId: string, approvalId: string): Promise<AgentApproval>;
  /** Undo a decision the bridge has not consumed: back to pending (or expired past the hold). */
  revoke(ownerId: string, approvalId: string, request: RevokeApprovalRequest, actor: ApprovalActor): Promise<AgentApproval>;
  /** Long-poll for the bridge of the tab that raised it. Never longer than 60 s or the hold. */
  await(ownerId: string, approvalId: string, hook: ApprovalHookCaller, timeoutMs: number, signal?: AbortSignal): Promise<AwaitApprovalResponse>;
  applied(ownerId: string, approvalId: string, hook: ApprovalHookCaller, revision: number): Promise<AgentApproval>;
  /**
   * The pane answered (a later hook of the same agent session in the same tab). Only the prompts
   * that hook names (`requests`: public request ids) are touched: a pending one resolves elsewhere,
   * an expired one closes its "Answer in the pane" item. Returns how many.
   */
  paneResolved(ownerId: string, tab: TerminalTabRef, sessionGeneration: string, requests: readonly string[]): Promise<number>;
  /** The tab is pending or has an open "Answer in the pane" item. An incarnation narrows the lookup. */
  hasOpenItemForTab(ownerId: string, tab: TerminalTabRef): Promise<boolean>;
  /** Holds that passed and cards whose hook stopped waiting: pending → expired with "Answer in the pane". */
  sweep(ownerId: string): Promise<number>;
  /** Polls held right now and approvals with a waiter entry (both bounded by MAX_HELD_AWAITS). */
  stats(): { heldAwaits: number; waiterEntries: number };
  close(): void;
}

export function createApprovalsService(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  computerId: string | null;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
  analytics?: AgentsAnalytics;
}): ApprovalsService {
  const capture = safeAnalytics(options.analytics);
  const { db, inbox } = options;
  const now = options.now ?? (() => new Date());
  const waiters = new Map<string, Set<() => void>>();
  const heldApprovals = new Set<string>();
  let closed = false;

  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] approvals change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  function wake(approvalId: string): void {
    const set = waiters.get(approvalId);
    if (!set) return;
    waiters.delete(approvalId);
    for (const resolve of set) resolve();
  }

  function nodeIdOf(tab: TerminalTabRef): string {
    // `<computerId>:<workspaceId>:<tabId>:<incarnation>`, the same key as agent_nodes; "1" when the runtime reports none.
    return `${options.computerId ?? "local"}:${tab.workspaceId}:${tab.tabId}:${tab.incarnation || "1"}`;
  }

  async function lockPendingCapacity(trx: Transaction<AgentsDatabase>, ownerId: string): Promise<boolean> {
    // Both ways into pending share a lock. A count alone sees only committed rows.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-approval-capacity:${ownerId}`}, 0))`.execute(trx);
    const pending = await trx.selectFrom("agent_approvals").select(sql<string>`count(*)`.as("n"))
      .where("owner_id", "=", ownerId).where("state", "=", "pending").executeTakeFirstOrThrow();
    return Number(pending.n) < MAX_PENDING_APPROVALS;
  }

  async function event(trx: Transaction<AgentsDatabase>, ownerId: string, row: Row, type: "approval.requested" | "approval.decided" | "approval.applied" | "approval.expired"): Promise<void> {
    await appendAgentEvent(trx, { ownerId, type, subjectKind: "approval", subjectId: row.id, revision: row.revision, payload: { approval: approvalFromRow(row) }, at: now() });
  }

  async function load(trx: Transaction<AgentsDatabase> | Kysely<AgentsDatabase>, ownerId: string, approvalId: string): Promise<Row> {
    const row = await trx.selectFrom("agent_approvals").selectAll().where("owner_id", "=", ownerId).where("id", "=", approvalId).executeTakeFirst();
    if (!row) throw new AgentsError("not_found");
    return row;
  }

  function assertHook(row: Row, hook: ApprovalHookCaller): void {
    // APR-1a: one terminal can neither read nor apply another terminal's approval. The tab and
    // its incarnation come from the runtime; the request id is known only to the hook that raised it.
    if (row.node_id !== nodeIdOf(hook) || !timingSafeEqual(digestOf(row.request_id), digestOf(hook.requestId))) throw new AgentsError("forbidden");
  }

  /** Expires one card in its own transaction; whoever wins the CAS wakes the bridge and counts it, once. */
  async function expire(ownerId: string, row: Row): Promise<Row | null> {
    const expired = await db.transaction().execute((trx) => expireIn(trx, ownerId, row));
    if (expired) expiredNow(ownerId, expired);
    return expired;
  }

  function expiredNow(ownerId: string, expired: Row): void {
    wake(expired.id);
    changed(ownerId);
    capture("agents_approval_decided", { harness: expired.harness, outcome: "expired" });
  }

  /**
   * pending → expired inside a transaction, and the item becomes "Answer in the pane" (APR-4).
   * Only when the hold passed or the hook's lease lapsed, checked in the write: a hook that
   * polled again in the meantime keeps its card.
   */
  async function expireIn(trx: Transaction<AgentsDatabase>, ownerId: string, row: Row, at: Date | Expression<Date> = now()): Promise<Row | null> {
    const expired = await trx.updateTable("agent_approvals").set({ state: "expired", revision: sql<number>`revision + 1` })
      .where("id", "=", row.id).where("state", "=", "pending")
      .where((eb) => eb.or([eb("hold_until", "<=", at), eb("hook_lease_until", "<=", at)]))
      .returningAll().executeTakeFirst();
    if (!expired) return null;
    await inbox.upsertIn(trx, ownerId, {
      source: SOURCE, sourceRef: row.id, kind: "question", title: "Answer in the pane",
      preview: `${row.action_summary}`.slice(0, 180), harness: row.harness, computerId: options.computerId,
      target: { kind: "terminal", workspaceId: row.workspace_id, tabId: row.tab_id },
      actions: [{ type: "open", label: "Open" }],
    });
    await event(trx, ownerId, expired, "approval.expired");
    return expired;
  }

  return {
    async register(ownerId, tab, input) {
      const at = now();
      const holdMs = input.holdMs ?? APPROVAL_HOLD_DEFAULT_MS;
      const nodeId = nodeIdOf(tab);
      const lease = new Date(at.getTime() + APPROVAL_HOOK_LEASE_MS);
      const result = await db.transaction().execute(async (trx) => {
        const existing = trx.selectFrom("agent_approvals").selectAll().where("owner_id", "=", ownerId)
          .where("node_id", "=", nodeId).where("request_id", "=", input.requestId);
        const hasCapacity = await lockPendingCapacity(trx, ownerId);
        if (!hasCapacity && !await existing.executeTakeFirst()) throw new AgentsError("rate_limited");
        // Idempotent on (owner, node, request): a retried hook gets the same approval.
        const inserted = await trx.insertInto("agent_approvals").values({
          id: randomUUID(), owner_id: ownerId, node_id: nodeId, workspace_id: tab.workspaceId, tab_id: tab.tabId,
          harness: input.harness, request_id: input.requestId, session_generation: input.sessionGeneration,
          action_summary: input.actionSummary, action_digest: input.actionDigest,
          options: JSON.stringify(input.options ?? DEFAULT_APPROVAL_OPTIONS), state: "pending", decision: null,
          decided_via: null, client_request_id: null, revision: 1, hold_until: new Date(at.getTime() + holdMs),
          expires_at: new Date(at.getTime() + DECIDED_EXPIRY_MS), created_at: at, decided_at: null, applied_at: null,
          hook_lease_until: lease,
        }).onConflict((conflict) => conflict.columns(["owner_id", "node_id", "request_id"]).doNothing()).returningAll().executeTakeFirst();
        if (!inserted) {
          // The hook never saw the first reply and asks again: the same card, and proof that the hook still waits.
          const renewed = await trx.updateTable("agent_approvals").set({
            hook_lease_until: sql<Date>`GREATEST(hook_lease_until, ${lease}::timestamptz)`, hook_lease_poll_id: null,
          }).where("owner_id", "=", ownerId)
            .where("node_id", "=", nodeId).where("request_id", "=", input.requestId).where("state", "=", "pending").returningAll().executeTakeFirst();
          return { row: renewed ?? await existing.executeTakeFirstOrThrow(), fresh: false };
        }
        // Push previews never carry command text (spec Security: third-party data flow); the card shows the summary.
        // One item per blocked tab: the structured approval replaces the terminal's "blocked" item.
        // Both inbox rows first, then their events (LIV-6: no row lock after the event-sequence lock).
        const staged = await inbox.stageIn(trx, ownerId, [
          { type: "resolve", source: "terminal", sourceRef: `${tab.workspaceId}:${tab.tabId}` },
          { type: "upsert", input: {
            source: SOURCE, sourceRef: inserted.id, kind: "approval", title: tab.title,
            preview: `${input.actionSummary}`.slice(0, 180), harness: input.harness, computerId: options.computerId,
            target: { kind: "approval", approvalId: inserted.id, workspaceId: tab.workspaceId, tabId: tab.tabId },
            actions: [{ type: "approve", label: "Approve" }, { type: "deny", label: "Deny" }, { type: "open", label: "Open" }],
          } },
        ]);
        await staged.publish();
        await event(trx, ownerId, inserted, "approval.requested");
        return { row: inserted, fresh: true };
      });
      if (result.fresh) changed(ownerId);
      return approvalFromRow(result.row);
    },

    async get(ownerId, approvalId) {
      return approvalFromRow(await load(db, ownerId, approvalId));
    },

    async await(ownerId, approvalId, hook, timeoutMs, signal) {
      const row = await load(db, ownerId, approvalId);
      assertHook(row, hook);
      const respond = (current: Row, holdExpired: boolean): AwaitApprovalResponse => ({
        state: current.state as AwaitApprovalResponse["state"],
        // A decision is handed to the bridge only until it is applied (exactly-once apply is CAS'd in `applied`).
        decision: current.state === "decided" ? (current.decision as AwaitApprovalResponse["decision"]) : null,
        revision: current.revision,
        holdExpired,
      });
      if (row.state !== "pending") return respond(row, row.state === "expired");
      const at = now();
      const holdLeft = (row.hold_until as Date).getTime() - at.getTime();
      if (holdLeft <= 0) {
        return respond(await expire(ownerId, row) ?? await load(db, ownerId, approvalId), true);
      }
      if (closed) throw new AgentsError("unavailable");
      if (heldApprovals.has(approvalId) || heldApprovals.size >= MAX_HELD_AWAITS) throw new AgentsError("rate_limited");
      // The bridge retries 429. Keep one reservation per prompt from the lease write through abort cleanup.
      heldApprovals.add(approvalId);
      const wait = Math.max(0, Math.min(timeoutMs, APPROVAL_AWAIT_MAX_MS, holdLeft));
      // The poll is the hook's proof that it waits: the card answers for the poll and a little after.
      // No revision change: the card a person is looking at stays the one they can answer.
      const pollId = randomUUID();
      const until = new Date(at.getTime() + wait + APPROVAL_HOOK_LEASE_MS);
      try {
        const leased = await db.updateTable("agent_approvals").set({
          hook_lease_until: sql<Date>`GREATEST(hook_lease_until, ${until}::timestamptz)`, hook_lease_poll_id: pollId,
        }).where("owner_id", "=", ownerId).where("id", "=", approvalId).where("state", "=", "pending").returning("id").executeTakeFirst();
        if (!leased) {
          const current = await load(db, ownerId, approvalId);
          return respond(current, current.state === "expired");
        }
        if (closed) throw new AgentsError("unavailable");
        let finish!: () => void;
        const held = new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            // A poll that timed out or was aborted takes its entry with it: no empty sets pile up.
            const current = waiters.get(approvalId);
            if (current?.delete(done) && current.size === 0) waiters.delete(approvalId);
            resolve();
          };
          finish = done;
          const timer = setTimeout(done, wait);
          signal?.addEventListener("abort", done, { once: true });
          let set = waiters.get(approvalId);
          if (!set) {
            set = new Set();
            waiters.set(approvalId, set);
          }
          set.add(done);
          if (signal?.aborted) done();
        });
        // A decision that committed after the reads above woke nobody (no waiter yet): look once
        // more now that one is registered, so it is handed over at once and not when the poll ends.
        const settled = await load(db, ownerId, approvalId).then((fresh) => fresh.state !== "pending", (error: unknown) => {
          finish();
          throw error;
        });
        if (settled) finish();
        await held;
        const after = await load(db, ownerId, approvalId);
        if (after.state !== "pending") return respond(after, false);
        if ((after.hold_until as Date).getTime() <= now().getTime()) {
          return respond(await expire(ownerId, after) ?? await load(db, ownerId, approvalId), true);
        }
        if (signal?.aborted) {
          // A disconnected hook gets a short grace period to retry before fallback to the pane.
          await db.updateTable("agent_approvals")
            .set({
              hook_lease_until: sql<Date>`LEAST(hook_lease_until, ${new Date(now().getTime() + ABANDONED_POLL_LEASE_MS)}::timestamptz)`,
              hook_lease_poll_id: null,
            }).where("owner_id", "=", ownerId).where("id", "=", approvalId).where("state", "=", "pending")
            .where("hook_lease_poll_id", "=", pollId).execute();
        }
        return respond(after, false);
      } finally {
        heldApprovals.delete(approvalId);
      }
    },

    async decide(ownerId, approvalId, request, actor, stage) {
      const result = await db.transaction().execute(async (trx) => {
        // APR-3: exactly one decision wins, checked in the write itself.
        // PostgreSQL can evaluate a WHERE predicate before waiting for a row lock.
        // Lock first, then compare with the database wall clock inside the write.
        await trx.selectFrom("agent_approvals").select("id")
          .where("owner_id", "=", ownerId).where("id", "=", approvalId).forUpdate().executeTakeFirst();
        const dbNow = sql<Date>`clock_timestamp()`;
        const row = await trx.updateTable("agent_approvals").set({
          state: "decided", decision: request.decision, decided_via: actor.device ?? request.device, client_request_id: request.clientRequestId,
          decided_at: dbNow, revision: sql<number>`revision + 1`,
        }).where("owner_id", "=", ownerId).where("id", "=", approvalId).where("state", "=", "pending")
          .where("revision", "=", request.revision).where("action_digest", "=", request.actionDigest)
          .where("session_generation", "=", request.sessionGeneration).where("hold_until", ">", dbNow)
          // No hook is waiting any more (it fell back to the pane): nothing would apply this answer.
          .where("hook_lease_until", ">", dbNow)
          .returningAll().executeTakeFirst();
        if (!row) {
          const current = await load(trx, ownerId, approvalId);
          // The same request again: return what it did, never apply twice (APR-8).
          if (current.client_request_id === request.clientRequestId) return { row: current, replayed: true };
          // Still pending means the hold or the lease ran out: the card becomes "Answer in the pane" now, not at the next sweep.
          const lapsed = current.state === "pending" ? await expireIn(trx, ownerId, current, dbNow) : null;
          if (lapsed) return { row: lapsed, replayed: false, lapsed: true };
          throw new AgentsError("stale_approval", { approval: approvalFromRow(current) });
        }
        // A companion write is part of the winning decision and precedes inbox and event locks.
        await stage?.(trx);
        await inbox.resolveIn(trx, ownerId, SOURCE, row.id);
        await event(trx, ownerId, row, "approval.decided");
        return { row, replayed: false };
      }).catch((error: unknown) => {
        // A concurrent duplicate of the same clientRequestId loses on the UNIQUE index: it is a replay.
        if (error instanceof Error && /agent_approvals_owner_id_client_request_id_key|unique/i.test(error.message)) {
          return load(db, ownerId, approvalId).then((current) => {
            if (current.client_request_id === request.clientRequestId) return { row: current, replayed: true };
            throw new AgentsError("stale_approval", { approval: approvalFromRow(current) });
          });
        }
        throw error;
      });
      if ("lapsed" in result) {
        // Committed first, refused after: the expiry must outlive this refusal.
        expiredNow(ownerId, result.row);
        throw new AgentsError("stale_approval", { approval: approvalFromRow(result.row) });
      }
      if (!result.replayed) {
        wake(approvalId);
        changed(ownerId);
      }
      return { approval: approvalFromRow(result.row), replayed: result.replayed };
    },

    async revoke(ownerId, approvalId, request, actor) {
      const at = now();
      const row = await db.transaction().execute(async (trx) => {
        const hasCapacity = await lockPendingCapacity(trx, ownerId);
        const current = await load(trx, ownerId, approvalId);
        const pastHold = (current.hold_until as Date).getTime() <= at.getTime();
        if (!pastHold && !hasCapacity && current.state === "decided"
          && current.client_request_id === request.decisionId && current.revision === request.revision) {
          throw new AgentsError("rate_limited");
        }
        // Same revision rule as decide: only the standing decision, at the revision the person saw.
        const revoked = await trx.updateTable("agent_approvals").set({
          state: pastHold ? "expired" : "pending", decision: null, decided_via: null, client_request_id: null, decided_at: null,
          revision: sql<number>`revision + 1`,
        }).where("owner_id", "=", ownerId).where("id", "=", approvalId).where("state", "=", "decided")
          .where("client_request_id", "=", request.decisionId).where("revision", "=", request.revision)
          .returningAll().executeTakeFirst();
        if (!revoked) {
          // Consumed (applied) means the harness already has it: conflict, never a silent undo.
          throw new AgentsError(current.state === "applied" ? "conflict" : "stale_approval", { approval: approvalFromRow(current) });
        }
        if (revoked.state === "pending") {
          await inbox.upsertIn(trx, ownerId, {
            source: SOURCE, sourceRef: revoked.id, kind: "approval", title: "Decision taken back",
            preview: revoked.action_summary.slice(0, 180), harness: revoked.harness, computerId: options.computerId,
            target: { kind: "approval", approvalId: revoked.id, workspaceId: revoked.workspace_id, tabId: revoked.tab_id },
            actions: [{ type: "approve", label: "Approve" }, { type: "deny", label: "Deny" }, { type: "open", label: "Open" }],
          });
        }
        await event(trx, ownerId, revoked, revoked.state === "pending" ? "approval.requested" : "approval.expired");
        void actor;
        return revoked;
      });
      wake(approvalId);
      changed(ownerId);
      return approvalFromRow(row);
    },

    async applied(ownerId, approvalId, hook, revision) {
      const result = await db.transaction().execute(async (trx) => {
        const current = await load(trx, ownerId, approvalId);
        assertHook(current, hook);
        const row = await trx.updateTable("agent_approvals").set({ state: "applied", applied_at: now(), revision: sql<number>`revision + 1` })
          .where("id", "=", approvalId).where("state", "=", "decided").where("revision", "=", revision).returningAll().executeTakeFirst();
        if (!row) {
          if (current.state === "applied") return { row: current, fresh: false };
          throw new AgentsError("stale_approval", { approval: approvalFromRow(current) });
        }
        await event(trx, ownerId, row, "approval.applied");
        return { row, fresh: true };
      });
      if (result.fresh) {
        changed(ownerId);
        // The one place a decision counts as applied: the hook took it, exactly once.
        capture("agents_approval_decided", { harness: result.row.harness, outcome: "applied" });
      }
      return approvalFromRow(result.row);
    },

    async hasOpenItemForTab(ownerId, tab) {
      let query = db.selectFrom("agent_approvals as a").select("a.id")
        .where("a.owner_id", "=", ownerId).where("a.workspace_id", "=", tab.workspaceId).where("a.tab_id", "=", tab.tabId)
        .where((eb) => eb.or([
          eb("a.state", "=", "pending"),
          eb.and([eb("a.state", "=", "expired"), eb.exists(eb.selectFrom("agent_inbox_items as i").select("i.id")
            .whereRef("i.owner_id", "=", "a.owner_id").where("i.source_ref", "=", sql<string>`a.id::text`)
            .where("i.source", "=", SOURCE).where("i.state", "in", ["open", "snoozed"]))]),
        ]));
      if (tab.incarnation) query = query.where("a.node_id", "=", nodeIdOf(tab));
      const row = await query.limit(1).executeTakeFirst();
      return Boolean(row);
    },

    async paneResolved(ownerId, tab, sessionGeneration, requests) {
      const nodeId = nodeIdOf(tab);
      const named = new Set(requests);
      const result = await db.transaction().execute(async (trx) => {
        // This pane's prompts of this agent session, newest first; only the ones the hook names are touched.
        const matchingIds = (await trx.selectFrom("agent_approvals").select(["id", "request_id"])
          .where("owner_id", "=", ownerId).where("node_id", "=", nodeId).where("session_generation", "=", sessionGeneration)
          .where("state", "in", ["pending", "expired"]).orderBy("created_at", "desc").limit(MAX_PENDING_APPROVALS).execute())
          .filter((row) => named.has(publicRequestId(row.request_id))).map((row) => row.id);
        if (matchingIds.length === 0) return { resolved: [], cleared: 0 };
        // Expiry can change a pending prompt while the pane answer waits. Classify it under its row lock.
        const prompts = await trx.selectFrom("agent_approvals").select(["id", "state"])
          .where("owner_id", "=", ownerId).where("id", "in", matchingIds).where("state", "in", ["pending", "expired"])
          .orderBy("id").forUpdate().execute();
        const pending = prompts.filter((row) => row.state === "pending").map((row) => row.id);
        const resolved = pending.length === 0 ? [] : await trx.updateTable("agent_approvals")
          .set({ state: "resolved_elsewhere", revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "in", pending).where("state", "=", "pending").returningAll().execute();
        // A hold that already passed left "Answer in the pane" open: the answer closes that item.
        // The approval itself stays expired (no decision ever reached the hook).
        const expired = prompts.filter((row) => row.state === "expired");
        // LIV-6 lock order: every inbox row first (one stage, deterministic order), then the events.
        const staged = await inbox.stageIn(trx, ownerId, [...resolved, ...expired].map((row) => ({ type: "resolve" as const, source: SOURCE, sourceRef: row.id })));
        const published = await staged.publish();
        for (const row of resolved) await event(trx, ownerId, row, "approval.expired");
        const cleared = published.slice(resolved.length).filter((item) => item !== null).length;
        return { resolved, cleared };
      });
      for (const row of result.resolved) {
        wake(row.id);
        capture("agents_approval_decided", { harness: row.harness, outcome: "resolved_elsewhere" });
      }
      const count = result.resolved.length + result.cleared;
      if (count > 0) changed(ownerId);
      return count;
    },

    async sweep(ownerId) {
      const at = now();
      const due = await db.selectFrom("agent_approvals").selectAll().where("owner_id", "=", ownerId).where("state", "=", "pending")
        .where((eb) => eb.or([eb("hold_until", "<=", at), eb("hook_lease_until", "<=", at)])).limit(100).execute();
      let count = 0;
      for (const row of due) if (await expire(ownerId, row)) count += 1;
      // A decision the bridge never applied (the hook died) stops being handed out: decided → stale.
      const abandoned = await db.transaction().execute(async (trx) => {
        const rows = await trx.updateTable("agent_approvals").set({ state: "stale", revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("state", "=", "decided").where("expires_at", "<=", now())
          .returningAll().execute();
        for (const row of rows) await event(trx, ownerId, row, "approval.expired");
        return rows;
      });
      for (const row of abandoned) capture("agents_approval_decided", { harness: row.harness, outcome: "stale" });
      count += abandoned.length;
      if (count > 0) changed(ownerId);
      return count;
    },

    stats() {
      return { heldAwaits: heldApprovals.size, waiterEntries: waiters.size };
    },

    close() {
      closed = true;
      // Held awaits resolve as timeouts; the bridge then falls back to the pane (APR-4).
      for (const id of [...waiters.keys()]) wake(id);
      waiters.clear();
    },
  };
}
