import {
  APP_OS_GATEWAY_TIMEOUT_MS,
  APP_OS_OPERATIONS,
  APP_OS_REAUTHORIZE_MS,
  MAX_APP_OS_STREAM_BUFFER_BYTES,
  appOsFailure,
  type AppOsCloseReason,
  type AppOsErrorCode,
  type AppOsFailure,
  type AppOsScope,
  type AppOsSubscribeName,
} from "@matrix-os/contracts/app-os";
import type { AppOsLane, AppOsOutbox } from "./outbox.js";

/** Trust, installation, declaration and grant check of one app, operation and input. */
export type AppOsAuthorize = (app: string, operation: string, input: unknown, installation: string) =>
  Promise<{ ok: true; app: { identity: string }; scope: AppOsScope } | AppOsFailure>;

/**
 * Only the authorizer asks for approval or answers `conflict`: it alone knows
 * the installation. Hosts take `conflict` as final for the document, so a
 * terminal that is busy must not use it.
 */
export type AppOsRefusalCode = Exclude<AppOsErrorCode, "approval_required" | "conflict">;
export type AppOsSourceCloseReason = Exclude<AppOsCloseReason, "conflict">;

/** How an open stream closes when a later check refuses it. */
function refusedCloseReason(code: AppOsErrorCode): AppOsCloseReason {
  if (code === "conflict") return "conflict";
  return code === "unavailable" || code === "busy" ? "unavailable" : "denied";
}

/** What a source writes to. `end` before `opened` refuses the open with `code`. */
export interface AppOsStreamSink {
  /** False once the stream has closed; a source must then attach nothing. */
  isOpen(): boolean;
  /** Authorizes again now. True only for a check that nothing has overtaken; a refusal closes the stream. */
  confirm(): Promise<boolean>;
  opened(): void;
  event(event: { type: string }): void;
  end(reason: AppOsSourceCloseReason, code?: AppOsRefusalCode): void;
  backlog(): number;
}

/** A running source. `close` must release everything it holds. */
export interface AppOsStreamHandle {
  receive(frame: unknown): void;
  /** Called at least every 5 s while the socket is alive and the app is still allowed. */
  touch(): void;
  close(): void;
}

export interface AppOsStream {
  receive(frame: unknown, bytes: number): void;
  grantsChanged(identity: string): void;
  /** Detach. Without a reason the socket is gone: nothing is sent, and anything still queued is dropped. */
  close(reason?: AppOsCloseReason): void;
}

const MAX_HELD_FRAMES = 32;

/**
 * One stream: authorize, open its source, and keep checking. The app's input
 * waits whenever the latest grant change has not been checked yet.
 */
export function openAppOsStream(options: {
  app: string;
  /** The socket's. Every check is about this one, so the stream ends when the app is replaced. */
  installation: string;
  id: string;
  operation: AppOsSubscribeName;
  /** As the app sent it, for the authorizer. */
  input: unknown;
  authorize: AppOsAuthorize;
  open(sink: AppOsStreamSink): Promise<AppOsStreamHandle | null>;
  outbox: AppOsOutbox;
  /** The stream closed: its id can be reused. */
  onClosed(): void;
  /** Its check has settled and its output has drained: its slot is free. */
  onReleased(): void;
}): AppOsStream {
  const { app, installation, id, operation, input, outbox } = options;
  const lane: AppOsLane = outbox.lane(id);
  const eventSchema = APP_OS_OPERATIONS[operation].event;
  let identity: string | null = null;
  let handle: AppOsStreamHandle | null = null;
  let opened = false;
  let closed = false;
  let drained = false;
  let gated = true;
  let checks = 0;
  let pendingWork = 0;
  let recheckTimer: NodeJS.Timeout | undefined;
  let held: unknown[] = [];
  let heldBytes = 0;
  const openTimer = setTimeout(() => { end("unavailable"); }, APP_OS_GATEWAY_TIMEOUT_MS);
  openTimer.unref();

  let released = false;
  function releaseWhenIdle(): void {
    if (released || !closed || !drained || pendingWork > 0) return;
    released = true;
    options.onReleased();
  }

  /** Detach first, then tell the host. False when already closed. */
  function detach(): boolean {
    if (closed) return false;
    closed = true;
    clearTimeout(openTimer);
    clearTimeout(recheckTimer);
    held = [];
    closeHandle(handle);
    handle = null;
    options.onClosed();
    return true;
  }

  function closeHandle(target: AppOsStreamHandle | null): void {
    try { target?.close(); }
    catch (error: unknown) { console.warn("[app-os] stream close failed", error instanceof Error ? error.name : "unknown_error"); }
  }

  function refuse(error: AppOsFailure["error"]): void {
    if (!detach()) return;
    lane.discard({ type: "error", id, error });
    drained = true;
    releaseWhenIdle();
  }

  /** The source finished or failed. What it already sent still goes out, unless the stream overflowed. */
  function end(reason: AppOsSourceCloseReason, code: AppOsRefusalCode = "unavailable"): void {
    if (!opened) { refuse(appOsFailure(code).error); return; }
    if (reason === "overflow") { close(reason); return; }
    if (!detach()) return;
    lane.finish({ type: "closed", id, reason }, () => { drained = true; releaseWhenIdle(); });
  }

  /** Detach and drop what is queued. Also drops what an ended stream is still sending. */
  function close(reason?: AppOsCloseReason): void {
    const last = detach() && reason ? { type: "closed" as const, id, reason } : undefined;
    lane.discard(last);
    drained = true;
    releaseWhenIdle();
  }

  async function authorizeInTime(): ReturnType<AppOsAuthorize> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        options.authorize(app, operation, input, installation),
        new Promise<AppOsFailure>((resolve) => {
          timer = setTimeout(() => { resolve(appOsFailure("unavailable")); }, APP_OS_REAUTHORIZE_MS);
          timer.unref();
        }),
      ]);
    } catch (error: unknown) {
      console.warn("[app-os] stream authorization failed", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    } finally { clearTimeout(timer); }
  }

  /**
   * The newest check decides: one started before a grant change says nothing
   * about it. True when this one decided, and the app is allowed.
   */
  async function recheck(): Promise<boolean> {
    const current = ++checks;
    const startedAt = Date.now();
    clearTimeout(recheckTimer);
    const result = await authorizeInTime();
    if (closed || current !== checks) return false;
    if (!result.ok) {
      if (!opened) refuse(result.error);
      else close(refusedCloseReason(result.error.code));
      return false;
    }
    if (identity !== null && identity !== result.app.identity) {
      if (!opened) refuse(appOsFailure("conflict").error);
      else close("conflict");
      return false;
    }
    const first = identity === null;
    identity = result.app.identity;
    gated = false;
    recheckTimer = setTimeout(() => { void check(); }, Math.max(0, startedAt + APP_OS_REAUTHORIZE_MS - Date.now()));
    recheckTimer.unref();
    if (first) await start();
    else {
      handle?.touch();
      flush();
    }
    return true;
  }

  /** A closed stream keeps its slot until its work settles, so reopening cannot pile work up. */
  async function check(): Promise<boolean> {
    pendingWork++;
    try { return await recheck(); }
    finally {
      pendingWork--;
      releaseWhenIdle();
    }
  }

  async function start(): Promise<void> {
    let started: AppOsStreamHandle | null;
    try { started = await options.open(sink); }
    catch (error: unknown) {
      console.warn("[app-os] stream open failed", error instanceof Error ? error.name : "unknown_error");
      end("unavailable");
      return;
    }
    if (closed) { closeHandle(started); return; }
    handle = started;
    flush();
  }

  function flush(): void {
    while (handle && !gated && held.length > 0) handle.receive(held.shift());
    if (held.length === 0) heldBytes = 0;
  }

  const sink: AppOsStreamSink = {
    isOpen: () => !closed,
    async confirm() {
      while (!closed) if (await check()) return !closed;
      return false;
    },
    opened() {
      if (closed || opened) return;
      opened = true;
      clearTimeout(openTimer);
      lane.frame({ type: "opened", id });
    },
    event(event) {
      if (closed) return;
      const parsed = eventSchema.safeParse(event);
      if (!parsed.success) {
        console.warn("[app-os] stream event did not match its schema", operation);
        end("unavailable");
        return;
      }
      if (!lane.event(parsed.data, event.type === "snapshot")) end("overflow");
    },
    end,
    backlog: () => lane.backlog(),
  };

  void check();

  return {
    receive(frame, bytes) {
      if (closed) return;
      if (handle && !gated) { handle.receive(frame); return; }
      if (held.length >= MAX_HELD_FRAMES || heldBytes + bytes > MAX_APP_OS_STREAM_BUFFER_BYTES) { end("overflow", "too_large"); return; }
      held.push(frame);
      heldBytes += bytes;
    },
    grantsChanged(changed) {
      if (closed || (identity !== null && changed !== identity && changed !== app)) return;
      gated = true;
      void check();
    },
    close,
  };
}
