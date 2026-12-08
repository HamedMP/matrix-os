import { sql, type Kysely } from "kysely";
import type { ChatOutboxEvent, ChatOwner } from "./records.js";

/**
 * Chat seams other workstreams build on (spec 2783 D3), all observed from committed chat outbox events so no
 * orchestration file changes:
 * - run settled (WS-16 activation, WS-15 usage): once per run, with the real tool-call count;
 * - turn boundary (WS-15 lifecycle prompts): when a turn is admitted;
 * - ChatEphemeralContextPort (WS-13 messaging): run-scoped context held only in memory, dropped when the run settles,
 *   and pull sources read by the turn's clientRequestId; both reach the prompt as data and are never stored.
 * Listener failures are isolated and logged; they never affect a run.
 */
export interface ChatRunSettled {
  owner: ChatOwner; chatId: string; runId: string; outcome: "completed" | "failed" | "aborted"; toolCalls: number; settledAt: string;
}
export interface ChatTurnBoundary { owner: ChatOwner; chatId: string; settledAt: string }

export type ChatEphemeralSource = "slack";
export interface ChatEphemeralEntry { source: string; text: string }

export interface ChatEphemeralContextPort {
  /** Hold context for one run; never written to any table. Replaces an earlier value for the run. */
  put(runId: string, context: Readonly<Record<string, string>>): void;
  get(runId: string): Readonly<Record<string, string>> | undefined;
  /**
   * A source (WS-13 Slack) the Chat reads for each admitted request, keyed by the turn's clientRequestId.
   * Its text reaches the model as data for that run only and is never stored. Returns an unregister function.
   */
  registerSource(source: ChatEphemeralSource, read: (clientRequestId: string) => string | null | Promise<string | null>): () => void;
  /** What the run's prompt receives: held context, then every source's text for the run's request. Never throws. */
  forRun(owner: ChatOwner, run: { id: string; turnId: string }): Promise<readonly ChatEphemeralEntry[]>;
}

export const SEAM_MAX_LISTENERS = 32;
export const SEAM_SETTLED_MEMORY = 1_000;
export const EPHEMERAL_MAX_RUNS = 256;
export const EPHEMERAL_TTL_MS = 30 * 60_000;
const EPHEMERAL_MAX_BYTES = 16 * 1024;
const EPHEMERAL_PROMPT_MAX_BYTES = 32 * 1024;
const EPHEMERAL_SOURCE_TIMEOUT_MS = 2_000;

function clipBytes(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= max) return text;
  return new TextDecoder().decode(bytes.subarray(0, max)).replace(/\uFFFD+$/u, "");
}

type Listener<T> = (value: T) => void | Promise<void>;
const OUTCOMES = { "run.completed": "completed", "run.failed": "failed", "run.aborted": "aborted" } as const;

function addListener<T>(set: Set<Listener<T>>, listener: Listener<T>): () => void {
  if (set.size >= SEAM_MAX_LISTENERS) throw new Error("Too many chat seam listeners");
  set.add(listener);
  return () => { set.delete(listener); };
}

async function notify<T>(set: Set<Listener<T>>, value: T, label: string): Promise<void> {
  for (const listener of [...set]) {
    try { await listener(value); }
    catch (error: unknown) { console.warn(`[chat/seams] ${label} listener failed:`, error instanceof Error ? error.name : "UnknownError"); }
  }
}

export function createChatSeams(options: {
  db: Kysely<unknown>;
  addOutboxObserver(observer: (input: { owner: ChatOwner; event: ChatOutboxEvent }) => void): { dispose(): void };
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const settledListeners = new Set<Listener<ChatRunSettled>>();
  const boundaryListeners = new Set<Listener<ChatTurnBoundary>>();
  /** Outbox delivery may repeat an event; a run is reported once. Bounded FIFO. */
  const settled = new Set<string>();
  const ephemeral = new Map<string, { value: Readonly<Record<string, string>>; at: number }>();
  const sources = new Set<{ source: ChatEphemeralSource; read: (clientRequestId: string) => string | null | Promise<string | null> }>();
  let closed = false;

  const sweep = () => {
    const cutoff = now() - EPHEMERAL_TTL_MS;
    for (const [runId, entry] of ephemeral) if (entry.at < cutoff) ephemeral.delete(runId);
  };

  const toolCalls = async (runId: string): Promise<number> => {
    // Live adapters journal tools as run activities; imported chats keep legacy tool_request parts. A tool is
    // counted once however many times its activity is updated; phases, reasoning and plans are not tools.
    const row = await sql<{ count: string }>`SELECT count(*)::text AS count FROM (
      SELECT coalesce(e.event->>'activityId', e.event->>'toolCallId') AS id FROM chat_run_events e
        WHERE e.run_id = ${runId} AND ((e.event->>'type' = 'agent.activity' AND e.event->>'kind' NOT IN ('phase', 'reasoning', 'plan'))
          OR e.event->>'type' = 'tool.progress')
      UNION
      SELECT part->>'toolCallId' FROM chat_messages m,
        LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.parts) = 'array' THEN m.parts ELSE '[]'::jsonb END) part
        WHERE m.run_id = ${runId} AND part->>'type' = 'tool_request') tools WHERE id IS NOT NULL`.execute(options.db);
    return Number(row.rows[0]?.count ?? 0);
  };

  /** The turn's request id, only for a turn of a chat this owner holds. */
  const clientRequestIdFor = async (owner: ChatOwner, turnId: string): Promise<string | null> => {
    try {
      const row = await sql<{ id: string }>`SELECT t.client_request_id AS id FROM chat_turns t JOIN chats c ON c.id = t.chat_id
        WHERE t.id = ${turnId} AND c.owner_type = ${owner.type} AND c.owner_id = ${owner.ownerId}`.execute(options.db);
      return row.rows[0]?.id ?? null;
    } catch (error: unknown) {
      console.warn("[chat/seams] Ephemeral request lookup failed:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  };
  const readSource = async (source: string, read: () => string | null | Promise<string | null>): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const text = await Promise.race([Promise.resolve().then(read), new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), EPHEMERAL_SOURCE_TIMEOUT_MS);
      })]);
      return typeof text === "string" && text.trim() ? text : null;
    } catch (error: unknown) {
      console.warn(`[chat/seams] Ephemeral source ${source} failed:`, error instanceof Error ? error.name : "UnknownError");
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const observer = options.addOutboxObserver(({ owner, event }) => {
    if (closed) return;
    const outcome = OUTCOMES[event.eventType as keyof typeof OUTCOMES];
    if (outcome) {
      const runId = typeof event.payload.runId === "string" ? event.payload.runId : null;
      if (!runId || settled.has(runId)) return;
      settled.add(runId);
      if (settled.size > SEAM_SETTLED_MEMORY) settled.delete(settled.values().next().value!);
      ephemeral.delete(runId);
      if (settledListeners.size === 0) return;
      void toolCalls(runId).then((count) => notify(settledListeners, {
        owner, chatId: event.chatId, runId, outcome, toolCalls: count, settledAt: event.createdAt,
      }, "run-settled")).catch((error: unknown) => {
        console.warn("[chat/seams] Run-settled count failed:", error instanceof Error ? error.name : "UnknownError");
      });
      return;
    }
    if (event.eventType === "turn.accepted" && boundaryListeners.size > 0) {
      void notify(boundaryListeners, { owner, chatId: event.chatId, settledAt: event.createdAt }, "turn-boundary");
    }
  });

  const ephemeralContext: ChatEphemeralContextPort = {
    put(runId, context) {
      if (closed) return;
      if (new TextEncoder().encode(JSON.stringify(context)).byteLength > EPHEMERAL_MAX_BYTES) throw new Error("Ephemeral context too large");
      sweep();
      ephemeral.delete(runId);
      if (ephemeral.size >= EPHEMERAL_MAX_RUNS) ephemeral.delete(ephemeral.keys().next().value!);
      ephemeral.set(runId, { value: Object.freeze({ ...context }), at: now() });
    },
    get(runId) {
      const entry = ephemeral.get(runId);
      if (!entry) return undefined;
      if (entry.at < now() - EPHEMERAL_TTL_MS) { ephemeral.delete(runId); return undefined; }
      return entry.value;
    },
    registerSource(source, read) {
      if (sources.size >= SEAM_MAX_LISTENERS) throw new Error("Too many ephemeral context sources");
      const entry = { source, read };
      sources.add(entry);
      return () => { sources.delete(entry); };
    },
    async forRun(owner, run) {
      if (closed) return [];
      const entries: ChatEphemeralEntry[] = Object.entries(ephemeralContext.get(run.id) ?? {}).map(([source, text]) => ({ source, text }));
      if (sources.size) {
        const requestId = await clientRequestIdFor(owner, run.turnId);
        if (requestId) for (const { source, read } of [...sources]) {
          const text = await readSource(source, () => read(requestId));
          if (text) entries.push({ source, text });
        }
      }
      let budget = EPHEMERAL_PROMPT_MAX_BYTES;
      const bounded: ChatEphemeralEntry[] = [];
      for (const entry of entries) {
        const text = clipBytes(entry.text, Math.min(EPHEMERAL_MAX_BYTES, budget));
        if (!text) break;
        budget -= new TextEncoder().encode(text).byteLength;
        bounded.push({ source: entry.source, text });
      }
      return bounded;
    },
  };

  return {
    onRunSettled: (listener: Listener<ChatRunSettled>) => addListener(settledListeners, listener),
    onTurnBoundary: (listener: Listener<ChatTurnBoundary>) => addListener(boundaryListeners, listener),
    ephemeralContext,
    /** Shutdown: stop observing and drop every listener and held context. */
    close() {
      closed = true;
      observer.dispose();
      settledListeners.clear();
      boundaryListeners.clear();
      ephemeral.clear();
      sources.clear();
      settled.clear();
    },
  };
}
export type ChatSeams = ReturnType<typeof createChatSeams>;
