/**
 * The runner's inbox and outbox (spec 2730 "Runner" 1, 8; "Failure modes"):
 * a dispatch is recorded once by stage run id, and every event goes through
 * the outbox with its own `seq` so the coordinator applies each one once and
 * in order. The outbox retries with backoff up to 10 minutes while the main
 * computer is away; events of one stage run are sent strictly in order.
 */
import type { FactoryRelayMessage, FactoryRelayMessageOf, StageEventBody } from "@matrix-os/contracts/factory";
import type { FactoryRepository, InboxRow, InboxStatus } from "../store/repository.js";
import type { FactoryRelay } from "../relay/types.js";

export type InboxMessage = FactoryRelayMessageOf<"stage.dispatch"> | FactoryRelayMessageOf<"respond.dispatch">;

/** What the inbox keeps per stage run: the dispatch and who sent it. */
export interface InboxEntry {
  message: InboxMessage;
  origin: { slot: string };
}

const FLUSH_MS = 5_000;
const MAX_BACKOFF_MS = 10 * 60_000;

export function backoffMs(attempts: number): number {
  return Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(attempts, 10));
}

export function inboxEntry(row: InboxRow): InboxEntry {
  return row.message as InboxEntry;
}

export interface FactoryInbox {
  /** Record a dispatch once; a fresh one queues its `accepted` event in the same transaction. */
  receive(message: InboxMessage, origin: { slot: string }): Promise<{ fresh: boolean; row: InboxRow }>;
  get(stageRunId: string): Promise<InboxEntry | undefined>;
  transition(stageRunId: string, from: readonly InboxStatus[], patch: { status?: InboxStatus; terminalRef?: string | null }): Promise<boolean>;
  unfinished(): Promise<Array<{ row: InboxRow; entry: InboxEntry }>>;
  /** Received or running (not cancelled, finished or failed). */
  isOpen(stageRunId: string): Promise<boolean>;
  emit(stageRunId: string, event: StageEventBody): Promise<void>;
  /** Move an open row to its final status and queue its terminal event in one transaction (false when it already ended). */
  end(stageRunId: string, from: readonly InboxStatus[], status: InboxStatus, event: StageEventBody): Promise<boolean>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export function createFactoryInbox(options: {
  store: FactoryRepository;
  relay: FactoryRelay;
  now?: () => Date;
  log?: (message: string, error?: unknown) => void;
  flushMs?: number;
}): FactoryInbox {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-runner] ${message}`, error instanceof Error ? error.name : ""));
  let flushing: Promise<void> | null = null;
  let again = false;
  let closed = false;
  const timer = setInterval(() => { void flush(); }, options.flushMs ?? FLUSH_MS);
  timer.unref?.();

  // Stage runs whose oldest event is waiting for a retry: later events wait too (bounded, oldest out).
  const waiting = new Map<string, number>();
  function wait(stageRunId: string, until: number): void {
    waiting.delete(stageRunId);
    waiting.set(stageRunId, until);
    while (waiting.size > 256) waiting.delete(waiting.keys().next().value!);
  }

  async function flushOnce(): Promise<void> {
    const due = await options.store.outboxDue(100);
    const blocked = new Set<string>();
    for (const row of due) {
      if (closed) return;
      const until = waiting.get(row.stage_run_id);
      if (until !== undefined && until > now().getTime()) blocked.add(row.stage_run_id);
      // Later events of a stage run wait until the earlier one was accepted, so the coordinator sees them in order.
      if (blocked.has(row.stage_run_id)) continue;
      const entry = await options.store.inboxGet(row.stage_run_id);
      const target = entry ? inboxEntry(entry).origin.slot : null;
      if (!target) {
        await options.store.outboxDelete(row.id);
        continue;
      }
      const result = await options.relay.send(target, row.message as FactoryRelayMessage);
      if (result.status >= 200 && result.status < 300) {
        waiting.delete(row.stage_run_id);
        await options.store.outboxDelete(row.id);
        continue;
      }
      // 400/403/404/413: the coordinator will never accept this event; keeping it would block the rest.
      if ([400, 403, 404, 413].includes(result.status)) {
        log(`coordinator refused a ${row.event_kind} event (${result.status}); dropping it`);
        await options.store.outboxDelete(row.id);
        continue;
      }
      // Unreachable, rate limited, or 409 (a gap: an earlier event is still on its way): back off.
      blocked.add(row.stage_run_id);
      const next = now().getTime() + backoffMs(Number(row.attempts));
      wait(row.stage_run_id, next);
      await options.store.outboxRetryLater(row.id, new Date(next));
    }
  }

  function flush(): Promise<void> {
    if (closed) return Promise.resolve();
    if (flushing) { again = true; return flushing; }
    flushing = (async () => {
      do {
        again = false;
        try {
          await flushOnce();
        } catch (error: unknown) {
          log("outbox flush failed", error);
        }
      } while (again && !closed);
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /** The seq and its outbox row commit together, so a failure never leaves a gap the coordinator would wait on. */
  async function append(store: FactoryRepository, stageRunId: string, event: StageEventBody): Promise<void> {
    const row = await store.inboxGet(stageRunId);
    if (!row) throw new Error("Factory inbox row is missing");
    const entry = inboxEntry(row);
    const seq = await store.nextEventSeq(stageRunId);
    const message: FactoryRelayMessage = {
      type: "stage.event", stageRunId, runId: entry.message.runId, employeeId: entry.message.employeeId, seq, at: now().toISOString(), event,
    };
    await store.outboxAppend({ stageRunId, seq, eventKind: event.kind, message });
  }

  return {
    async receive(message, origin) {
      // A row without its event would turn every retry into a duplicate that never starts.
      const received = await options.store.transaction(async (store) => {
        const inserted = await store.inboxInsert(message.stageRunId, message.type === "respond.dispatch" ? "respond" : "stage", { message, origin } satisfies InboxEntry);
        if (inserted.fresh) await append(store, message.stageRunId, { kind: "accepted" });
        return inserted;
      });
      if (received.fresh) void flush();
      return received;
    },
    async get(stageRunId) {
      const row = await options.store.inboxGet(stageRunId);
      return row ? inboxEntry(row) : undefined;
    },
    async transition(stageRunId, from, patch) {
      return Boolean(await options.store.inboxUpdate(stageRunId, from, patch));
    },
    async isOpen(stageRunId) {
      const row = await options.store.inboxGet(stageRunId);
      return row?.status === "received" || row?.status === "running";
    },
    async unfinished() {
      return (await options.store.inboxUnfinished()).map((row) => ({ row, entry: inboxEntry(row) }));
    },
    async emit(stageRunId, event) {
      await options.store.transaction((store) => append(store, stageRunId, event));
      void flush();
    },
    async end(stageRunId, from, status, event) {
      // A crash between the status and the event would leave an ended row whose result never leaves.
      const ended = await options.store.transaction(async (store) => {
        if (!await store.inboxUpdate(stageRunId, from, { status })) return false;
        await append(store, stageRunId, event);
        return true;
      });
      if (ended) void flush();
      return ended;
    },
    flush,
    async close() {
      closed = true;
      clearInterval(timer);
      await flushing?.catch((error: unknown) => { log("outbox flush failed on close", error); });
    },
  };
}
