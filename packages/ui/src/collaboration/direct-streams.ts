/**
 * Direct event and terminal streams (S06 / T031).
 *
 * A stream opens with a one-use purpose ticket in the socket query, proves
 * possession of the scope session's key in its first frame, validates every
 * later frame against the frozen contract, and reconnects from scratch with
 * a fresh ticket: no reconnect ever extends a lease.
 */
import {
  COLLABORATION_DIRECT_LIMITS,
  COLLABORATION_DIRECT_PROTOCOL_VERSION,
  CollaborationEventFrameSchema,
  CollaborationIdSchema,
  CollaborationTeamTerminalInputRejectedFrameSchema,
  CollaborationTeamTerminalPresenceFrameSchema,
  CollaborationTerminalFrameSchema,
  type CollaborationSignedConnectionTicket,
  type CollaborationTeamTerminalInputRejectedFrame,
  type CollaborationTeamTerminalPresenceFrame,
  type CollaborationTerminalFrame,
} from "@matrix-os/contracts";
import { encodeBase64UrlJson, possessionPayload, signPayload, type ProofKeyPair } from "./direct-crypto.js";
import { assertDirectSessionBinding, CollaborationDirectError, type DirectConnected, type DirectSessionBinding } from "./direct-client.js";

const MAX_SOCKET_FRAME_CHARS = 512 * 1024;
const MAX_RECONNECT_DELAY_MS = 10_000;
const TERMINAL_HEARTBEAT_INTERVAL_MS = 10_000;
// Poll inside the existing watchdog window so cached evidence can be renewed after it expires.
const TEAM_TERMINAL_HEARTBEAT_INTERVAL_MS = COLLABORATION_DIRECT_LIMITS.streamWatchdogSeconds * 500;
/**
 * The home heartbeats every event stream every 10s and gives every silent terminal
 * connection a state frame every 20s, so a socket that has been silent this long lost
 * its peer without a close frame (network partition). The same window bounds how long
 * a socket may leave sends undrained.
 *
 * Every stream is judged by the frames that arrive on its own socket. Event and terminal
 * streams are separate WebSocket connections that fail separately, so a healthy event
 * stream never vouches for a terminal socket: the home's terminal keepalive
 * (`terminal-events.ts`, `KEEPALIVE_SILENCE_MS`) is what keeps an idle shared terminal
 * from being re-dialed, and its absence is what proves the terminal socket is gone.
 */
const STALE_STREAM_TTL_MS = 45_000;
const STALE_SWEEP_INTERVAL_MS = 15_000;

export interface DirectEventHandlers {
  onEvent(): void | Promise<void>;
  onUnavailable(): void;
  onConnectionChange?(state: "connected" | "reconnecting"): void;
}

export interface DirectTerminalHandlers {
  onReady(frame: Extract<CollaborationTerminalFrame, { type: "terminal.ready" }>): void;
  onOutput(frame: Extract<CollaborationTerminalFrame, { type: "terminal.output" }>): void;
  onState(frame: Extract<CollaborationTerminalFrame, { type: "terminal.state" }>): void;
  onRefreshRequired(): void | Promise<void>;
  onUnavailable(code: Extract<CollaborationTerminalFrame, { type: "terminal.unavailable" }>["code"]): void;
  onDisconnected(): void;
  /** A Team pane opens an already hydrated incarnation and may only reconnect to it. */
  expectedIncarnation?: string;
  expectedSession?: DirectSessionBinding;
  /**
   * Spec 2710 team terminals. With `onPresence`, the stream asks for presence
   * frames after each `terminal.ready`; `onSender` receives a send function that
   * works until the socket closes. Released callers set none of these.
   */
  onPresence?(frame: CollaborationTeamTerminalPresenceFrame): void;
  onInputRejected?(frame: CollaborationTeamTerminalInputRejectedFrame): void;
  onSender?(send: ((action: unknown) => boolean) | null): void;
}

type Purpose = "events" | "terminal";

interface StreamHandle {
  stop(): void;
  purpose: Purpose;
  /** Last successful open or inbound frame (ms since epoch); drives cap eviction. */
  lastTouched(): number;
  /** Drops a socket that lost its peer without a close frame so it reconnects with a fresh ticket. */
  sweep(now: number): void;
}

export function createDirectStreams(deps: {
  ensure(scopeId: string): Promise<DirectConnected>;
  issueTicket(scopeId: string, purpose: Purpose, key: ProofKeyPair): Promise<{ signedTicket: CollaborationSignedConnectionTicket; origin: string }>;
  subtle?: SubtleCrypto;
  webSocketFactory?: (url: string) => WebSocket;
}) {
  const socketUrl = (origin: string, scopeId: string, purpose: "events" | "terminal", ticket: CollaborationSignedConnectionTicket, after: string) => {
    const url = new URL(`/ws/collaboration/direct/scopes/${scopeId}/${purpose}`, origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("ticket", encodeBase64UrlJson(ticket));
    url.searchParams.set("after", after);
    return url.href;
  };

  const MAX_STREAM_SCOPES = 128;
  const MAX_STREAMS_PER_SCOPE = 8;
  /** Every registered stream, keyed by scope; entries leave on unsubscribe, scope close, eviction or dispose. */
  const subscriptions = new Map<string, Map<() => void, StreamHandle>>();
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  const sweepStale = () => {
    const now = Date.now();
    for (const streams of subscriptions.values()) {
      for (const handle of [...streams.values()]) handle.sweep(now);
    }
  };
  const syncSweepTimer = () => {
    if (subscriptions.size === 0) {
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = undefined;
    } else if (!sweepTimer) {
      sweepTimer = setInterval(sweepStale, STALE_SWEEP_INTERVAL_MS);
      (sweepTimer as { unref?: () => void }).unref?.();
    }
  };
  const closeScope = (scopeId: string) => {
    for (const remove of [...(subscriptions.get(scopeId)?.keys() ?? [])]) remove();
    subscriptions.delete(scopeId);
    syncSweepTimer();
  };
  const closeAll = () => {
    for (const scopeId of [...subscriptions.keys()]) closeScope(scopeId);
  };
  const scopeTouchedAt = (streams: Map<() => void, StreamHandle>) => Math.max(0, ...[...streams.values()].map((handle) => handle.lastTouched()));
  /** Frees room for a new scope by dropping the scope whose streams have been silent longest (dead peers first). */
  const evictLeastRecentlyActiveScope = () => {
    sweepStale();
    let victim: string | undefined;
    let victimTouched = Number.POSITIVE_INFINITY;
    for (const [scopeId, streams] of subscriptions) {
      const touched = scopeTouchedAt(streams);
      if (touched < victimTouched) { victim = scopeId; victimTouched = touched; }
    }
    if (victim) closeScope(victim);
  };
  const register = (scopeId: string, handle: StreamHandle) => {
    if (!subscriptions.has(scopeId) && subscriptions.size >= MAX_STREAM_SCOPES) evictLeastRecentlyActiveScope();
    let active = subscriptions.get(scopeId);
    if (!active) { active = new Map(); subscriptions.set(scopeId, active); }
    // The key is the victim's own removal callback, so this both selects and invokes it:
    // the handle is stopped, its socket closed, and its entry deleted before the new one goes in.
    if (active.size >= MAX_STREAMS_PER_SCOPE) active.keys().next().value?.();
    // Removing the last stream of a scope prunes the scope itself, so re-attach the map
    // before inserting. Unreachable while the cap is above one, but a detached map would
    // hold live sockets that no sweep, scope close or dispose could ever reach.
    if (subscriptions.get(scopeId) !== active) subscriptions.set(scopeId, active);
    const remove = () => {
      handle.stop();
      active!.delete(remove);
      if (active!.size === 0 && subscriptions.get(scopeId) === active) subscriptions.delete(scopeId);
      syncSweepTimer();
    };
    active.set(remove, handle);
    syncSweepTimer();
    return remove;
  };

  /** Opens one stream: purpose ticket → socket → first-frame possession proof. Reconnects always start over with a new ticket. */
  const openStream = (scopeId: string, purpose: Purpose, after: () => string, bind: (socket: WebSocket, connected: DirectConnected, terminate: () => void) => void, onFailure: (accessUnavailable?: boolean) => void, expectedSession?: DirectSessionBinding): StreamHandle => {
    let closed = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let touchedAt = Date.now();
    let stalledSince = 0;
    let lastBuffered = 0;
    const stop = () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      socket?.close(1000, "Closed");
      socket = null;
    };
    /** A partition leaves the socket open with no frames or undrained sends; treat it as closed and dial again. */
    const sweep = (now: number) => {
      if (closed || !socket) return;
      const buffered = (socket as { bufferedAmount?: number }).bufferedAmount ?? 0;
      if (buffered > 0 && buffered >= lastBuffered) stalledSince ||= now;
      else stalledSince = 0;
      lastBuffered = buffered;
      // Every socket speaks only for itself: the home keeps both stream kinds evidenced,
      // and a sibling stream on the same scope is a separate connection that fails separately.
      const silent = now - touchedAt > STALE_STREAM_TTL_MS;
      const stalled = stalledSince !== 0 && now - stalledSince > STALE_STREAM_TTL_MS;
      if (!silent && !stalled) return;
      console.warn("[collaboration-direct] stale stream dropped", purpose, silent ? "silent" : "stalled");
      const stale = socket;
      stale.onmessage = null;
      stale.close(1001, "Stale");
      stale.onclose?.call(stale, undefined as unknown as CloseEvent);
    };
    const retry = () => {
      if (closed) return;
      const delay = Math.min(MAX_RECONNECT_DELAY_MS, 500 * (2 ** Math.min(attempt++, 5)));
      retryTimer = setTimeout(() => { void connect(); }, delay);
    };
    const connect = async () => {
      if (closed) return;
      try {
        const connected = await deps.ensure(scopeId);
        if (closed) return;
        assertDirectSessionBinding(connected.session, expectedSession);
        const { signedTicket, origin } = await deps.issueTicket(scopeId, purpose, connected.key);
        if (closed) return;
        assertDirectSessionBinding({ actorId: signedTicket.ticket.actorId, runtimeId: signedTicket.ticket.runtime.runtimeId,
          organizationId: signedTicket.ticket.organizationId }, expectedSession);
        const next = (deps.webSocketFactory ?? ((url: string) => new WebSocket(url)))(socketUrl(origin, scopeId, purpose, signedTicket, after()));
        socket = next;
        touchedAt = Date.now();
        stalledSince = 0;
        lastBuffered = 0;
        bind(next, connected, stop);
        const boundMessage = next.onmessage;
        next.onmessage = (event) => {
          touchedAt = Date.now();
          (boundMessage as ((event: MessageEvent) => void) | null)?.call(next, event);
        };
        const previousOpen = next.onopen;
        next.onopen = (event) => {
          attempt = 0;
          touchedAt = Date.now();
          void signPayload(connected.key, possessionPayload({ ticketNonce: signedTicket.ticket.nonce, purpose, sessionId: connected.session.id }), deps.subtle)
            .then((possession) => {
              if (closed || socket !== next) return;
              next.send(JSON.stringify({ protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, type: "handshake", sessionId: connected.session.id, ticketNonce: signedTicket.ticket.nonce, possession }));
              (previousOpen as ((event: Event) => void) | null)?.call(next, event);
            })
            .catch((error: unknown) => {
              console.warn("[collaboration-direct] handshake failed", error instanceof Error ? error.name : "UnknownError");
              next.close(1008, "Handshake failed");
            });
        };
        const previousClose = next.onclose;
        let settled = false;
        next.onclose = (event) => {
          if (settled) return;
          settled = true;
          if (socket === next) socket = null;
          (previousClose as ((event: CloseEvent) => void) | null)?.call(next, event);
          if (closed) return;
          onFailure();
          retry();
        };
        next.onerror = () => next.close();
      } catch (error: unknown) {
        if (closed) return;
        if (error instanceof CollaborationDirectError
          && (error.code === "not_found" || error.code === "denied" || error.code === "unauthenticated")) {
          closed = true;
          onFailure(true);
          return;
        }
        if (error instanceof CollaborationDirectError && error.code === "upgrade_required") {
          closed = true;
          onFailure();
          return;
        }
        console.warn("[collaboration-direct] stream connection failed", error instanceof Error ? error.name : "UnknownError");
        onFailure();
        retry();
      }
    };
    void connect();
    return { stop, purpose, lastTouched: () => touchedAt, sweep };
  };

  const subscribeEvents = (scopeId: string, handlers: DirectEventHandlers): (() => void) => {
    const parsedScopeId = CollaborationIdSchema.parse(scopeId);
    let sequence = "0";
    let stopped = false;
    const stream = openStream(parsedScopeId, "events", () => sequence, (socket, _connected, terminate) => {
      let usable = true;
      let refreshQueue = Promise.resolve();
      const enqueue = (operation: () => void | Promise<void>) => {
        refreshQueue = refreshQueue.then(async () => { if (usable && !stopped) await operation(); }).catch((error: unknown) => {
          console.warn("[collaboration-direct] canonical refresh failed", error instanceof Error ? error.name : "UnknownError");
          if (usable && !stopped) { usable = false; socket.close(1011, "Refresh failed"); }
        });
      };
      socket.onmessage = (event) => {
        if (!usable || stopped) return;
        if (typeof event.data !== "string" || event.data.length > MAX_SOCKET_FRAME_CHARS) { socket.close(1008, "Invalid frame"); return; }
        try {
          const frame = CollaborationEventFrameSchema.parse(JSON.parse(event.data) as unknown);
          if (frame.scopeId !== parsedScopeId) throw new Error("Scope mismatch");
          if (frame.type === "heartbeat") {
            socket.send(JSON.stringify({ version: 1, type: "heartbeat" }));
            enqueue(() => { sequence = frame.sequence; });
          } else if (frame.type === "ready") {
            handlers.onConnectionChange?.("connected");
            enqueue(() => { sequence = frame.sequence; });
          } else if (frame.type === "unavailable") {
            stopped = true;
            terminate();
            handlers.onUnavailable();
          } else {
            enqueue(async () => { await handlers.onEvent(); if (usable && !stopped) sequence = frame.sequence; });
          }
        } catch (error: unknown) {
          console.warn("[collaboration-direct] event frame rejected", error instanceof Error ? error.name : "UnknownError");
          socket.close(1008, "Invalid frame");
        }
      };
      socket.onclose = () => { usable = false; };
    }, (accessUnavailable) => {
      if (stopped) return;
      if (accessUnavailable) { stopped = true; handlers.onUnavailable(); }
      else handlers.onConnectionChange?.("reconnecting");
    });
    return register(parsedScopeId, { ...stream, stop: () => { stopped = true; stream.stop(); } });
  };

  const subscribeTerminal = (scopeId: string, handlers: DirectTerminalHandlers): (() => void) => {
    const parsedScopeId = CollaborationIdSchema.parse(scopeId);
    const expectedIncarnation = handlers.expectedIncarnation;
    let sequence = BigInt(0);
    let authorityGeneration: string | undefined;
    let stopped = false;
    let unregister: (() => void) | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    const clearHeartbeat = () => { if (heartbeatTimer) clearInterval(heartbeatTimer); heartbeatTimer = undefined; };
    // Null while no refresh is settling, so the common path stays synchronous and output is
    // not deferred a microtask for every frame. It becomes a promise only for the window
    // between a refresh frame and its handler resolving, and output queued behind it keeps
    // arrival order because each delivery chains onto the same gate.
    let refreshGate: Promise<void> | null = null;
    /** Appends to the gate and releases it once this is the last queued step, so the gate
     *  exists only while work is actually outstanding. */
    const chain = (step: () => void | Promise<void>): void => {
      const queued = Promise.resolve(refreshGate).then(step);
      const settled = queued.then(() => { if (refreshGate === settled) refreshGate = null; });
      refreshGate = settled;
    };
    const finish = (code: Parameters<DirectTerminalHandlers["onUnavailable"]>[0]) => {
      if (stopped) return;
      stopped = true;
      unregister?.();
      handlers.onSender?.(null);
      handlers.onUnavailable(code);
    };
    const stream = openStream(parsedScopeId, "terminal", () => sequence.toString(), (socket, _connected, terminate) => {
      let active = true;
      let ready = false;
      const checkIdentity = (frame: { incarnation: string; authorityGeneration?: string }) => {
        if (!expectedIncarnation) return;
        if (frame.incarnation !== expectedIncarnation
          || (frame.authorityGeneration !== undefined && authorityGeneration !== undefined && frame.authorityGeneration !== authorityGeneration)) {
          throw new Error("Terminal identity changed");
        }
      };
      socket.onopen = () => {
        clearHeartbeat();
        heartbeatTimer = setInterval(() => { if (!stopped) socket.send(JSON.stringify({ version: 1, type: "heartbeat" })); },
          expectedIncarnation ? TEAM_TERMINAL_HEARTBEAT_INTERVAL_MS : TERMINAL_HEARTBEAT_INTERVAL_MS);
      };
      socket.onmessage = (event) => {
        if (stopped || !active) return;
        if (typeof event.data !== "string" || event.data.length > MAX_SOCKET_FRAME_CHARS) { socket.close(1008, "Invalid frame"); return; }
        try {
          const raw = JSON.parse(event.data) as unknown;
          const teamType = typeof raw === "object" && raw !== null ? (raw as { type?: unknown }).type : undefined;
          if (teamType === "terminal.presence" && handlers.onPresence) {
            const frame = CollaborationTeamTerminalPresenceFrameSchema.parse(raw);
            if (frame.scopeId !== parsedScopeId) throw new Error("Scope mismatch");
            checkIdentity(frame);
            if (expectedIncarnation && !ready) throw new Error("Terminal is not ready");
            handlers.onPresence(frame);
            return;
          }
          if (teamType === "terminal.input_rejected" && handlers.onInputRejected) {
            const frame = CollaborationTeamTerminalInputRejectedFrameSchema.parse(raw);
            if (frame.scopeId !== parsedScopeId) throw new Error("Scope mismatch");
            checkIdentity(frame);
            if (expectedIncarnation && !ready) throw new Error("Terminal is not ready");
            handlers.onInputRejected(frame);
            return;
          }
          const frame = CollaborationTerminalFrameSchema.parse(raw);
          if (frame.scopeId !== parsedScopeId) throw new Error("Scope mismatch");
          // A scope-wide denial may lack an incarnation when its runtime binding is already gone.
          if (frame.type === "terminal.unavailable") { finish(frame.code); return; }
          checkIdentity(frame);
          if (expectedIncarnation && (frame.type === "terminal.ready" || frame.type === "terminal.state")
            && (frame.terminal.scopeId !== parsedScopeId || frame.terminal.incarnation !== expectedIncarnation)) {
            throw new Error("Terminal identity changed");
          }
          if (expectedIncarnation && frame.type !== "terminal.ready" && !ready) throw new Error("Terminal is not ready");
          if (frame.type === "terminal.ready") {
            ready = true;
            authorityGeneration ??= frame.authorityGeneration;
            sequence = maxSequence(sequence, frame.sequence);
            handlers.onReady(frame);
            if (stopped) return;
            if (handlers.onSender || handlers.onPresence) {
              const send = (action: unknown): boolean => {
                if (stopped || !active || socket.readyState !== 1) return false;
                const value = JSON.stringify(action);
                if (value.length > MAX_SOCKET_FRAME_CHARS) return false;
                socket.send(value);
                return true;
              };
              if (handlers.onPresence) {
                send({ type: "presence_subscribe", clientRequestId: crypto.randomUUID(), incarnation: frame.incarnation });
              }
              handlers.onSender?.(send);
            }
          }
          else if (frame.type === "terminal.output") {
            const next = BigInt(frame.sequence);
            // A refresh replaces the transcript, so output that arrives while one is still
            // settling has to wait for it. Delivering it immediately would append the
            // daemon's replayed snapshot to the transcript the refresh is about to clear,
            // which is the duplicated-history failure this ordering exists to prevent.
            if (next > sequence) {
              sequence = next;
              if (!refreshGate) handlers.onOutput(frame);
              else chain(() => { if (!stopped && active) handlers.onOutput(frame); });
            }
          } else if (frame.type === "terminal.state") { sequence = maxSequence(sequence, frame.sequence); handlers.onState(frame); }
          else if (frame.type === "terminal.refresh_required") {
            sequence = maxSequence(sequence, frame.sequence);
            chain(async () => {
              try {
                if (!stopped && active) await handlers.onRefreshRequired();
              } catch (error: unknown) {
                console.warn("[collaboration-direct] terminal refresh failed", error instanceof Error ? error.name : "UnknownError");
                socket.close(1011, "Refresh failed");
              }
            });
          }
        } catch (error: unknown) {
          console.warn("[collaboration-direct] terminal frame rejected", error instanceof Error ? error.name : "UnknownError");
          socket.close(1008, "Invalid frame");
          if (expectedIncarnation) finish("unavailable");
        }
      };
      socket.onclose = (event) => {
        active = false;
        clearHeartbeat();
        if (stopped) return;
        if (event?.code === 1008) { terminate(); finish("unavailable"); }
        else handlers.onSender?.(null);
      };
    }, (accessUnavailable) => {
      if (stopped) return;
      if (accessUnavailable) finish("unavailable");
      else handlers.onDisconnected();
    }, handlers.expectedSession);
    unregister = register(parsedScopeId, { ...stream, stop: () => { stopped = true; clearHeartbeat(); stream.stop(); } });
    return unregister;
  };

  return { subscribeEvents, subscribeTerminal, closeScope, closeAll };
}

function maxSequence(current: bigint, next: string): bigint {
  const parsed = BigInt(next);
  return parsed > current ? parsed : current;
}
