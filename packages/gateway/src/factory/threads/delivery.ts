/**
 * Delivery of people's messages to agents (spec 2730 "Talking to employees" 3).
 *
 * - An agent stage is live on the run: `stage.message` to that employee; the runner types it into the session. A checks command takes no input,
 *   so its messages wait for the next agent stage or a respond step.
 * - Nothing is live: a respond step (`respond.dispatch`, 5 minutes, $1) on the run's employee, or the employee itself for a direct thread. A
 *   direct thread waits while its employee is busy: a stage's replies post to its run's thread.
 * - Messages arriving while one delivery is in flight are batched, in order, into the next one: deliveries are serialized per thread. A batch is
 *   claimed `typed` before its send and returns to `pending` when the relay refuses it, so a runner's `messages_untyped` report that beats the
 *   send's reply is never overwritten.
 */
import {
  ACTIVE_STAGE_RUN_STATUSES, FactoryError, FACTORY_LIMITS, newFactoryId, utf8Bytes,
  type FactoryHarness, type StageRunStatus,
} from "@matrix-os/contracts/factory";
import type { FactoryRelay } from "../relay/types.js";
import type { FactoryDb } from "../store/schema.js";
import type { EmployeeRow, FactoryRepository, MessageRow, RunRow, StageRunRow, ThreadRow } from "../store/repository.js";
import { toRelayMessage, type RespondContextSource } from "./respond-context.js";
import { fitDispatch } from "../coordinator/dispatch.js";

/** Stage statuses with a live agent session that can take typed input. */
const LIVE_STAGE: readonly StageRunStatus[] = ["accepted", "running", "waiting_human"];
/** Stage kinds that run an agent session; a checks stage runs a command that never reads typed input. */
const AGENT_STAGE_KINDS: readonly (string | null)[] = ["implement", "review"];
const MAX_SERIALIZED_THREADS = 1024;
const SWEEP_THREADS = 100;
/** Room left in a relay body for the envelope around the message (headers are separate). */
const RELAY_ENVELOPE_BYTES = 2 * 1024;
const RELAY_MESSAGE_BUDGET = FACTORY_LIMITS.relayBodyBytes - RELAY_ENVELOPE_BYTES;
/**
 * A respond step is budgeted at `respondMinutes`; one still unfinished this long after dispatch (or a batch left claimed this long after its
 * step ended) was lost to a restart or a dropped runner, and its messages go back to pending.
 */
const RESPOND_LOST_MS = (FACTORY_LIMITS.respondMinutes + 5) * 60_000;

/** A message's serialized size in a batch: JSON escaping can grow an 8 KiB body several times. */
const relayBytes = (message: MessageRow) => utf8Bytes(JSON.stringify(toRelayMessage(message))) + 1;
/**
 * The oldest messages that fit in one relay body next to `base` (the message serialized with an empty batch). The first message always goes, so
 * a batch never stalls; the caller fits `base` around that message's serialized size.
 */
export function fitRelayBatch(base: unknown, messages: readonly MessageRow[]): MessageRow[] {
  let bytes = utf8Bytes(JSON.stringify(base));
  const batch: MessageRow[] = [];
  for (const message of messages) {
    const size = relayBytes(message);
    if (batch.length > 0 && bytes + size > RELAY_MESSAGE_BUDGET) break;
    bytes += size;
    batch.push(message);
  }
  return batch;
}

export type DeliveryResult =
  | { state: "idle" }
  | { state: "typed"; stageRunId: string; messageIds: string[] }
  | { state: "respond"; stageRunId: string; messageIds: string[] }
  /** Kept pending: a delivery is in flight, a stage is starting, or nobody can take it yet. */
  | { state: "held"; reason: "in_flight" | "starting" | "no_session" | "no_employee" | "employee_busy" | "no_context" }
  | { state: "retry"; code: "dispatch_unreachable" };

export interface FactoryAgentDelivery {
  /** Deliver a thread's pending messages now (or hold them for the next delivery). */
  deliverPending(threadId: string): Promise<DeliveryResult>;
  /** Fire-and-forget form of `deliverPending` (logs failures). */
  kick(threadId: string): void;
  /** Deliver every thread that still has pending messages (startup and periodic retry). */
  sweep(): Promise<number>;
  start(intervalMs?: number): void;
  stop(): Promise<void>;
}

export interface FactoryAgentDeliveryOptions {
  store: FactoryRepository;
  /** For the sweep query over all threads. */
  db?: FactoryDb;
  relay: FactoryRelay;
  respondContext: RespondContextSource;
  /** A member message reached an agent on a run (intervention). */
  onIntervention?: (runId: string) => Promise<void>;
  log?: (message: string, error?: unknown) => void;
  now?: () => Date;
}

export function createFactoryAgentDelivery(options: FactoryAgentDeliveryOptions): FactoryAgentDelivery {
  const { store, relay } = options;
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-delivery] ${message}`, error instanceof Error ? error.name : ""));
  const now = options.now ?? (() => new Date());
  const chains = new Map<string, Promise<unknown>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let sweeping: Promise<number> | null = null;
  let stopped = false;

  function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = chains.get(key);
    if (!previous && chains.size >= MAX_SERIALIZED_THREADS) return Promise.reject(new FactoryError("rate_limited", 429));
    const next = (previous ?? Promise.resolve()).then(fn, fn);
    const tail = next.then(() => undefined, () => undefined);
    chains.set(key, tail);
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
    return next;
  }

  async function lastRunEmployee(run: RunRow): Promise<EmployeeRow | null> {
    const stages = await store.listStageRuns(run.id);
    const last = stages.filter((stage) => stage.kind === "stage" && stage.employee_id).at(-1);
    const employeeId = last?.employee_id ?? run.pinned_employee_id;
    if (!employeeId) return null;
    return (await store.getEmployee(employeeId)) ?? null;
  }

  async function typeInto(stage: StageRunRow, employee: EmployeeRow, pending: MessageRow[], run: RunRow | null): Promise<DeliveryResult> {
    const base = { type: "stage.message" as const, stageRunId: stage.id, runId: stage.run_id, messages: [] };
    const claimed = await store.setAgentDelivery(fitRelayBatch(base, pending).map((message) => message.id), ["pending"], "typed");
    const messages = pending.filter((message) => claimed.includes(message.id));
    if (messages.length === 0) return { state: "held", reason: "in_flight" };
    const result = await relay.send(employee.runtime_slot, { ...base, messages: messages.map(toRelayMessage) }).catch((error: unknown) => {
      log("stage.message send failed", error);
      return { status: 0 };
    });
    if (result.status < 200 || result.status >= 300) {
      log(`stage.message to ${employee.id} returned ${result.status}; messages stay pending`);
      await store.setAgentDelivery(claimed, ["typed"], "pending");
      return { state: "retry", code: "dispatch_unreachable" };
    }
    await countIntervention(run, messages);
    return { state: "typed", stageRunId: stage.id, messageIds: claimed };
  }

  async function countIntervention(run: RunRow | null, messages: MessageRow[]): Promise<void> {
    if (!run || !options.onIntervention || !messages.some((message) => message.member)) return;
    try {
      await options.onIntervention(run.id);
    } catch (error) {
      log("intervention count failed", error);
    }
  }

  async function respond(thread: ThreadRow, run: RunRow | null, employee: EmployeeRow, pending: MessageRow[]): Promise<DeliveryResult> {
    // One claimed batch per thread: the next is claimed only after the previous step settled its own
    // (a finished step frees the employee before it settles), so a step only ever settles what it was sent.
    const unsettled = await options.db?.selectFrom("factory_thread_messages").select("id").where("thread_id", "=", thread.id)
      .where("agent_delivery", "=", "respond_queued").limit(1).executeTakeFirst();
    if (unsettled) return { state: "held", reason: "in_flight" };
    // Context first: nothing is claimed until the step can be dispatched.
    const context = await options.respondContext.build({ thread, run, employee });
    if (!context) return { state: "held", reason: "no_context" };
    const stageRunId = newFactoryId("stg");
    // Room for the first message as serialized; older digest lines, prior and the card description give way first.
    const base = fitDispatch({
      type: "respond.dispatch" as const, stageRunId, runId: run?.id ?? null, threadId: thread.id, employeeId: employee.id,
      role: context.role, harness: context.harness, model: context.model, accessSource: context.accessSource,
      repo: context.repo, branch: context.branch, card: context.card, threadDigest: context.threadDigest, prior: context.prior,
      messages: [],
      budgets: { maxMinutes: FACTORY_LIMITS.respondMinutes, maxCostUsd: FACTORY_LIMITS.respondCostUsd },
    }, RELAY_MESSAGE_BUDGET - relayBytes(pending[0]!));
    const candidates = fitRelayBatch(base, pending);
    let batch: MessageRow[];
    try {
      // The claim and the step that owns it commit together; a restart before the send is recovered by the sweep.
      const claimed = await store.transaction(async (tx) => {
        const ids = await tx.setAgentDelivery(candidates.map((message) => message.id), ["pending"], "respond_queued");
        if (ids.length === 0) return null;
        await tx.createStageRun({
          id: stageRunId, runId: run?.id ?? null, threadId: thread.id, stageId: "respond", stageKind: null, kind: "respond", attempt: 1,
          employeeId: employee.id, roleId: context.role?.id ?? null, roleVersion: context.role?.version ?? null,
          harness: context.harness as FactoryHarness | null, model: context.model, accessSource: context.accessSource, status: "dispatched",
        }, run ? { type: "respond.dispatched", stageRunId, data: { employeeId: employee.id, messages: ids.length } } : undefined);
        return ids;
      });
      if (!claimed) return { state: "held", reason: "in_flight" };
      batch = candidates.filter((message) => claimed.includes(message.id));
    } catch (error) {
      if (error instanceof FactoryError && (error.code === "employee_busy" || error.code === "stage_already_active")) {
        return { state: "held", reason: "employee_busy" };
      }
      throw error;
    }
    const ids = batch.map((message) => message.id);
    const result = await relay.send(employee.runtime_slot, { ...base, messages: batch.map(toRelayMessage) }, { wake: true });
    if (result.status < 200 || result.status >= 300) {
      log(`respond.dispatch to ${employee.id} returned ${result.status}; messages stay pending`);
      await store.transaction(async (tx) => {
        await tx.updateStageRun(stageRunId, ["dispatched"], { status: "failed", failureCode: "dispatch_unreachable", finishedAt: now() });
        await tx.setAgentDelivery(ids, ["respond_queued"], "pending");
      });
      return { state: "retry", code: "dispatch_unreachable" };
    }
    await countIntervention(run, batch);
    return { state: "respond", stageRunId, messageIds: ids };
  }

  /**
   * Return claimed batches whose respond step was lost: the step is still unfinished long after dispatch (failed here, freeing the employee), or
   * it ended long ago without its batch being settled.
   */
  async function recoverRespondBatches(): Promise<number> {
    if (!options.db) return 0;
    const db = options.db;
    const cutoff = now().getTime() - RESPOND_LOST_MS;
    const threads = await db.selectFrom("factory_thread_messages").select("thread_id").distinct()
      .where("agent_delivery", "=", "respond_queued").limit(SWEEP_THREADS).execute();
    let recovered = 0;
    for (const { thread_id: threadId } of threads) {
      if (stopped) break;
      try {
        const released = await serialized(threadId, async () => {
          const latest = await db.selectFrom("factory_stage_runs").selectAll().where("thread_id", "=", threadId).where("kind", "=", "respond")
            .orderBy("created_at", "desc").limit(1).executeTakeFirst();
          const live = latest && ACTIVE_STAGE_RUN_STATUSES.includes(latest.status as StageRunStatus);
          const since = latest ? new Date((live ? latest.created_at : latest.finished_at ?? latest.created_at) as Date | string).getTime() : 0;
          if (since > cutoff) return false;
          const queued = await db.selectFrom("factory_thread_messages").select("id").where("thread_id", "=", threadId)
            .where("agent_delivery", "=", "respond_queued").limit(FACTORY_LIMITS.undeliveredPerThread).execute();
          await store.transaction(async (tx) => {
            if (latest && live) {
              await tx.updateStageRun(latest.id, [latest.status as StageRunStatus], { status: "failed", failureCode: "stalled", finishedAt: now() },
                latest.run_id ? { type: "respond.failed", data: { code: "stalled" } } : undefined);
            }
            await tx.setAgentDelivery(queued.map((row) => row.id), ["respond_queued"], "pending");
          });
          log(`recovered a lost respond batch on ${threadId}`);
          return true;
        });
        if (released) recovered += 1;
      } catch (error) {
        log("respond batch recovery failed", error);
      }
    }
    return recovered;
  }

  async function deliver(threadId: string): Promise<DeliveryResult> {
    const thread = await store.getThread(threadId);
    if (!thread) return { state: "idle" };
    const pending = await store.pendingAgentMessages(threadId, FACTORY_LIMITS.messageBatch);
    if (pending.length === 0) return { state: "idle" };
    const run = thread.run_id ? (await store.getRun(thread.run_id)) ?? null : null;

    if (thread.kind === "run") {
      if (!run) return { state: "held", reason: "no_context" };
      const active = await store.activeStageRunForRun(run.id);
      if (active) {
        // The runner would accept a checks stage's messages and never type them: they would be marked typed and lost.
        if (!AGENT_STAGE_KINDS.includes(active.stage_kind)) return { state: "held", reason: "no_session" };
        if (!LIVE_STAGE.includes(active.status as StageRunStatus) || !active.employee_id) return { state: "held", reason: "starting" };
        const employee = await store.getEmployee(active.employee_id);
        if (!employee) return { state: "held", reason: "no_employee" };
        return typeInto(active, employee, pending, run);
      }
      const employee = await lastRunEmployee(run);
      if (!employee || employee.status === "retired") return { state: "held", reason: "no_employee" };
      const busy = await store.activeStageRunForEmployee(employee.id);
      if (busy) return { state: "held", reason: busy.thread_id === thread.id ? "in_flight" : "employee_busy" };
      return respond(thread, run, employee, pending);
    }

    if (!thread.employee_id) return { state: "held", reason: "no_employee" };
    const employee = await store.getEmployee(thread.employee_id);
    if (!employee || employee.status === "retired") return { state: "held", reason: "no_employee" };
    // A busy employee answers later in a respond step on this thread: typed into a run stage, the
    // reply would post to that run's thread and this conversation would get no answer.
    const busy = await store.activeStageRunForEmployee(employee.id);
    if (busy) return { state: "held", reason: busy.thread_id === thread.id ? "in_flight" : "employee_busy" };
    return respond(thread, null, employee, pending);
  }

  async function sweepOnce(): Promise<number> {
    if (!options.db) return 0;
    try {
      await recoverRespondBatches();
    } catch (error) {
      log("respond batch recovery failed", error);
    }
    const rows = await options.db.selectFrom("factory_thread_messages").select("thread_id").distinct()
      .where("agent_delivery", "=", "pending").limit(SWEEP_THREADS).execute();
    let delivered = 0;
    for (const row of rows) {
      if (stopped) break;
      try {
        const result = await serialized(row.thread_id, () => deliver(row.thread_id));
        if (result.state === "typed" || result.state === "respond") delivered += 1;
      } catch (error) {
        log("sweep delivery failed", error);
      }
    }
    return delivered;
  }

  return {
    deliverPending: (threadId) => serialized(threadId, () => deliver(threadId)),
    kick: (threadId) => { void serialized(threadId, () => deliver(threadId)).catch((error: unknown) => log("delivery failed", error)); },
    sweep: () => (sweeping ??= sweepOnce().finally(() => { sweeping = null; })),
    start(intervalMs = 30_000) {
      if (timer) return;
      stopped = false;
      timer = setInterval(() => {
        void this.sweep().catch((error: unknown) => log("sweep failed", error));
      }, Math.max(5_000, intervalMs));
      timer.unref?.();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await Promise.allSettled([...chains.values(), sweeping ?? Promise.resolve(0)]);
      chains.clear();
    },
  };
}
