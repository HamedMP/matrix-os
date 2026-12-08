import type { Context, Hono, MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";
import { APP_OS_OPERATIONS, requiredAppOsScope, type AppOsOperation, type AppOsSubscribeName } from "@matrix-os/contracts/app-os";
import { StreamCursorSchema, type StreamFrame, type StreamReplayLog } from "@matrix-os/contracts/public-api";
import type { RequestPrincipal } from "../request-principal.js";
import { publicApiError } from "./errors.js";
import { decideTokenCall } from "./token-admission.js";
import type { PublicApiCaller } from "./routes.js";

/**
 * Owner and token streams for `subscribe` operations (spec 2773 S5) as
 * server-sent events: `GET /api/v1/stream/<operation>?after=<cursor>`.
 * A domain registers a source: its replay log and a live listener. The
 * stream replays from the cursor, or sends one `resync_required`, then goes
 * live, with a heartbeat so clients can tell quiet from gone.
 */
export const STREAM_HEARTBEAT_MS = 15_000;
export const MAX_STREAMS_TOTAL = 1_000;
export const MAX_STREAMS_PER_CALLER = 10;

export interface StreamSource<E = unknown> {
  /** The owner's replay log for this operation. */
  log(principal: RequestPrincipal): StreamReplayLog<E> | null;
  /** Live frames after subscribe; returns an unsubscribe. */
  subscribe(principal: RequestPrincipal, listener: (frame: StreamFrame<E> & { type: "event" }) => void): () => void;
}

const sources = new Map<AppOsSubscribeName, StreamSource>();
export function registerStreamSource<E>(operation: AppOsSubscribeName, source: StreamSource<E>): void {
  if (sources.has(operation)) throw new Error(`A stream source for ${operation} is already registered`);
  sources.set(operation, source as StreamSource);
}
export function clearStreamSources(): void {
  sources.clear();
}

export function mountPublicStreams(routes: Hono, options: {
  guards: readonly [MiddlewareHandler, MiddlewareHandler];
  callerOf(context: Context): PublicApiCaller;
  runtimeSlot: string;
  heartbeatMs?: number;
}) {
  const open = new Map<string, number>();
  let total = 0;
  const closers = new Set<() => void>();
  /** Open stream closers per token id, so a revocation ends that token's streams at once. */
  const byToken = new Map<string, Set<() => void>>();

  routes.get("/stream/:operation", options.guards[0], options.guards[1], async (context) => {
    const name = context.req.param("operation") ?? "";
    const operation = (APP_OS_OPERATIONS as Record<string, AppOsOperation>)[name];
    const source = sources.get(name as AppOsSubscribeName);
    if (!operation || operation.kind !== "subscribe" || !source) return publicApiError(context, "not_found");
    const after = context.req.query("after");
    if (after !== undefined && !StreamCursorSchema.safeParse(after).success) return publicApiError(context, "invalid_request");
    const caller = options.callerOf(context);
    const scope = requiredAppOsScope(name as AppOsSubscribeName, { ...(after ? { after } : {}) });
    if (caller.kind === "token" && !decideTokenCall({ claims: caller.claims, operation: name, scope, runtimeSlot: options.runtimeSlot }).allowed) {
      return publicApiError(context, "denied");
    }
    const key = caller.kind === "token" ? caller.claims.tid : `owner:${caller.principal.userId}`;
    if (total >= MAX_STREAMS_TOTAL || (open.get(key) ?? 0) >= MAX_STREAMS_PER_CALLER) return publicApiError(context, "busy");
    const log = source.log(caller.principal);
    if (!log) return publicApiError(context, "unavailable");

    total += 1;
    open.set(key, (open.get(key) ?? 0) + 1);
    context.header("Cache-Control", "no-store");
    return streamSSE(context, async (stream) => {
      let closed = false;
      let resolveDone: () => void = () => undefined;
      const done = new Promise<void>((resolve) => { resolveDone = resolve; });
      const close = () => { if (!closed) { closed = true; resolveDone(); } };
      closers.add(close);
      const tokenId = caller.kind === "token" ? caller.claims.tid : null;
      if (tokenId) {
        const set = byToken.get(tokenId) ?? new Set<() => void>();
        set.add(close);
        byToken.set(tokenId, set);
      }
      stream.onAbort(close);
      // A token stream ends when its access JWT does; the client resumes with a fresh one (spec 2773 K4).
      const expiresIn = caller.kind === "token" && caller.claims.exp ? caller.claims.exp * 1000 - Date.now() : null;
      const expiry = expiresIn !== null ? setTimeout(close, Math.max(0, expiresIn)) : null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: () => void = () => undefined;
      const write = (event: string, data: string) => {
        if (closed) return;
        stream.writeSSE({ event, data }).catch((error: unknown) => {
          console.warn("[public-api] stream write failed", error instanceof Error ? error.name : "UnknownError");
          close();
        });
      };
      const send = (frame: StreamFrame<unknown>) => write(frame.type, JSON.stringify(frame));
      try {
        // Subscribe before replaying, holding live frames, so nothing falls between the two.
        const held: (StreamFrame<unknown> & { type: "event" })[] = [];
        let live = false;
        unsubscribe = source.subscribe(caller.principal, (frame) => {
          if (live) send(frame);
          else if (held.length < 1_000) held.push(frame);
          else close();
        });
        const replay = log.since(after);
        let lastSeq = 0;
        if (replay.kind === "resync_required") send({ type: "resync_required" });
        else for (const frame of replay.frames) { send(frame); lastSeq = frame.seq; }
        for (const frame of held) if (frame.seq > lastSeq) send(frame);
        live = true;
        heartbeat = setInterval(() => write("heartbeat", "{}"), options.heartbeatMs ?? STREAM_HEARTBEAT_MS);
        await done;
      } catch (error: unknown) {
        console.warn("[public-api] stream failed", error instanceof Error ? error.name : "UnknownError");
        close();
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        if (expiry) clearTimeout(expiry);
        closers.delete(close);
        if (tokenId) {
          const set = byToken.get(tokenId);
          set?.delete(close);
          if (set && set.size === 0) byToken.delete(tokenId);
        }
        unsubscribe();
        total -= 1;
        const left = (open.get(key) ?? 1) - 1;
        if (left <= 0) open.delete(key); else open.set(key, left);
      }
    });
  });

  return {
    /** Ends every stream (gateway shutdown); clients resume from their cursor elsewhere. */
    closeAll() {
      for (const close of [...closers]) close();
      closers.clear();
    },
    openCount: () => total,
    /** Ends every stream of these tokens (revocation push, spec 2773 K4). */
    closeTokenStreams(tokenIds: readonly string[]) {
      for (const id of tokenIds) for (const close of [...(byToken.get(id) ?? [])]) close();
    },
  };
}
