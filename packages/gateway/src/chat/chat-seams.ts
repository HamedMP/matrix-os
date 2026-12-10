import { sql, type Kysely } from "kysely";
import type { ChatOutboxEvent, ChatOwner } from "./records.js";

/**
 * Chat seams other workstreams build on (spec 2783 D3), all observed from committed chat outbox events so no
 * orchestration file changes:
 * - run settled (WS-16 activation, WS-15 usage): once per run, with the real tool-call count;
 * - turn boundary (WS-15 lifecycle prompts): when a turn is admitted;
 * - ChatEphemeralContextPort (WS-13 messaging): run-scoped context held only in memory, dropped when the run settles,
 *   and pull sources read for one owner, chat and run. Both are data for that run and are never stored: they travel
 *   beside the prompt (CanonicalProviderRunInput.ephemeralContext) and only to a harness that declares a transient
 *   channel, because every harness keeps its prompts in a transcript or resume history.
 * Listener failures are isolated and logged; they never affect a run.
 */
export interface ChatRunSettled {
  owner: ChatOwner; chatId: string; runId: string; outcome: "completed" | "failed" | "aborted"; toolCalls: number; settledAt: string;
}
export interface ChatTurnBoundary { owner: ChatOwner; chatId: string; settledAt: string }

export type ChatEphemeralSource = "slack";
export interface ChatEphemeralEntry { source: string; text: string }

/** One run of one chat of one owner; a run id or request id alone never selects context. */
export interface ChatEphemeralRunScope { owner: ChatOwner; chatId: string; runId: string }
/** What a source is asked for. A clientRequestId is unique only within its chat, so match on chatId too. */
export interface ChatEphemeralRequest extends ChatEphemeralRunScope { turnId: string; clientRequestId: string }
type ChatEphemeralRead = (request: ChatEphemeralRequest) => string | null | Promise<string | null>;

export interface ChatEphemeralContextPort {
  /** Hold context for one run; never written to any table. Replaces an earlier value for the run. */
  put(scope: ChatEphemeralRunScope, context: Readonly<Record<string, string>>): void;
  get(scope: ChatEphemeralRunScope): Readonly<Record<string, string>> | undefined;
  /**
   * A source (WS-13 Slack) the Chat reads for each admitted request of a transient-capable harness.
   * Its text reaches the model as data for that run only and is never stored. Returns an unregister function.
   */
  registerSource(source: ChatEphemeralSource, read: ChatEphemeralRead): () => void;
  /** What the run receives: held context, then every source's text for the run's request. Never throws. */
  forRun(owner: ChatOwner, run: { id: string; chatId: string; turnId: string }): Promise<readonly ChatEphemeralEntry[]>;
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
  const sources = new Set<{ source: ChatEphemeralSource; read: ChatEphemeralRead }>();
  let closed = false;
  const scopeKey = (scope: ChatEphemeralRunScope) => JSON.stringify([scope.owner.type, scope.owner.ownerId, scope.chatId, scope.runId]);

  const sweep = () => {
    const cutoff = now() - EPHEMERAL_TTL_MS;
    for (const [key, entry] of ephemeral) if (entry.at < cutoff) ephemeral.delete(key);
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

  /** The turn's request id, only for a turn of this chat, held by this owner. */
  const clientRequestIdFor = async (owner: ChatOwner, chatId: string, turnId: string): Promise<string | null> => {
    try {
      const row = await sql<{ id: string }>`SELECT t.client_request_id AS id FROM chat_turns t JOIN chats c ON c.id = t.chat_id
        WHERE t.id = ${turnId} AND t.chat_id = ${chatId} AND c.owner_type = ${owner.type} AND c.owner_id = ${owner.ownerId}`.execute(options.db);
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
      ephemeral.delete(scopeKey({ owner, chatId: event.chatId, runId }));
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
    put(scope, context) {
      if (closed) return;
      if (new TextEncoder().encode(JSON.stringify(context)).byteLength > EPHEMERAL_MAX_BYTES) throw new Error("Ephemeral context too large");
      sweep();
      const key = scopeKey(scope);
      ephemeral.delete(key);
      if (ephemeral.size >= EPHEMERAL_MAX_RUNS) ephemeral.delete(ephemeral.keys().next().value!);
      ephemeral.set(key, { value: Object.freeze({ ...context }), at: now() });
    },
    get(scope) {
      const key = scopeKey(scope);
      const entry = ephemeral.get(key);
      if (!entry) return undefined;
      if (entry.at < now() - EPHEMERAL_TTL_MS) { ephemeral.delete(key); return undefined; }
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
      const scope = { owner, chatId: run.chatId, runId: run.id };
      const entries: ChatEphemeralEntry[] = Object.entries(ephemeralContext.get(scope) ?? {}).map(([source, text]) => ({ source, text }));
      if (sources.size) {
        const clientRequestId = await clientRequestIdFor(owner, run.chatId, run.turnId);
        if (clientRequestId) for (const { source, read } of [...sources]) {
          const text = await readSource(source, () => read({ ...scope, turnId: run.turnId, clientRequestId }));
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
