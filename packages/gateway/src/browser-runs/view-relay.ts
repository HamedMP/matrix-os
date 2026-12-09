import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** One CDP screencast frame of a run's window (JPEG bytes plus the page metrics the client maps input with). */
export interface ScreencastFrame {
  data: Uint8Array;
  cssWidth: number;
  cssHeight: number;
  scrollX: number;
  scrollY: number;
  ts: number;
}

/** The run's window and a way to watch it; `start` returns the stop. */
export interface ScreencastSource {
  windowId: string;
  start(onFrame: (frame: ScreencastFrame) => void): () => void;
}

/** One viewer socket. A send returns false when the socket is backed up; it never throws on purpose. */
export interface ViewSink {
  sendJson(message: unknown): boolean;
  sendBinary(bytes: Uint8Array): boolean;
  close(): void;
}

export interface ViewRunState { state: string; phase: string }

interface Viewer {
  ownerId: string;
  runId: string;
  sink: ViewSink;
  queue: Array<{ header: unknown; data: Uint8Array }>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

interface WatchedRun {
  windowId: string;
  stop: () => void;
  viewers: Set<Viewer>;
  seq: number;
  staleTimer?: ReturnType<typeof setTimeout>;
}

// Spec 2787 browser-use §Resource management.
const MAX_VIEWERS_PER_OWNER = 8;
const MAX_WATCHED_RUNS = 32;
const MAX_QUEUED_FRAMES = 2;
const MAX_TICKETS = 256;
const TICKET_TTL_MS = 60_000;

/**
 * The gateway side of `WS /ws/browser/runs/:runId/view`: one screencast per watched run, shared by its
 * viewers; meta and state first, then a frame header and its JPEG per frame. Viewers that back up keep only
 * the newest two frames; a stall says "stale"; a viewer with nothing delivered for `idleMs` is closed.
 */
export function createBrowserViewRelay(options: {
  sourceFor(runId: string): ScreencastSource | null;
  stateFor(runId: string): ViewRunState | null;
  staleMs?: number;
  idleMs?: number;
  now?: () => number;
}) {
  const staleMs = options.staleMs ?? 5_000;
  const idleMs = options.idleMs ?? 60_000;
  const now = options.now ?? Date.now;
  const runs = new Map<string, WatchedRun>();
  const tickets = new Map<string, { ownerId: string; runId: string; expiresAt: number }>();
  let closed = false;

  const report = (error: unknown) => console.warn("[browser-view] Viewer dropped:", error instanceof Error ? error.name : "UnknownError");

  function send(viewer: Viewer, write: () => boolean): boolean {
    try {
      return write();
    } catch (error) {
      // A dead socket is evicted after this pass, never retried.
      report(error);
      queueMicrotask(() => detach(viewer));
      return false;
    }
  }

  function touch(viewer: Viewer) {
    if (viewer.idleTimer) clearTimeout(viewer.idleTimer);
    viewer.idleTimer = setTimeout(() => { viewer.sink.close(); detach(viewer); }, idleMs);
    viewer.idleTimer.unref?.();
  }

  function flush(viewer: Viewer) {
    let delivered = false;
    while (viewer.queue.length > 0) {
      const next = viewer.queue[0]!;
      if (!send(viewer, () => viewer.sink.sendJson(next.header))) break;
      send(viewer, () => viewer.sink.sendBinary(next.data));
      viewer.queue.shift();
      delivered = true;
    }
    if (delivered) touch(viewer);
  }

  function onFrame(runId: string, frame: ScreencastFrame) {
    const run = runs.get(runId);
    if (!run) return;
    run.seq += 1;
    const header = { t: "frame", seq: run.seq, cssWidth: frame.cssWidth, cssHeight: frame.cssHeight, scrollX: frame.scrollX, scrollY: frame.scrollY, ts: frame.ts };
    for (const viewer of run.viewers) {
      viewer.queue.push({ header, data: frame.data });
      while (viewer.queue.length > MAX_QUEUED_FRAMES) viewer.queue.shift();
      flush(viewer);
    }
    if (run.staleTimer) clearTimeout(run.staleTimer);
    run.staleTimer = setTimeout(() => {
      for (const viewer of run.viewers) send(viewer, () => viewer.sink.sendJson({ t: "stale" }));
    }, staleMs);
    run.staleTimer.unref?.();
  }

  function detach(viewer: Viewer) {
    const run = runs.get(viewer.runId);
    if (viewer.idleTimer) clearTimeout(viewer.idleTimer);
    if (!run || !run.viewers.delete(viewer)) return;
    if (run.viewers.size === 0) {
      if (run.staleTimer) clearTimeout(run.staleTimer);
      runs.delete(viewer.runId);
      try { run.stop(); } catch (error) { report(error); }
    }
  }

  function viewersOf(ownerId: string): number {
    let count = 0;
    for (const run of runs.values()) for (const viewer of run.viewers) if (viewer.ownerId === ownerId) count += 1;
    return count;
  }

  const digest = (token: string) => createHash("sha256").update(token).digest("base64url");

  return {
    /** Adds a viewer; null when the owner already has 8, the run has no window, or the relay is closed. */
    attach(input: { ownerId: string; runId: string; sink: ViewSink }): { detach(): void } | null {
      if (closed || viewersOf(input.ownerId) >= MAX_VIEWERS_PER_OWNER) return null;
      let run = runs.get(input.runId);
      if (!run) {
        if (runs.size >= MAX_WATCHED_RUNS) return null;
        const source = options.sourceFor(input.runId);
        if (!source) return null;
        run = { windowId: source.windowId, stop: () => {}, viewers: new Set(), seq: 0 };
        runs.set(input.runId, run);
        const runId = input.runId;
        try {
          run.stop = source.start((frame) => onFrame(runId, frame));
        } catch (error) {
          runs.delete(input.runId);
          report(error);
          return null;
        }
      }
      const viewer: Viewer = { ownerId: input.ownerId, runId: input.runId, sink: input.sink, queue: [] };
      run.viewers.add(viewer);
      const windowId = run.windowId;
      send(viewer, () => viewer.sink.sendJson({ t: "meta", runId: input.runId, windowId }));
      const state = options.stateFor(input.runId);
      if (state) send(viewer, () => viewer.sink.sendJson({ t: "state", state: state.state, phase: state.phase }));
      touch(viewer);
      return { detach: () => detach(viewer) };
    },
    /** Pushes the run's current state to its viewers (call on every run change). */
    notifyState(runId: string) {
      const run = runs.get(runId);
      const state = run ? options.stateFor(runId) : null;
      if (!run || !state) return;
      for (const viewer of run.viewers) send(viewer, () => viewer.sink.sendJson({ t: "state", state: state.state, phase: state.phase }));
    },
    /** A single-use ticket for this owner and run, valid for 60 s (the socket's second factor). */
    issueTicket(ownerId: string, runId: string): string {
      const at = now();
      for (const [key, entry] of tickets) if (entry.expiresAt <= at) tickets.delete(key);
      while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
      const token = randomBytes(32).toString("base64url");
      tickets.set(digest(token), { ownerId, runId, expiresAt: at + TICKET_TTL_MS });
      return token;
    },
    redeemTicket(token: string, ownerId: string, runId: string): boolean {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
      const key = digest(token);
      const entry = tickets.get(key);
      if (!entry) return false;
      const owner = Buffer.from(entry.ownerId);
      const claimed = Buffer.from(ownerId);
      const matches = owner.length === claimed.length && timingSafeEqual(owner, claimed) && entry.runId === runId;
      if (!matches) return false;
      tickets.delete(key);
      return entry.expiresAt > now();
    },
    /** Shutdown: close every viewer and stop every screencast. */
    close() {
      closed = true;
      for (const run of [...runs.values()]) {
        for (const viewer of [...run.viewers]) {
          try { viewer.sink.close(); } catch (error) { report(error); }
          detach(viewer);
        }
      }
      tickets.clear();
    },
  };
}

export type BrowserViewRelay = ReturnType<typeof createBrowserViewRelay>;
