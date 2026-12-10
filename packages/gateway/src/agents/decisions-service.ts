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

type Row = Selectable<AgentDecisionsTable>;
const SOURCE = "decision";
/** Waiters across all gates; past this, a new wait answers at once with the current state. */
const MAX_WAITERS = 256;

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
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): DecisionsService {
  const { db, inbox } = options;
  const now = options.now ?? (() => new Date());
  const waiters = new Map<string, Set<() => void>>();
  let waiterCount = 0;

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
      return gateFromRow(await load(db, ownerId, decisionId));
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
        if (!row) throw new AgentsError(current.state === "open" && current.revision !== request.revision ? "stale_revision" : "conflict");
        await inbox.resolveIn(trx, ownerId, SOURCE, decisionId);
        await appendAgentEvent(trx, { ownerId, type: "decision.chosen", subjectKind: "decision", subjectId: decisionId, revision: row.revision, payload: { decisionId, choice: request.optionIndex }, at });
        return { row, replayed: false };
      });
      if (!result.replayed) {
        // Exactly once: only the transaction that moved open → chosen types into the pane.
        wake(decisionId);
        options.onChange?.(ownerId);
        await deliver(result.row);
      }
      return { decision: gateFromRow(result.row), replayed: result.replayed };
    },

    async await(ownerId, decisionId, timeoutMs, signal) {
      const first = await load(db, ownerId, decisionId);
      const wait = Math.min(Math.max(0, timeoutMs), DECISION_AWAIT_MAX_MS, Math.max(0, (first.expires_at as Date).getTime() - now().getTime()));
      if (first.state !== "open" || wait === 0 || waiterCount >= MAX_WAITERS) return gateFromRow(first);
      await new Promise<void>((resolve) => {
        let set = waiters.get(decisionId);
        if (!set) waiters.set(decisionId, (set = new Set()));
        waiterCount += 1;
        const done = () => {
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
      return gateFromRow(await load(db, ownerId, decisionId));
    },

    async sweep(ownerId) {
      const at = now();
      const rows = await db.transaction().execute(async (trx) => {
        const expired = await trx.updateTable("agent_decisions").set({ state: "expired", revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("state", "=", "open").where("expires_at", "<=", at).returningAll().execute();
        for (const row of expired) {
          await inbox.upsertIn(trx, ownerId, {
            source: SOURCE, sourceRef: row.id, kind: "decision", title: row.question.slice(0, 80), preview: "Expired: nobody picked in time",
            computerId: options.computerId, target: { kind: "decision", decisionId: row.id }, actions: [{ type: "dismiss", label: "Dismiss" }],
          });
          await appendAgentEvent(trx, { ownerId, type: "decision.expired", subjectKind: "decision", subjectId: row.id, revision: row.revision, payload: { decisionId: row.id }, at });
        }
        return expired;
      });
      for (const row of rows) wake(row.id);
      if (rows.length > 0) options.onChange?.(ownerId);
      return rows.length;
    },

    close() {
      for (const id of [...waiters.keys()]) wake(id);
    },
  };
}
