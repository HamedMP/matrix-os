import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import {
  AskDecisionRequestSchema, DECISION_AWAIT_MAX_MS,
  type AskDecisionRequest, type ChooseDecisionRequest, type DecisionAsker, type DecisionGate, type DecisionResponse,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentDecisionsTable, AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import { appendAgentEvent } from "./events.js";
import type { InboxService } from "./inbox-service.js";
import type { WaitGraphService } from "./wait-graph.js";

type Row = Selectable<AgentDecisionsTable>;
const SOURCE = "decision";
/** Waiters across all gates; past this, a new wait answers at once with the current state. */
const MAX_WAITERS = 256;
const SWEEP_PAGE = 200;
const SWEEP_MAX_PAGES = 50;
/** Matrix AI (kernel tools) or an owner API caller as a wait-graph party. */
export const MATRIX_PARTY = { kind: "node" as const, id: "matrix", name: "Matrix" };

export interface DecisionsService {
  /** ORC-3: idempotent on clientRequestId; one Activity item per gate. */
  ask(ownerId: string, input: AskDecisionRequest, asker: DecisionAsker): Promise<DecisionGate>;
  get(ownerId: string, decisionId: string): Promise<DecisionGate>;
  /** The person picks; exactly one pick wins (revision-checked), replays return it. */
  choose(ownerId: string, decisionId: string, request: ChooseDecisionRequest): Promise<DecisionResponse>;
  /** Long-poll until picked or expired, at most 60 s. */
  await(ownerId: string, decisionId: string, timeoutMs: number, signal?: AbortSignal): Promise<DecisionGate>;
  /** Open gates past their time: expired, with an expired item. */
  sweep(ownerId: string): Promise<number>;
  close(): void;
}

function gateFromRow(row: Row): DecisionGate {
  return {
    id: row.id, question: row.question, options: row.options, state: row.state as DecisionGate["state"], choice: row.choice,
    asker: row.asker_kind === "pane" ? { kind: "pane", workspaceId: row.workspace_id!, tabId: row.tab_id! } : { kind: "owner" },
    expiresAt: (row.expires_at as Date).toISOString(), chosenAt: row.chosen_at ? (row.chosen_at as Date).toISOString() : null, revision: row.revision,
  };
}

export function createDecisionsService(options: {
  db: Kysely<AgentsDatabase>;
  inbox: InboxService;
  computerId: string | null;
  /** Types the pick into the asking pane (terminal verbs). */
  sendText?: (ref: { workspaceId: string; tabId: string }, text: string) => Promise<void>;
  envelope: (from: { tabId: string; name: string }, text: string) => string;
  /** LIV-3: a running wait on a gate is a wait-graph edge. */
  waitGraph?: Pick<WaitGraphService, "register" | "release">;
  /** The node behind an asking pane, so its edge joins the node's other waits. */
  waitParty?: (ownerId: string, tab: { workspaceId: string; tabId: string }) => Promise<{ id: string; name: string } | null>;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): DecisionsService {
  const { db, inbox } = options;
  const now = options.now ?? (() => new Date());
  // Bounded by MAX_WAITERS; every waiter leaves on pick, expiry, timeout, abort or close.
  const waiters = new Map<string, Set<() => void>>();
  let waiterCount = 0;
  let closed = false;

  function wake(id: string): void {
    const set = waiters.get(id);
    if (!set) return;
    waiters.delete(id);
    for (const resolve of set) resolve();
  }

  async function load(executor: Kysely<AgentsDatabase> | Transaction<AgentsDatabase>, ownerId: string, id: string): Promise<Row> {
    const row = await executor.selectFrom("agent_decisions").selectAll().where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
    if (!row) throw new AgentsError("not_found");
    return row;
  }

  async function deliver(row: Row): Promise<void> {
    if (row.asker_kind !== "pane" || row.choice === null || !options.sendText) return;
    const option = row.options[row.choice] ?? "";
    try {
      await options.sendText({ workspaceId: row.workspace_id!, tabId: row.tab_id! },
        options.envelope({ tabId: "matrix", name: "decision" }, `Decision on "${row.question}": ${option}`));
    } catch (error: unknown) {
      // The pick stands; a waiting asker still reads it through await.
      console.warn("[agents] decision delivery failed:", error instanceof Error ? error.name : "unknown_error");
    }
  }

  /**
   * open → expired with its inbox item and event, in one transaction of its own. The
   * UPDATE's WHERE decides, so concurrent observers expire a gate once. True when this call did it.
   */
  async function expire(ownerId: string, id: string): Promise<boolean> {
    const at = now();
    const expired = await db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("agent_decisions").set({ state: "expired", revision: sql<number>`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", id).where("state", "=", "open").where("expires_at", "<=", at).returningAll().executeTakeFirst();
      if (!row) return false;
      await inbox.upsertIn(trx, ownerId, {
        source: SOURCE, sourceRef: row.id, kind: "decision", title: row.question.slice(0, 80), preview: "Expired: nobody picked in time",
        computerId: options.computerId, target: { kind: "decision", decisionId: row.id }, actions: [{ type: "dismiss", label: "Dismiss" }],
      });
      await appendAgentEvent(trx, { ownerId, type: "decision.expired", subjectKind: "decision", subjectId: row.id, revision: row.revision, payload: { decisionId: row.id }, at });
      return true;
    });
    if (expired) {
      wake(id);
      options.onChange?.(ownerId);
    }
    return expired;
  }

  /** A gate seen past its deadline expires now, not at the next sweep. */
  async function observed(ownerId: string, row: Row): Promise<Row> {
    if (row.state !== "open" || (row.expires_at as Date) > now()) return row;
    await expire(ownerId, row.id);
    return load(db, ownerId, row.id);
  }

  /**
   * LIV-3: the asker waits on its gate, as a wait-graph edge held while this poll runs
   * (each poll takes a fresh 180 s lease and lasts at most 60 s). A cycle refuses the
   * wait; any other graph failure lets it run.
   */
  async function holdEdge(ownerId: string, row: Row): Promise<string | undefined> {
    if (!options.waitGraph) return undefined;
    try {
      const tab = row.asker_kind === "pane" ? { workspaceId: row.workspace_id!, tabId: row.tab_id! } : null;
      const waiter = tab ? (await options.waitParty?.(ownerId, tab)) ?? { id: `tab:${tab.workspaceId}:${tab.tabId}`, name: "agent" } : MATRIX_PARTY;
      const edge = await options.waitGraph.register(ownerId, {
        waiter: { kind: "node", id: waiter.id, name: waiter.name.slice(0, 64) },
        target: { kind: "decision", id: row.id, name: row.question.slice(0, 64) }, reason: "decision",
      });
      return edge.id;
    } catch (error: unknown) {
      if (error instanceof AgentsError && error.code === "wait_cycle") throw error;
      console.warn("[agents] decision wait edge unavailable:", error instanceof Error ? error.name : "unknown_error");
      return undefined;
    }
  }

  return {
    async ask(ownerId, raw, asker) {
      const input = AskDecisionRequestSchema.parse(raw);
      const at = now();
      const row = await db.transaction().execute(async (trx) => {
        const id = randomUUID();
        await trx.insertInto("agent_decisions").values({
          id, owner_id: ownerId, client_request_id: input.clientRequestId, question: input.question, options: JSON.stringify(input.options),
          state: "open", choice: null, choice_request_id: null, asker_kind: asker.kind,
          workspace_id: asker.kind === "pane" ? asker.workspaceId : null, tab_id: asker.kind === "pane" ? asker.tabId : null,
          expires_at: new Date(at.getTime() + input.timeoutMinutes * 60_000), chosen_at: null, revision: 1, created_at: at,
        }).onConflict((conflict) => conflict.columns(["owner_id", "client_request_id"]).doNothing()).execute();
        const current = await trx.selectFrom("agent_decisions").selectAll().where("owner_id", "=", ownerId)
          .where("client_request_id", "=", input.clientRequestId).executeTakeFirstOrThrow();
        if (current.id !== id) return current;
        await inbox.upsertIn(trx, ownerId, {
          source: SOURCE, sourceRef: id, kind: "decision", title: input.question.slice(0, 80), preview: input.options.join(" · ").slice(0, 180),
          computerId: options.computerId, target: { kind: "decision", decisionId: id }, actions: [{ type: "open", label: "Decide" }],
        });
        await appendAgentEvent(trx, { ownerId, type: "decision.requested", subjectKind: "decision", subjectId: id, revision: 1, payload: { decisionId: id }, at });
        return current;
      });
      options.onChange?.(ownerId);
      return gateFromRow(row);
    },

    async get(ownerId, decisionId) {
      return gateFromRow(await observed(ownerId, await load(db, ownerId, decisionId)));
    },

    async choose(ownerId, decisionId, request) {
      const at = now();
      const result = await db.transaction().execute(async (trx) => {
        const current = await load(trx, ownerId, decisionId);
        if (current.state === "chosen" && current.choice_request_id === request.clientRequestId) return { row: current, replayed: true };
        if (request.optionIndex >= current.options.length) throw new AgentsError("invalid_request");
        const row = await trx.updateTable("agent_decisions").set({
          state: "chosen", choice: request.optionIndex, choice_request_id: request.clientRequestId, chosen_at: at, revision: sql<number>`revision + 1`,
        }).where("owner_id", "=", ownerId).where("id", "=", decisionId).where("state", "=", "open")
          .where("revision", "=", request.revision).where("expires_at", ">", at).returningAll().executeTakeFirst();
        if (!row) {
          // The first read may predate another request's commit: judge by what is stored now.
          const fresh = await load(trx, ownerId, decisionId);
          // An overlapping retry of this same pick saved it: a replay, not a failure.
          if (fresh.state === "chosen" && fresh.choice_request_id === request.clientRequestId) return { row: fresh, replayed: true };
          if (fresh.state === "open" && (fresh.expires_at as Date) <= at) return { row: fresh, replayed: false, due: true };
          throw new AgentsError(fresh.state === "open" && fresh.revision !== request.revision ? "stale_revision" : "conflict");
        }
        await inbox.resolveIn(trx, ownerId, SOURCE, decisionId);
        await appendAgentEvent(trx, { ownerId, type: "decision.chosen", subjectKind: "decision", subjectId: decisionId, revision: row.revision, payload: { decisionId, choice: request.optionIndex }, at });
        return { row, replayed: false };
      });
      if ("due" in result) {
        // Too late: the gate expires now (its own transaction), and the pick is refused.
        await expire(ownerId, decisionId);
        throw new AgentsError("conflict");
      }
      if (!result.replayed) {
        // Exactly once: only the transaction that moved open → chosen types into the pane.
        wake(decisionId);
        options.onChange?.(ownerId);
        await deliver(result.row);
      }
      return { decision: gateFromRow(result.row), replayed: result.replayed };
    },

    async await(ownerId, decisionId, timeoutMs, signal) {
      const first = await observed(ownerId, await load(db, ownerId, decisionId));
      const wait = Math.min(Math.max(0, timeoutMs), DECISION_AWAIT_MAX_MS, Math.max(0, (first.expires_at as Date).getTime() - now().getTime()));
      if (first.state !== "open" || wait === 0 || closed || signal?.aborted) return gateFromRow(first);
      // At capacity the caller is told so (429): an instant "open" would only make it ask again at once.
      if (waiterCount >= MAX_WAITERS) throw new AgentsError("rate_limited");
      let done: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        let set = waiters.get(decisionId);
        if (!set) waiters.set(decisionId, (set = new Set()));
        waiterCount += 1;
        done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          if (set!.delete(done)) waiterCount -= 1;
          if (set!.size === 0 && waiters.get(decisionId) === set) waiters.delete(decisionId);
          resolve();
        };
        const timer = setTimeout(done, wait);
        signal?.addEventListener("abort", done, { once: true });
        set.add(done);
      });
      let edgeId: string | undefined;
      try {
        edgeId = await holdEdge(ownerId, first);
        // Registered first, read again after: a pick, abort or close that landed in between is not missed.
        const current = await load(db, ownerId, decisionId);
        if (current.state !== "open" || closed || signal?.aborted) done();
        await settled;
      } finally {
        done();
        if (edgeId) {
          await options.waitGraph!.release(ownerId, edgeId).catch((error: unknown) => {
            console.warn("[agents] decision wait edge not released:", error instanceof Error ? error.name : "unknown_error");
          });
        }
      }
      return gateFromRow(await observed(ownerId, await load(db, ownerId, decisionId)));
    },

    async sweep(ownerId) {
      const at = now();
      let count = 0;
      // One gate per transaction: each takes its inbox row, then the event-sequence lock, and
      // commits, so it cannot hold the event lock while waiting on another gate's inbox row.
      for (let after = "00000000-0000-0000-0000-000000000000", page = 0; page < SWEEP_MAX_PAGES; page += 1) {
        const due = await db.selectFrom("agent_decisions").select("id").where("owner_id", "=", ownerId).where("state", "=", "open")
          .where("expires_at", "<=", at).where("id", ">", after).orderBy("id").limit(SWEEP_PAGE).execute();
        for (const row of due) {
          try {
            if (await expire(ownerId, row.id)) count += 1;
          } catch (error: unknown) {
            // The next sweep (or the next read of this gate) tries it again.
            console.warn("[agents] decision expiry failed:", error instanceof Error ? error.name : "unknown_error");
          }
        }
        if (due.length < SWEEP_PAGE) break;
        after = due.at(-1)!.id;
      }
      return count;
    },

    close() {
      closed = true;
      for (const id of [...waiters.keys()]) wake(id);
    },
  };
}
