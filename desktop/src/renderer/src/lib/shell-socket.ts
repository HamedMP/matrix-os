// Terminal WebSocket client for the gateway shell protocol
// (packages/gateway/src/shell/ws.ts, specs/094 research R3). Framework-free:
// the WebSocket factory and timers are injectable so tests never need a
// network or real clocks.

import { normalizeTerminalSnapshot, TerminalScrollStateSchema, TerminalTabServerFrameSchema, type TerminalRef, type TerminalScrollState } from "@matrix-os/contracts";
import { isHerdrTerminalRef } from "@matrix-os/contracts/herdr-terminals";
import { parseTerminalRefKey } from "./terminal-workspaces";

export const LIVE_TAIL_FROM_SEQ = 9_007_199_254_740_991;

export type ShellSocketState =
  | "connecting"
  | "attached"
  | "reconnecting"
  | "connection-lost"
  | "ended"
  | "fatal";

export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface ShellSocketEvents {
  onState(state: ShellSocketState, detail?: { code?: string }): void;
  /**
   * `written`, when a source passes it, must be called once the output has
   * been drawn (or dropped), so the source can let more through.
   */
  onOutput(data: string | Uint8Array, seq: number, written?: () => void): void;
  /**
   * The source is about to paint the whole terminal again (screen and
   * history), as herdr-core does on every attach: whatever is shown must go,
   * or the paint lands on top of it.
   */
  onRepaint?(): void;
  onCanonicalSize?(size: { cols: number; rows: number }): void;
  onNativeScroll?(state: TerminalScrollState | null): void;
  onNativeScrollSupported?(supported: boolean): void;
  onOwnershipChange?(role: "writer" | "observer"): void;
  onGap(): void;
  onExit(code: number): void;
}

export interface ShellSocketOptions {
  baseUrl: string;
  sessionName?: string;
  chatId?: string;
  cwd?: string;
  runtimeSlot: string;
  events: ShellSocketEvents;
  createWebSocket?: (url: string) => WebSocketLike;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  random?: () => number;
}

const INPUT_CHUNK_CHARS = 32_768;
const PENDING_INPUT_MAX_CHUNKS = 64;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 30_000;
const BACKOFF_JITTER = 0.5;
const BACKOFF_MAX_EXPONENT = 10;
const ATTACH_HANDSHAKE_TIMEOUT_MS = 10_000;
const CONNECTION_LOST_AFTER_FAILURES = 2;
const RESIZE_DEBOUNCE_STARTUP_MS = 220;
const RESIZE_DEBOUNCE_STEADY_MS = 90;
const STARTUP_SETTLE_AFTER_ATTACH_MS = 300;
const RESIZE_FALLBACK_AFTER_ATTACH_MS = 900;
const MIN_COLS = 20;
const MAX_COLS = 500;
const MIN_ROWS = 5;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_ROWS = 200;

// Lesson L5: these codes must never trigger a reconnect loop.
const FATAL_ERROR_CODES: ReadonlySet<string> = new Set([
  "session_not_found",
  "invalid_request",
  "attach_failed",
]);

type TimerHandle = ReturnType<typeof setTimeout>;

interface Dims {
  cols: number;
  rows: number;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function nextChunkEnd(value: string, start: number): number {
  let end = Math.min(start + INPUT_CHUNK_CHARS, value.length);
  if (end < value.length) {
    const prev = value.charCodeAt(end - 1);
    const next = value.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
  }
  return end <= start ? Math.min(start + INPUT_CHUNK_CHARS, value.length) : end;
}

function defaultCreateWebSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

export class ShellSocket {
  private readonly opts: ShellSocketOptions;
  private readonly createWs: (url: string) => WebSocketLike;
  private readonly setT: typeof setTimeout;
  private readonly clearT: typeof clearTimeout;
  private readonly random: () => number;

  private socket: WebSocketLike | null = null;
  private currentState: ShellSocketState | null = null;
  private started = false;
  private disposed = false;
  private lastSeqValue = 0;
  private lastTerminalRevisionValue = 0;
  private lastWorkspaceRevisionValue = 0;
  private lastPresentationRevisionValue = 0;
  private receivedOutput = false;
  private attachedSessionName: string | null = null;
  private readonly terminalRef: TerminalRef;
  private detachPending = false;
  private failedAttempts = 0;
  private pendingInput: Array<
    | { type: "input"; data: string }
    | { type: "binary"; data: string }
  > = [];
  private binaryInputSupported = false;
  private hasWriteOwnership = false;
  private requestedOwnership: "exclusive" | "observe" = "exclusive";
  private lastKnownDims: Dims | null = null;
  private lastSentDims: Dims | null = null;
  /**
   * The view is in the background: no hard size proposal, and reconnects only
   * observe, so a hidden tab never takes the writer lease from a visible one.
   */
  private parked = false;
  /** The current connection attempt asked only to observe because the view was parked. */
  private socketObservesWhileParked = false;
  private resizeSentSinceAttach = false;
  private inStartupWindow = true;
  private reconnectTimer: TimerHandle | null = null;
  private resizeTimer: TimerHandle | null = null;
  private settleTimer: TimerHandle | null = null;
  private fallbackTimer: TimerHandle | null = null;
  private handshakeTimer: TimerHandle | null = null;
  private heartbeatTimer: TimerHandle | null = null;

  constructor(options: ShellSocketOptions) {
    const terminalRef = options.sessionName ? parseTerminalRefKey(options.sessionName) : null;
    if (!terminalRef || options.cwd) throw new Error("ShellSocket requires a terminal workspace/tab reference");
    this.opts = options;
    this.terminalRef = terminalRef;
    this.createWs = options.createWebSocket ?? defaultCreateWebSocket;
    this.setT = options.setTimeoutFn ?? (globalThis.setTimeout.bind(globalThis) as typeof setTimeout);
    this.clearT =
      options.clearTimeoutFn ?? (globalThis.clearTimeout.bind(globalThis) as typeof clearTimeout);
    this.random = options.random ?? Math.random;
  }

  get lastSeq(): number {
    return this.lastSeqValue;
  }

  get state(): ShellSocketState {
    return this.currentState ?? "connecting";
  }

  connect(): void {
    if (this.disposed || this.started) return;
    this.started = true;
    this.setState("connecting");
    this.openSocket(false);
  }

  sendInput(data: string): void {
    if (this.disposed || this.currentState === "ended" || this.currentState === "fatal") return;
    if (data.length === 0) return;
    for (let offset = 0; offset < data.length;) {
      const end = nextChunkEnd(data, offset);
      const chunk = data.slice(offset, end);
      offset = end;
      if (this.currentState === "attached" && this.socket !== null && this.hasWriteOwnership) {
        this.sendFrame({ type: "input", terminalRef: this.terminalRef, data: chunk });
      } else if (this.currentState !== "attached") {
        this.pendingInput.push({ type: "input", data: chunk });
        if (this.pendingInput.length > PENDING_INPUT_MAX_CHUNKS) {
          this.pendingInput.shift();
        }
      }
    }
  }

  sendBinary(data: string): void {
    if (this.disposed || this.currentState === "ended" || this.currentState === "fatal") return;
    if (data.length === 0) return;
    if ([...data].some((value) => value.charCodeAt(0) > 0xff)) {
      console.warn("[shell-socket] ignoring invalid binary terminal input");
      return;
    }
    for (let offset = 0; offset < data.length; offset += INPUT_CHUNK_CHARS) {
      const chunk = data.slice(offset, offset + INPUT_CHUNK_CHARS);
      if (this.currentState === "attached" && this.socket !== null && this.hasWriteOwnership) {
        this.sendBinaryChunk(chunk);
      } else if (this.currentState !== "attached") {
        this.pendingInput.push({ type: "binary", data: chunk });
        if (this.pendingInput.length > PENDING_INPUT_MAX_CHUNKS) this.pendingInput.shift();
      }
    }
  }

  scroll(frame: { type: "scroll-query" } | { type: "scroll-to"; line: number }): void {
    if (this.disposed || this.currentState !== "attached" || (frame.type === "scroll-to" && !this.hasWriteOwnership)) return;
    this.sendFrame({ ...frame, terminalRef: this.terminalRef });
  }

  resize(cols: number, rows: number): void {
    if (this.disposed || this.currentState === "ended" || this.currentState === "fatal") return;
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) {
      console.warn("[shell-socket] ignoring non-finite resize dims");
      return;
    }
    this.lastKnownDims = {
      cols: clampInt(cols, MIN_COLS, MAX_COLS),
      rows: clampInt(rows, MIN_ROWS, MAX_ROWS),
    };
    if (this.resizeTimer !== null) this.clearT(this.resizeTimer);
    const debounceMs = this.inStartupWindow ? RESIZE_DEBOUNCE_STARTUP_MS : RESIZE_DEBOUNCE_STEADY_MS;
    this.resizeTimer = this.setT(() => {
      this.resizeTimer = null;
      this.flushResize();
    }, debounceMs);
  }

  /**
   * The view went to the background (true) or came back (false). Parking
   * withdraws this client's hard size proposal, so other views size the shared
   * workspace grid, and makes reconnects observe-only. Coming back proposes the
   * size again and replaces an unfinished observe-only reconnect; a lease lost
   * after an observer attach is not reclaimed here (the view reattaches).
   */
  setParked(parked: boolean): void {
    if (this.disposed || this.parked === parked) return;
    this.parked = parked;
    if (this.resizeTimer !== null) {
      this.clearT(this.resizeTimer);
      this.resizeTimer = null;
    }
    // The server forgets the proposal, so the same dims must be proposed again.
    this.lastSentDims = null;
    if (!parked) {
      // A reconnect still in flight asked only to observe: ask again as the writer.
      if (this.socket !== null && this.socketObservesWhileParked && this.currentState !== "attached") {
        this.clearAttachHandshakeTimer();
        this.teardownSocket();
        this.openSocket(true);
      }
      if (this.lastKnownDims) this.resize(this.lastKnownDims.cols, this.lastKnownDims.rows);
      return;
    }
    if (this.currentState !== "attached" || this.socket === null || this.lastKnownDims === null) return;
    // A soft proposal's dims are ignored; it releases this client's hard proposal.
    this.sendFrame({ type: "resize", terminalRef: this.terminalRef, mode: "soft", size: this.lastKnownDims });
  }

  detach(): void {
    if (this.disposed || this.currentState === "ended" || this.currentState === "fatal") return;
    this.detachPending = true;
    if (this.currentState !== "attached") {
      const sessionName = this.attachedSessionName ?? this.opts.sessionName ?? null;
      this.teardownSocket();
      this.clearAllTimers();
      this.setState("ended");
      if (sessionName !== null && sessionName.length > 0) {
        this.openSocket(true);
      }
      return;
    }
    this.sendDetachFrame();
    this.endSession();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownSocket();
    this.clearAllTimers();
  }

  private openSocket(isReconnect: boolean): void {
    if (this.disposed) return;
    this.binaryInputSupported = false;
    this.hasWriteOwnership = false;
    // Per-connection resize bookkeeping: a fresh attach starts a new startup
    // window and may need the last known dims resent.
    this.lastSentDims = null;
    this.resizeSentSinceAttach = false;
    this.inStartupWindow = true;
    // Terminal stream and canonical-size frames use different revision
    // domains. Both are monotonic only within one attachment.
    this.lastTerminalRevisionValue = 0;
    this.lastWorkspaceRevisionValue = 0;

    const url = this.buildUrl(isReconnect);
    this.socketObservesWhileParked = this.parked;
    let socket: WebSocketLike;
    try {
      socket = this.createWs(url);
    } catch (err: unknown) {
      console.warn("[shell-socket] websocket create failed:", errorText(err));
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    const onClosed = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.detachSocketHandlers(socket);
      try {
        socket.close();
      } catch (err: unknown) {
        console.warn("[shell-socket] websocket close failed:", errorText(err));
      }
      this.scheduleReconnect();
    };

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.clearAttachHandshakeTimer();
      this.handshakeTimer = this.setT(() => {
        if (this.socket !== socket || this.disposed) return;
        this.handshakeTimer = null;
        console.warn("[shell-socket] attach handshake timed out");
        onClosed();
      }, ATTACH_HANDSHAKE_TIMEOUT_MS);
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.handleMessage(event.data);
    };
    socket.onclose = onClosed;
    socket.onerror = () => {
      console.warn("[shell-socket] websocket transport error");
      onClosed();
    };
  }

  private buildUrl(isReconnect: boolean): string {
    const base = this.opts.baseUrl.replace(/\/+$/, "").replace(/^http(s?):\/\//, "ws$1://");
    const runtimeSuffix =
      this.opts.runtimeSlot !== "primary"
        ? `&runtime=${encodeURIComponent(this.opts.runtimeSlot)}`
        : "";
    const chatSuffix = this.opts.chatId ? `&chat=${encodeURIComponent(this.opts.chatId)}` : "";
    const fromSeq = isReconnect && this.receivedOutput
      ? Math.min(this.lastSeqValue + 1, LIVE_TAIL_FROM_SEQ)
      : LIVE_TAIL_FROM_SEQ;
    const size = this.lastKnownDims;
    const sizingSuffix = size ? `&cols=${size.cols}&rows=${size.rows}` : "";
    const leaseSuffix = `&lease=${this.parked ? "observe" : this.requestedOwnership}`;
    // Herdr terminals (spec 2701) attach through their own socket with the same frames.
    const path = isHerdrTerminalRef(this.terminalRef) ? "/ws/terminal/herdr" : "/ws/terminal/tab";
    return `${base}${path}?workspaceId=${encodeURIComponent(this.terminalRef.workspaceId)}&tabId=${encodeURIComponent(this.terminalRef.tabId)}&client=electron&fromSeq=${fromSeq}${chatSuffix}${runtimeSuffix}${sizingSuffix}${leaseSuffix}&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1`;
  }

  private scheduleReconnect(): void {
    if (this.reconnectCancelled()) return;
    // Attach-lifecycle timers belong to the connection that just dropped.
    if (this.settleTimer !== null) {
      this.clearT(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.fallbackTimer !== null) {
      this.clearT(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.clearAttachHandshakeTimer();
    const exponent = Math.min(this.failedAttempts, BACKOFF_MAX_EXPONENT);
    const baseDelay = Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);
    const delay = baseDelay * (1 - BACKOFF_JITTER * this.random());
    this.setState(
      this.failedAttempts >= CONNECTION_LOST_AFTER_FAILURES ? "connection-lost" : "reconnecting",
    );
    if (this.reconnectCancelled()) return;
    this.failedAttempts += 1;
    if (this.reconnectTimer !== null) this.clearT(this.reconnectTimer);
    this.reconnectTimer = this.setT(() => {
      this.reconnectTimer = null;
      if (this.reconnectCancelled()) return;
      this.openSocket(true);
    }, delay);
  }

  private reconnectCancelled(): boolean {
    return this.disposed || this.currentState === "ended" || this.currentState === "fatal";
  }

  private handleMessage(data: unknown): void {
    if (this.disposed) return;
    if (typeof data !== "string") {
      console.warn("[shell-socket] ignoring non-string websocket frame");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (err: unknown) {
      console.warn("[shell-socket] ignoring malformed websocket frame:", errorText(err));
      return;
    }
    if (parsed === null || typeof parsed !== "object") {
      console.warn("[shell-socket] ignoring non-object websocket frame");
      return;
    }
    const validated = TerminalTabServerFrameSchema.safeParse(parsed);
    if (!validated.success) {
      console.warn("[shell-socket] ignoring invalid terminal frame");
      return;
    }
    const frame = validated.data as unknown as Record<string, unknown>;
    const frameRef = frame.terminalRef as TerminalRef | undefined;
    if (frameRef && (
      frameRef.workspaceId !== this.terminalRef.workspaceId ||
      frameRef.tabId !== this.terminalRef.tabId
    )) {
      console.warn("[shell-socket] ignoring mismatched terminal frame");
      return;
    }
    if (typeof frame.revision === "number" && frame.type !== "output" && frame.type !== "exit") {
      const workspaceRevision = frame.type === "canonical-size";
      const lastRevision = workspaceRevision
        ? this.lastWorkspaceRevisionValue
        : this.lastTerminalRevisionValue;
      if (frame.revision < lastRevision) {
        console.warn("[shell-socket] ignoring stale terminal revision");
        return;
      }
      if (workspaceRevision) this.lastWorkspaceRevisionValue = frame.revision;
      else this.lastTerminalRevisionValue = frame.revision;
    }
    if (this.currentState === "ended" && !(this.detachPending && frame.type === "attached")) {
      return;
    }
    switch (frame.type) {
      case "attached":
        this.handleAttached(frame);
        return;
      case "lease-revoked":
        this.hasWriteOwnership = false;
        this.requestedOwnership = "observe";
        this.pendingInput = [];
        this.opts.events.onOwnershipChange?.("observer");
        return;
      case "output":
        if (this.currentState !== "attached") return;
        this.handleOutput(frame);
        return;
      case "scroll-state":
        this.opts.events.onNativeScroll?.(TerminalScrollStateSchema.nullable().parse(frame.state));
        return;
      case "canonical-size":
        this.handleCanonicalSize(frame);
        return;
      case "snapshot":
        if (this.currentState !== "attached") return;
        this.handleSnapshot(frame);
        return;
      case "exit":
        if (this.currentState !== "attached") return;
        this.handleExit(frame);
        return;
      case "pong":
        return;
      case "replay-evicted":
      case "replay-gap":
        if (this.currentState !== "attached") return;
        this.opts.events.onGap();
        return;
      case "replay-start":
      case "replay-end":
        return;
      case "error":
        this.handleErrorFrame(frame);
        return;
      default:
        console.warn("[shell-socket] ignoring unknown frame type:", String(frame.type));
    }
  }

  private handleAttached(frame: Record<string, unknown>): void {
    this.clearAttachHandshakeTimer();
    const ref = frame.terminalRef as Record<string, unknown> | undefined;
    if (ref?.workspaceId !== this.terminalRef.workspaceId || ref?.tabId !== this.terminalRef.tabId) return;
    this.attachedSessionName = this.opts.sessionName ?? null;
    if (this.detachPending) {
      this.sendDetachFrame();
      this.endSession();
      return;
    }
    this.failedAttempts = 0;
    this.binaryInputSupported = Array.isArray(frame.capabilities)
      && frame.capabilities.includes("binary-input-v1");
    this.hasWriteOwnership = frame.ownership !== "observer";
    this.requestedOwnership = this.hasWriteOwnership ? "exclusive" : "observe";
    this.handleCanonicalSize(frame.canonicalSize && typeof frame.canonicalSize === "object"
      ? frame.canonicalSize as Record<string, unknown>
      : {});
    if (this.hasWriteOwnership) this.flushPendingInput();
    else this.pendingInput = [];
    this.scheduleAttachTimers();
    this.scheduleHeartbeat();
    this.setState("attached");
    this.opts.events.onOwnershipChange?.(this.hasWriteOwnership ? "writer" : "observer");
    this.opts.events.onNativeScrollSupported?.(Array.isArray(frame.capabilities) && frame.capabilities.includes("native-scroll-v1"));
  }

  private handleCanonicalSize(frame: Record<string, unknown>): void {
    const size = frame.canonicalSize && typeof frame.canonicalSize === "object"
      ? frame.canonicalSize as Record<string, unknown>
      : frame;
    const cols = size.cols;
    const rows = size.rows;
    if (typeof cols !== "number" || typeof rows !== "number" || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < MIN_COLS || cols > MAX_COLS || rows < MIN_ROWS || rows > MAX_ROWS) {
      return;
    }
    this.opts.events.onCanonicalSize?.({ cols, rows });
  }

  private handleOutput(frame: Record<string, unknown>): void {
    if (this.currentState !== "attached") return;
    const seq = frame.seq;
    const data = frame.data;
    if (typeof seq !== "number" || !Number.isFinite(seq) || typeof data !== "string") {
      console.warn("[shell-socket] ignoring invalid output frame");
      return;
    }
    if (this.receivedOutput && seq <= this.lastSeqValue) return;
    this.lastSeqValue = seq;
    this.receivedOutput = true;
    this.opts.events.onOutput(data, seq);
  }

  private handleSnapshot(frame: Record<string, unknown>): void {
    const seq = frame.seq;
    const ansi = frame.ansi;
    if (typeof seq !== "number" || !Number.isFinite(seq) || typeof ansi !== "string") return;
    const presentationRevision = typeof frame.presentationRevision === "number"
      ? frame.presentationRevision
      : 0;
    const previousSeq = this.lastSeqValue;
    const replacesPresentation = presentationRevision > this.lastPresentationRevisionValue;
    const replacesLiveTail = this.receivedOutput && previousSeq === LIVE_TAIL_FROM_SEQ && seq < previousSeq;
    if (this.receivedOutput && seq <= previousSeq && !replacesPresentation && !replacesLiveTail) return;
    // The snapshot ANSI is a complete authoritative presentation, while the
    // existing sequence remains the server's resume watermark. Preserve that
    // watermark so this attachment's next live frame arrives at N+1 without
    // requesting replay bytes that the runtime no longer retains.
    this.lastSeqValue = replacesPresentation && previousSeq !== LIVE_TAIL_FROM_SEQ
      ? Math.max(previousSeq, seq)
      : seq;
    this.lastPresentationRevisionValue = Math.max(
      this.lastPresentationRevisionValue,
      presentationRevision,
    );
    this.receivedOutput = true;
    // Queue the reset with the snapshot so previously queued output cannot
    // repaint stale content after a synchronous clear/reset. A normal snapshot
    // is not an output gap and must not insert a marker into the terminal grid.
    this.opts.events.onOutput("\x1bc" + normalizeTerminalSnapshot(ansi), seq);
  }

  private handleExit(frame: Record<string, unknown>): void {
    if (this.currentState !== "attached") return;
    const code = frame.exitCode;
    if (code !== null && (typeof code !== "number" || !Number.isFinite(code))) {
      console.warn("[shell-socket] ignoring invalid exit frame");
      return;
    }
    this.teardownSocket();
    this.clearAllTimers();
    this.opts.events.onExit(code ?? 0);
    this.setState("ended");
  }

  private handleErrorFrame(frame: Record<string, unknown>): void {
    const code = typeof frame.code === "string" ? frame.code : "unknown";
    if (FATAL_ERROR_CODES.has(code)) {
      this.clearAttachHandshakeTimer();
      this.teardownSocket();
      this.clearAllTimers();
      this.setState("fatal", { code });
      return;
    }
    console.warn("[shell-socket] non-fatal terminal error:", code);
  }

  private scheduleAttachTimers(): void {
    if (this.settleTimer !== null) this.clearT(this.settleTimer);
    if (this.fallbackTimer !== null) this.clearT(this.fallbackTimer);
    this.settleTimer = this.setT(() => {
      this.settleTimer = null;
      this.inStartupWindow = false;
    }, STARTUP_SETTLE_AFTER_ATTACH_MS);
    this.fallbackTimer = this.setT(() => {
      this.fallbackTimer = null;
      if (!this.resizeSentSinceAttach && this.lastKnownDims !== null) {
        this.flushResize();
      }
    }, RESIZE_FALLBACK_AFTER_ATTACH_MS);
  }

  private flushResize(): void {
    if (this.disposed || this.parked || this.currentState !== "attached" || this.socket === null) return;
    const dims = this.lastKnownDims;
    if (dims === null) return;
    if (this.lastSentDims !== null && this.lastSentDims.cols === dims.cols && this.lastSentDims.rows === dims.rows) {
      return;
    }
    this.sendFrame({ type: "resize", terminalRef: this.terminalRef, mode: this.hasWriteOwnership ? "hard" : "soft", size: dims });
    this.lastSentDims = dims;
    this.resizeSentSinceAttach = true;
  }

  private flushPendingInput(): void {
    if (this.pendingInput.length === 0) return;
    const chunks = this.pendingInput;
    this.pendingInput = [];
    for (const chunk of chunks) {
      if (chunk.type === "binary") this.sendBinaryChunk(chunk.data);
      else this.sendFrame({ ...chunk, terminalRef: this.terminalRef });
    }
  }

  private sendBinaryChunk(data: string): void {
    if (this.binaryInputSupported) {
      this.sendFrame({
        type: "binary",
        terminalRef: this.terminalRef,
        dataBase64: btoa(data),
      });
      return;
    }
    this.sendFrame({ type: "input", terminalRef: this.terminalRef, data });
  }

  private scheduleHeartbeat(): void {
    if (this.heartbeatTimer !== null) this.clearT(this.heartbeatTimer);
    this.heartbeatTimer = this.setT(() => {
      this.heartbeatTimer = null;
      if (this.disposed || this.currentState !== "attached") return;
      this.sendFrame({ type: "ping", terminalRef: this.terminalRef });
      this.scheduleHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private sendFrame(frame: Record<string, unknown>): void {
    if (this.socket === null) return;
    try {
      this.socket.send(JSON.stringify(frame));
    } catch (err: unknown) {
      console.warn("[shell-socket] websocket send failed:", errorText(err));
    }
  }

  private sendDetachFrame(): void {
    this.sendFrame({ type: "detach", terminalRef: this.terminalRef });
    this.detachPending = false;
  }

  private endSession(): void {
    this.teardownSocket();
    this.clearAllTimers();
    this.setState("ended");
  }

  private teardownSocket(): void {
    const socket = this.socket;
    if (socket === null) return;
    this.socket = null;
    this.detachSocketHandlers(socket);
    try {
      socket.close();
    } catch (err: unknown) {
      console.warn("[shell-socket] websocket close failed:", errorText(err));
    }
  }

  private detachSocketHandlers(socket: WebSocketLike): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  }

  private clearAttachHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      this.clearT(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private clearAllTimers(): void {
    for (const key of [
      "reconnectTimer",
      "resizeTimer",
      "settleTimer",
      "fallbackTimer",
      "handshakeTimer",
      "heartbeatTimer",
    ] as const) {
      const handle = this[key];
      if (handle !== null) {
        this.clearT(handle);
        this[key] = null;
      }
    }
  }

  private setState(state: ShellSocketState, detail?: { code?: string }): void {
    if (this.disposed || this.currentState === state) return;
    this.currentState = state;
    this.opts.events.onState(state, detail);
  }
}
