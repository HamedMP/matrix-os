// Lesson L4: at most one live socket per terminal session, and a bounded number
// per manager. Background sockets once piled up as stale zellij clients, so a
// manager keeps at most `liveSocketCap` (default 1) live: the active view plus
// the most recently used parked views, least recently used closed first. A
// parked view keeps receiving output (its xterm stays mounted) but never sends
// input or size, withdraws its size request and reconnects only as an observer,
// so it cannot take the writer role or hold the shared grid at its size.
// Lesson L9: a generation counter drops events from closed sockets. Detached
// terminals restore instantly from a bounded LRU of serialized buffers.

import type { ShellSocketEvents, ShellSocketState } from "../../lib/shell-socket";

const DEFAULT_BUFFER_CACHE_CAP = 8;
const MAX_LIVE_SOCKET_CAP = 8;
/** States after which a parked socket is not worth reusing. */
const UNREUSABLE_STATES: ReadonlySet<ShellSocketState> = new Set(["connection-lost", "ended", "fatal"]);

export interface SocketControl {
  connect(): void;
  sendInput(data: string): void;
  sendBinary(data: string): void;
  resize(cols: number, rows: number): void;
  /**
   * The view went to the background or came back: a parked socket withdraws its
   * size request and reconnects only as an observer.
   */
  setParked?(parked: boolean): void;
  scroll?(frame: { type: "scroll-query" } | { type: "scroll-to"; line: number }): void;
  /** The view gained or lost focus (herdr-core passes it to programs that ask). */
  focus?(focused: boolean): void;
  /** The view's colours and cell size, for the program's queries. */
  facts?(display: TerminalDisplayFacts): void;
  detach(): void;
  dispose(): void;
}

/** A terminal view's default colours (`#rrggbb`) and cell size in pixels. */
export interface TerminalDisplayFacts { fg?: string; bg?: string; cursor?: string; cell?: [number, number] }

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

export interface AttachManagerOptions {
  createSocket: (sessionName: string, events: ShellSocketEvents, chatId?: string) => SocketControl;
  bufferCacheCap?: number;
  /**
   * Live sockets this manager keeps, the active one included (1-8, default 1).
   * Above 1, a view that names itself (`warm.viewKey`) is parked on switch-away
   * and reused when it becomes active again, instead of reconnecting.
   */
  liveSocketCap?: number;
  /**
   * Saved screens shared with other managers (the Terminal window's panes), so
   * a screen outlives the pane that saved it. Not cleared when this manager is disposed.
   */
  sharedBuffers?: Map<string, string>;
  /**
   * Sessions whose source repaints the whole terminal on attach. A snapshot
   * of theirs is never kept: shown before the repaint, it would only be
   * painted over, and its scrollback would stay below the source's own.
   */
  repaintsOnAttach?: (sessionName: string) => boolean;
}

export interface ActiveAttachment {
  sessionName: string;
  write(data: string): void;
  writeBinary(data: string): void;
  resize(cols: number, rows: number): void;
  /**
   * The view went to the background or came back: a parked socket withdraws its
   * size request and reconnects only as an observer.
   */
  setParked?(parked: boolean): void;
  scroll?(frame: { type: "scroll-query" } | { type: "scroll-to"; line: number }): void;
  focus(focused: boolean): void;
  facts(display: TerminalDisplayFacts): void;
  /** The view stops being active: keep the socket warm when allowed, else close it. */
  park(): void;
}

interface LiveSocket {
  sessionName: string;
  socket: SocketControl;
  generation: number;
  events: ShellSocketEvents;
  chatId: string | undefined;
  viewKey: string | undefined;
  /** A new epoch from the same view (a lease retry) wants a fresh socket. */
  epoch: number;
  parked: boolean;
  state: ShellSocketState | null;
  ownership: "writer" | "observer" | null;
  nativeScrollSupported: boolean | null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class AttachManager {
  private readonly createSocket: AttachManagerOptions["createSocket"];
  private readonly bufferCacheCap: number;
  private readonly liveSocketCap: number;
  private readonly buffers: Map<string, string>;
  private readonly ownsBuffers: boolean;
  private readonly repaintsOnAttach: (sessionName: string) => boolean;
  /** Live sockets by session, least recently used first; bounded by liveSocketCap. */
  private readonly live = new Map<string, LiveSocket>();
  private active: LiveSocket | null = null;
  private generation = 0;
  private disposed = false;

  constructor(options: AttachManagerOptions) {
    this.createSocket = options.createSocket;
    this.bufferCacheCap = Math.max(1, Math.floor(options.bufferCacheCap ?? DEFAULT_BUFFER_CACHE_CAP));
    this.liveSocketCap = Math.min(MAX_LIVE_SOCKET_CAP, Math.max(1, Math.floor(options.liveSocketCap ?? 1)));
    this.buffers = options.sharedBuffers ?? new Map<string, string>();
    this.ownsBuffers = options.sharedBuffers === undefined;
    this.repaintsOnAttach = options.repaintsOnAttach ?? (() => false);
  }

  get activeSessionName(): string | null {
    return this.active?.sessionName ?? null;
  }

  attach(
    sessionName: string,
    events: ShellSocketEvents,
    initialSize?: TerminalDimensions,
    chatId?: string,
    warm?: { viewKey: string; epoch?: number },
  ): ActiveAttachment {
    if (this.disposed) {
      throw new Error("AttachManager is disposed");
    }
    const previous = this.active;
    if (previous) this.parkOrClose(previous);
    const existing = this.live.get(sessionName);
    if (existing && warm && existing.viewKey === warm.viewKey && existing.epoch === (warm.epoch ?? 0)
      && existing.chatId === chatId && this.reusable(existing)) {
      return this.resume(existing, events);
    }
    // One live socket per session: a socket that cannot be reused is replaced.
    if (existing) this.close(existing);
    this.generation += 1;
    const entry: LiveSocket = {
      sessionName,
      socket: null as unknown as SocketControl,
      generation: this.generation,
      events,
      chatId,
      viewKey: warm?.viewKey,
      epoch: warm?.epoch ?? 0,
      parked: false,
      state: null,
      ownership: null,
      nativeScrollSupported: null,
    };
    entry.socket = this.createSocket(sessionName, this.guard(entry), chatId);
    this.live.set(sessionName, entry);
    this.active = entry;
    this.evictBeyondCap();
    if (initialSize) entry.socket.resize(initialSize.cols, initialSize.rows);
    entry.socket.connect();
    return this.handle(entry);
  }

  cacheBuffer(sessionName: string, serialized: string): void {
    if (this.repaintsOnAttach(sessionName)) {
      this.buffers.delete(sessionName);
      return;
    }
    if (this.buffers.has(sessionName)) {
      this.buffers.delete(sessionName);
    } else if (this.buffers.size >= this.bufferCacheCap) {
      const oldest = this.buffers.keys().next().value;
      if (oldest !== undefined) {
        this.buffers.delete(oldest);
      }
    }
    this.buffers.set(sessionName, serialized);
  }

  getCachedBuffer(sessionName: string): string | null {
    if (this.repaintsOnAttach(sessionName)) return null;
    const value = this.buffers.get(sessionName);
    if (value === undefined) return null;
    this.buffers.delete(sessionName);
    this.buffers.set(sessionName, value);
    return value;
  }

  detachActive(): void {
    if (this.active) this.close(this.active);
  }

  /** Close the session's live socket, active or parked; with a view key, only that view's. */
  closeSession(sessionName: string, viewKey?: string): void {
    const entry = this.live.get(sessionName);
    if (!entry || (viewKey !== undefined && entry.viewKey !== viewKey)) return;
    this.close(entry);
  }

  releaseSession(sessionName: string): void {
    this.buffers.delete(sessionName);
    this.closeSession(sessionName);
  }

  dispose(): void {
    if (this.disposed) return;
    for (const entry of [...this.live.values()]) this.close(entry);
    if (this.ownsBuffers) this.buffers.clear();
    this.disposed = true;
  }

  private guard(entry: LiveSocket): ShellSocketEvents {
    const live = () => this.isLive(entry);
    return {
      onState: (state: ShellSocketState, detail?: { code?: string }) => {
        if (!live()) return;
        entry.state = state;
        entry.events.onState(state, detail);
      },
      onOutput: (data: string | Uint8Array, seq: number, written?: () => void) => {
        if (live()) entry.events.onOutput(data, seq, written);
        // Output for a view that is gone is dropped; that still counts as taken.
        else written?.();
      },
      onRepaint: () => { if (live()) entry.events.onRepaint?.(); },
      onNativeScroll: (state) => { if (live()) entry.events.onNativeScroll?.(state); },
      onNativeScrollSupported: (supported) => {
        if (!live()) return;
        entry.nativeScrollSupported = supported;
        entry.events.onNativeScrollSupported?.(supported);
      },
      onCanonicalSize: (size) => { if (live()) entry.events.onCanonicalSize?.(size); },
      onOwnershipChange: (role) => {
        if (!live()) return;
        entry.ownership = role;
        entry.events.onOwnershipChange?.(role);
      },
      onGap: () => { if (live()) entry.events.onGap(); },
      onExit: (code: number) => {
        if (!live()) return;
        entry.state = "ended";
        entry.events.onExit(code);
      },
    };
  }

  private handle(entry: LiveSocket): ActiveAttachment {
    const generation = entry.generation;
    // Only the active view may write, resize or report focus; a parked one only listens.
    const owns = () => this.isLive(entry) && entry.generation === generation && !entry.parked;
    return {
      sessionName: entry.sessionName,
      write: (data: string) => { if (owns()) entry.socket.sendInput(data); },
      writeBinary: (data: string) => { if (owns()) entry.socket.sendBinary(data); },
      scroll: (frame) => { if (owns()) entry.socket.scroll?.(frame); },
      resize: (cols: number, rows: number) => { if (owns()) entry.socket.resize(cols, rows); },
      focus: (focused) => { if (owns()) entry.socket.focus?.(focused); },
      facts: (display) => { if (owns()) entry.socket.facts?.(display); },
      park: () => { if (owns()) this.parkOrClose(entry); },
    };
  }

  private resume(entry: LiveSocket, events: ShellSocketEvents): ActiveAttachment {
    entry.events = events;
    entry.parked = false;
    this.setSocketParked(entry, false);
    this.active = entry;
    this.live.delete(entry.sessionName);
    this.live.set(entry.sessionName, entry);
    // The view was told the socket went away when it was parked; tell it what is
    // live once it holds the returned attachment, so its replies (scroll query,
    // display facts) reach the socket. Skipped if the view was parked again first.
    queueMicrotask(() => {
      if (!this.isLive(entry) || entry.parked || entry.events !== events) return;
      if (entry.state) events.onState(entry.state);
      if (entry.ownership) events.onOwnershipChange?.(entry.ownership);
      if (entry.nativeScrollSupported !== null) events.onNativeScrollSupported?.(entry.nativeScrollSupported);
    });
    return this.handle(entry);
  }

  private parkOrClose(entry: LiveSocket): void {
    if (this.liveSocketCap <= 1 || entry.viewKey === undefined || !this.reusable(entry)) {
      this.close(entry);
      return;
    }
    try {
      entry.socket.focus?.(false);
    } catch (err: unknown) {
      console.warn("[attach-manager] socket focus report failed:", errorText(err));
    }
    // A background view must not hold the workspace grid or take the writer lease.
    this.setSocketParked(entry, true);
    entry.parked = true;
    if (this.active === entry) this.active = null;
  }

  private setSocketParked(entry: LiveSocket, parked: boolean): void {
    try {
      entry.socket.setParked?.(parked);
    } catch (err: unknown) {
      console.warn("[attach-manager] socket park report failed:", errorText(err));
    }
  }

  private reusable(entry: LiveSocket): boolean {
    return (entry.state === null || !UNREUSABLE_STATES.has(entry.state)) && entry.ownership !== "observer";
  }

  private evictBeyondCap(): void {
    for (const entry of this.live.values()) {
      if (this.live.size <= this.liveSocketCap) return;
      if (entry !== this.active) this.close(entry);
    }
  }

  private close(entry: LiveSocket): void {
    if (this.live.get(entry.sessionName) !== entry) return;
    // Remove first so events emitted during detach/dispose fail the guard.
    this.live.delete(entry.sessionName);
    if (this.active === entry) this.active = null;
    try {
      entry.socket.detach();
    } catch (err: unknown) {
      console.warn("[attach-manager] socket detach failed:", errorText(err));
    }
    try {
      entry.socket.dispose();
    } catch (err: unknown) {
      console.warn("[attach-manager] socket dispose failed:", errorText(err));
    }
  }

  private isLive(entry: LiveSocket): boolean {
    return !this.disposed && this.live.get(entry.sessionName) === entry;
  }
}
