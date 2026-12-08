import type { HttpBindings } from "@hono/node-server";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { requiredAppOsScope } from "@matrix-os/contracts/app-os";
import {
  isPublicSseStreamName, parseStreamCursor, PUBLIC_SSE_STREAMS, type PublicSseInput, type PublicSseStreamName, type StreamFrame, type StreamReplayLog,
} from "@matrix-os/contracts/public-api";
import type { RequestPrincipal } from "../request-principal.js";
import { publicApiError, publicApiFailureResponse } from "./errors.js";
import type { PublicApiCaller } from "./routes.js";
import { createStreamSubscriber, type EventFrame } from "./stream-subscriber.js";
import { isApiTokenRevoked } from "./token-auth.js";
import { logAuditWriteFailure, type TokenCallAuditor } from "./token-call-audit.js";

export const STREAM_HEARTBEAT_MS = 15_000;
const STREAM_STALL_MS = 45_000;
const REPLAY_PAGE_SIZE = 32;
const MAX_STREAM_QUERY_LENGTH = 1_024;
export const MAX_STREAMS_TOTAL = 1_000;
export const MAX_STREAMS_PER_CALLER = 10;

type StreamInput = PublicSseInput<PublicSseStreamName>;

export interface StreamSource<E = unknown> {
  log(principal: RequestPrincipal): StreamReplayLog<E> | null;
  subscribe(principal: RequestPrincipal, listener: (frame: EventFrame<E>) => void, end: () => void): () => void | Promise<void>;
  matches?(input: StreamInput, event: E): boolean;
}

// One source per declared SSE operation. Registrations are released on gateway shutdown.
const sources = new Map<PublicSseStreamName, StreamSource>();
export function registerStreamSource<E>(operation: PublicSseStreamName, source: StreamSource<E>): () => void {
  if (!isPublicSseStreamName(operation) || sources.has(operation)) throw new Error(`Invalid or duplicate stream source: ${operation}`);
  const registered = source as StreamSource;
  sources.set(operation, registered);
  return () => { if (sources.get(operation) === registered) sources.delete(operation); };
}
export function clearStreamSources(): void {
  sources.clear();
}

function parseInput(context: Context, operation: PublicSseStreamName) {
  const search = new URL(context.req.url).search;
  if (search.length > MAX_STREAM_QUERY_LENGTH) return null;
  const query = new URLSearchParams(search);
  const keys = [...query.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const parsed = PUBLIC_SSE_STREAMS[operation].input.safeParse(Object.fromEntries(query));
  return parsed.success ? parsed.data : null;
}

function* replayFrames(
  log: StreamReplayLog<unknown>,
  after: string | undefined,
  head: string,
  matches: (event: unknown) => boolean,
): Iterable<StreamFrame<unknown>> {
  if (after === undefined) {
    yield { type: "cursor", cursor: head };
    return;
  }
  const through = parseStreamCursor(head)!.seq;
  if ((parseStreamCursor(after)?.seq ?? Infinity) > through) {
    yield { type: "resync_required" };
    return;
  }
  let cursor = after;
  for (;;) {
    const replay = log.since(cursor, REPLAY_PAGE_SIZE);
    if (replay.kind === "resync_required") {
      yield { type: "resync_required" };
      return;
    }
    for (const frame of replay.frames) {
      if (frame.seq > through) return;
      if (matches(frame.event)) yield frame;
      if (frame.seq === through) return;
      cursor = frame.cursor;
    }
    if (replay.frames.length < REPLAY_PAGE_SIZE) return;
  }
}

export function mountPublicStreams(routes: Hono, options: {
  guards: readonly [MiddlewareHandler, MiddlewareHandler];
  callerOf(context: Context): PublicApiCaller;
  auditTokenCall: TokenCallAuditor;
  heartbeatMs?: number;
}) {
  type Subscriber = ReturnType<typeof createStreamSubscriber>;
  // The global and per-caller caps count connections until their cleanup settles.
  const subscribers = new Set<{ key: string; tokenId: string | undefined; expiresAt: number; stream: Subscriber }>();
  const heartbeatMs = options.heartbeatMs ?? STREAM_HEARTBEAT_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let heartbeatAt = 0;
  let stopped = false;

  function sweep(now: number) {
    for (const { stream, expiresAt } of subscribers) {
      if (now >= expiresAt || now - stream.lastProgress >= STREAM_STALL_MS) stream.end();
    }
  }

  function tick() {
    const now = Date.now();
    sweep(now);
    if (now < heartbeatAt) return;
    heartbeatAt = now + heartbeatMs;
    for (const { stream } of subscribers) stream.heartbeat();
  }

  routes.get("/stream/:operation", options.guards[0], options.guards[1], async (context) => {
    const name = context.req.param("operation");
    if (!isPublicSseStreamName(name)) return publicApiError(context, "not_found");
    const input = parseInput(context, name);
    if (!input) return publicApiError(context, "invalid_request");
    const caller = options.callerOf(context);
    const audit = caller.kind === "token"
      ? await options.auditTokenCall(caller, name, input, requiredAppOsScope(name, input))
      : null;
    if (audit && !audit.ok) return publicApiFailureResponse(context, audit);
    const tokenId = caller.kind === "token" ? caller.claims.tid : undefined;
    const expiresAt = caller.kind === "token" && caller.claims.exp !== undefined ? caller.claims.exp * 1_000 : Infinity;
    if (audit && tokenId && isApiTokenRevoked(tokenId)) {
      await audit.log.record(audit.entry, "denied", "denied").catch(logAuditWriteFailure);
      return publicApiError(context, "denied");
    }
    const source = sources.get(name);
    const signal = context.req.raw.signal;
    if (!source || stopped || signal.aborted || Date.now() >= expiresAt) return publicApiError(context, "unavailable");
    const key = tokenId ? `token:${tokenId}` : `owner:${caller.principal.userId}`;
    sweep(Date.now());
    let forCaller = 0;
    for (const subscriber of subscribers) if (subscriber.key === key) forCaller += 1;
    if (subscribers.size >= MAX_STREAMS_TOTAL || forCaller >= MAX_STREAMS_PER_CALLER) return publicApiError(context, "busy");

    let stream: Subscriber | undefined;
    try {
      const log = source.log(caller.principal);
      if (!log) return publicApiError(context, "unavailable");
      const matches = (event: unknown) => source.matches?.(input, event) ?? true;
      // Bound the replay at the head observed immediately before attaching live.
      // Pull pages from the domain log as the reader drains the response.
      const head = log.head();
      let expiry: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void | Promise<void>) | undefined;
      const outgoing = (context.env as HttpBindings | undefined)?.outgoing;
      const active: Subscriber = createStreamSubscriber({
        signal,
        replay: replayFrames(log, input.after, head, matches),
        async cleanup() {
          clearTimeout(expiry);
          try { await unsubscribe?.(); }
          finally {
            subscribers.delete(subscriber);
            if (subscribers.size === 0) {
              clearInterval(timer);
              timer = undefined;
            }
          }
        },
        onBackpressureClose() {
          // node-server waits for drain before pulling EOF. End a blocked socket directly.
          if (outgoing?.writableNeedDrain) outgoing.destroy();
        },
      });
      stream = active;
      const subscriber = { key, tokenId, expiresAt, stream: active };
      subscribers.add(subscriber);
      if (Number.isFinite(expiresAt)) {
        expiry = setTimeout(active.end, Math.min(2_147_483_647, Math.max(0, expiresAt - Date.now())));
        expiry.unref();
      }
      timer ??= setInterval(tick, Math.min(heartbeatMs, 1_000));
      timer.unref();
      unsubscribe = source.subscribe(caller.principal, (frame) => {
        if (matches(frame.event)) active.send(frame);
      }, active.end);
      if (audit && !active.closed) await audit.log.record(audit.entry, "ok");
      if (active.closed) return publicApiError(context, "unavailable");

      context.header("Content-Type", "text/event-stream; charset=UTF-8");
      context.header("Cache-Control", "no-store");
      if (name === "views.events") context.header("X-Accel-Buffering", "no");
      return context.body(active.body);
    } catch (error: unknown) {
      console.warn("[public-api] stream open failed", error instanceof Error ? error.name : "UnknownError");
      await stream?.end();
      return publicApiError(context, "unavailable");
    }
  });

  return {
    async closeAll() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      await Promise.all([...subscribers].map(({ stream }) => stream.end()));
    },
    openCount: () => subscribers.size,
    closeTokenStreams(tokenIds: readonly string[]) {
      for (const { tokenId, stream } of subscribers) if (tokenId && tokenIds.includes(tokenId)) stream.end();
    },
  };
}
