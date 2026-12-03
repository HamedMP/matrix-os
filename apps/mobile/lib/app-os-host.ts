import {
  APP_GRANTS_PATH, APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, APP_OS_ERROR_MESSAGES, APP_OS_HOST_TIMEOUT_MS,
  APP_OS_STREAMS_PER_DOCUMENT, AppOsCallReplySchema, AppOsCallRequestSchema, AppOsDescriptionSchema, AppOsError,
  AppOsClientFrameSchema, AppOsGrantRequestSchema, AppOsServerFrameSchema, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_CALL_REPLY_BYTES,
  MAX_APP_OS_SEND_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, appOsUtf8Bytes, createAppOsChunkAssembler,
  type AppOsCallReply, type AppOsClientFrame, type AppOsCloseReason, type AppOsFailure, type AppOsServerFrame, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import { combineAbortSignals } from "@matrix-os/contracts/runtime-lifecycle";
import type { AppOsApprovals } from "./app-os-approvals";
import { readBoundedJsonReply, untilAborted } from "./bounded-json-reply";
import { createRequestTimeout } from "./requests/http";

const PING_MS = 25_000;
const MAX_GRANT_REPLY_BYTES = 16 * 1024;

/** The signed-in computer an app was opened from. Its credentials stay here. */
export interface AppOsConnection {
  computer: string;
  /** Described by the gateway together with the launch's installation. Without it nothing is asked. */
  name: string | undefined;
  /** `beforeSend` runs last before the request leaves the phone, and nothing is sent when it rejects. */
  request(path: typeof APP_OS_CALL_PATH | typeof APP_GRANTS_PATH, init: RequestInit, beforeSend?: () => Promise<void>): Promise<Response>;
  openSocket(app: string, installation: string, signal: AbortSignal): Promise<WebSocket>;
}
/** The connection of one launch URL. */
export interface AppOsLaunch extends AppOsConnection {
  /** Read before this launch URL loads, and never given to a page. */
  installation: string | undefined;
  /** Launches the app again when it was replaced since. */
  reloaded(app: string, signal: AbortSignal): Promise<void>;
}
export type MobileAppOsHost = AppOsTransport & { dispose(): void };

type Handlers = Parameters<AppOsTransport["open"]>[2];
interface Stream {
  handlers: Handlers;
  assembler: ReturnType<typeof createAppOsChunkAssembler>;
  /** Set until the gateway accepts or refuses the open. */
  answer: ((reply: { ok: true } | AppOsFailure) => void) | null;
}
interface Link {
  /** Aborted with the link, so it also ends a dial under way. */
  dial: AbortController;
  ws: WebSocket | null;
  isReady: boolean;
  ready: Promise<WebSocket>;
  settle: { resolve(ws: WebSocket): void; reject(error: Error): void };
  ping: ReturnType<typeof setInterval> | undefined;
  awaitingPong: boolean;
}

function warn(what: string, error: unknown): void {
  console.warn(`[app-os] ${what}`, error instanceof Error ? error.name : "UnknownError");
}

function exceeds(payload: unknown, maxBytes: number): boolean {
  return appOsUtf8Bytes(JSON.stringify(payload) ?? "") > maxBytes;
}

/** What the page may see of a failure. The installation stays native. */
function pageFailure({ error: { code, scope } }: AppOsFailure): AppOsFailure {
  return { ok: false, error: { code, message: APP_OS_ERROR_MESSAGES[code], ...(scope ? { scope } : {}) } };
}

/**
 * App OS API for one app document. `dispose` ends its calls, prompts, streams
 * and socket. `installation` was read before the document loaded and never
 * changes. A `conflict` means the app was replaced: it ends everything here for
 * good, and only a new document can use the API again. `present` resolves once
 * no check whether the document is still there is under way.
 */
export function createMobileAppOsHost({ app, installation, launch, connection, approvals, present }: {
  app: string; installation: string | undefined; launch: string; connection(): AppOsConnection | undefined; approvals: AppOsApprovals;
  present(): Promise<void>;
}): MobileAppOsHost {
  const lifetime = new AbortController();
  /** Aborted once the app was replaced. */
  const replaced = new AbortController();
  const streams = new Map<string, Stream>();
  let link: Link | null = null;
  let streamSeq = 0;

  function replace(): void {
    replaced.abort();
    if (link) drop(link, "conflict");
  }

  function connected(): AppOsConnection {
    if (replaced.signal.aborted) throw new AppOsError("conflict");
    const current = connection();
    if (!current || lifetime.signal.aborted) throw new AppOsError("unavailable");
    return current;
  }

  async function post(target: AppOsConnection, path: typeof APP_OS_CALL_PATH | typeof APP_GRANTS_PATH, body: string, maxReply: number, beforeSend?: () => Promise<void>): Promise<AppOsCallReply> {
    const timeout = createRequestTimeout(APP_OS_HOST_TIMEOUT_MS);
    const { signal, dispose } = combineAbortSignals(lifetime.signal, timeout.signal);
    try {
      const response = await untilAborted(target.request(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body, signal, redirect: "error",
      }, beforeSend && (() => untilAborted(beforeSend(), signal))), signal);
      if (!response.ok) {
        await response.body?.cancel();
        return appOsFailure(response.status === 413 ? "too_large" : "unavailable");
      }
      const reply = AppOsCallReplySchema.parse(await readBoundedJsonReply(response, maxReply, signal));
      if (!reply.ok && reply.error.code === "conflict" && !lifetime.signal.aborted) replace();
      return reply;
    } catch (error: unknown) {
      warn("request unavailable", error);
      return appOsFailure("unavailable");
    } finally { dispose(); timeout.cancel(); }
  }

  /** Runs once, and once more after the owner allows what it needs. */
  async function withApproval<T extends { ok: true }>(attempt: () => Promise<T | AppOsFailure>): Promise<T | AppOsFailure> {
    const target = connected();
    const first = await attempt();
    if (first.ok) return first;
    const { code, scope } = first.error;
    if (code !== "approval_required" || !scope || !installation) return pageFailure(first);
    if (first.error.installation !== installation) { replace(); return appOsFailure("conflict"); }
    if (!target.name) return appOsFailure("unavailable");
    // An aborted signal shows no prompt.
    const asking = combineAbortSignals(lifetime.signal, replaced.signal);
    const outcome = await approvals.request({
      launch, computer: target.computer, app, name: target.name, scope, installation, signal: asking.signal,
      async grant() {
        const body = JSON.stringify(AppOsGrantRequestSchema.parse({ app, scope, installation }));
        const reply = await post(target, APP_GRANTS_PATH, body, MAX_GRANT_REPLY_BYTES, present);
        if (!reply.ok) throw new AppOsError(reply.error.code);
      },
    }).finally(asking.dispose);
    if (replaced.signal.aborted) return appOsFailure("conflict");
    if (lifetime.signal.aborted || outcome === "unavailable") return appOsFailure("unavailable");
    if (outcome === "denied") return appOsFailure("denied", scope);
    // Another document's prompt can have brought this answer.
    await untilAborted(present(), lifetime.signal);
    const second = await attempt();
    return second.ok ? second : pageFailure(second);
  }

  function transmit(frame: AppOsClientFrame): void {
    if (!link?.ws || !link.isReady) return;
    try { link.ws.send(JSON.stringify(frame)); }
    catch (error: unknown) { warn("socket send failed", error); drop(link); }
  }

  function end(id: string, reason: AppOsCloseReason): void {
    const stream = streams.get(id);
    if (!stream) return;
    streams.delete(id);
    if (stream.answer) stream.answer(appOsFailure(reason === "denied" || reason === "conflict" ? reason : "unavailable"));
    else stream.handlers.onClose(reason);
  }

  /** Forgets the socket and ends every stream it carried. */
  function drop(target: Link, reason: AppOsCloseReason = "unavailable"): void {
    if (link !== target) return;
    link = null;
    target.dial.abort();
    clearInterval(target.ping);
    target.settle.reject(new AppOsError("unavailable"));
    try { target.ws?.close(); }
    catch (error: unknown) { warn("socket close failed", error); }
    for (const id of [...streams.keys()]) end(id, reason);
  }

  function parseFrame(data: unknown): AppOsServerFrame | null {
    if (typeof data !== "string" || data.length > MAX_APP_OS_STREAM_BUFFER_BYTES) return null;
    try { return AppOsServerFrameSchema.safeParse(JSON.parse(data)).data ?? null; }
    catch (error: unknown) { warn("server frame is not JSON", error); return null; }
  }

  function receive(target: Link, data: unknown): void {
    if (link !== target || !target.ws) return;
    const frame = parseFrame(data);
    if (!frame) { console.warn("[app-os] malformed server frame"); drop(target); return; }
    target.awaitingPong = false;
    if (frame.type === "pong") return;
    if (frame.type === "ready") {
      if (target.isReady) return;
      target.isReady = true;
      target.settle.resolve(target.ws);
      target.ping = setInterval(() => {
        if (target.awaitingPong) { drop(target); return; }
        target.awaitingPong = true;
        transmit({ type: "ping" });
      }, PING_MS);
      return;
    }
    // The stream may have closed while this frame was on its way.
    const stream = streams.get(frame.id);
    if (!stream) return;
    if ((frame.type === "closed" && frame.reason === "conflict") || (frame.type === "error" && frame.error.code === "conflict")) replace();
    else if (frame.type === "opened") { stream.answer?.({ ok: true }); stream.answer = null; }
    else if (frame.type === "closed") end(frame.id, frame.reason);
    else if (frame.type === "error") {
      if (!stream.answer) { end(frame.id, "unavailable"); return; }
      streams.delete(frame.id);
      stream.answer({ ok: false, error: frame.error });
    } else if (frame.type === "event") stream.handlers.onEvent(frame.event);
    else {
      let result: ReturnType<Stream["assembler"]["push"]>;
      try { result = stream.assembler.push(frame); }
      catch (error: unknown) {
        warn("snapshot refused", error);
        transmit({ type: "close", id: frame.id });
        end(frame.id, "unavailable");
        return;
      }
      if (result.done) stream.handlers.onEvent(result.event);
    }
  }

  function ensureLink(loaded: string): Link {
    if (link) return link;
    let settle!: Link["settle"];
    const ready = new Promise<WebSocket>((resolve, reject) => { settle = { resolve, reject }; });
    const created: Link = { dial: new AbortController(), ws: null, isReady: false, ready, settle, ping: undefined, awaitingPong: false };
    link = created;
    connected().openSocket(app, loaded, created.dial.signal).then((ws) => {
      if (link !== created) { ws.close(); return; }
      created.ws = ws;
      ws.onmessage = (event) => receive(created, event.data);
      ws.onerror = () => drop(created);
      ws.onclose = () => drop(created);
    }).catch((error: unknown) => { warn("socket unavailable", error); drop(created); });
    return created;
  }

  async function openOnce(operation: string, input: unknown, handlers: Handlers): Promise<{ ok: true; id: string } | AppOsFailure> {
    connected();
    if (!installation) return appOsFailure("unavailable");
    if (streams.size >= APP_OS_STREAMS_PER_DOCUMENT) return appOsFailure("busy");
    const id = `s${++streamSeq}`;
    const frame: AppOsClientFrame = { type: "open", id, operation, input };
    if (!AppOsClientFrameSchema.safeParse(frame).success) return appOsFailure("invalid_request");
    if (exceeds(input, MAX_APP_OS_SEND_BYTES)) return appOsFailure("too_large");
    const reply = await new Promise<{ ok: true } | AppOsFailure>((resolve) => {
      const target = ensureLink(installation);
      const timer = setTimeout(() => {
        if (!target.isReady) { drop(target); return; }
        transmit({ type: "close", id });
        end(id, "unavailable");
      }, APP_OS_HOST_TIMEOUT_MS);
      streams.set(id, {
        handlers, assembler: createAppOsChunkAssembler(id),
        answer: (answer) => { clearTimeout(timer); resolve(answer); },
      });
      target.ready.then(() => { if (streams.has(id)) transmit(frame); }, (error: unknown) => {
        warn("stream unavailable", error);
        end(id, "unavailable");
      });
    });
    return reply.ok ? { ok: true, id } : reply;
  }

  return {
    async describe() {
      const reply = await post(connected(), APP_OS_CALL_PATH, JSON.stringify({ app, operation: APP_OS_DESCRIBE_OPERATION, input: {}, installation }), MAX_APP_OS_CALL_REPLY_BYTES);
      if (!reply.ok) throw new AppOsError(reply.error.code);
      const { version, operations, installation: described } = AppOsDescriptionSchema.parse(reply.result);
      if (installation && described && described !== installation) replace();
      // Another installation's powers are not this document's.
      if (described !== installation) throw new AppOsError("unavailable");
      return { version, operations };
    },
    async call(operation, input) {
      if (!installation) return appOsFailure("unavailable");
      const request = AppOsCallRequestSchema.safeParse({ app, operation, input: input ?? {}, installation });
      if (!request.success) return appOsFailure("invalid_request");
      if (exceeds(request.data.input, MAX_APP_OS_CALL_INPUT_BYTES)) return appOsFailure("too_large");
      const body = JSON.stringify(request.data);
      return withApproval(() => post(connected(), APP_OS_CALL_PATH, body, MAX_APP_OS_CALL_REPLY_BYTES));
    },
    async open(operation, input, handlers) {
      const reply = await withApproval(() => openOnce(operation, input ?? {}, handlers));
      if (!reply.ok) throw new AppOsError(reply.error.code, reply.error.scope);
      const { id } = reply;
      return {
        send(frame) {
          if (!streams.has(id)) throw new AppOsError("unavailable");
          if (exceeds(frame, MAX_APP_OS_SEND_BYTES)) throw new AppOsError("too_large");
          transmit({ type: "data", id, frame });
        },
        close() { if (streams.delete(id)) transmit({ type: "close", id }); },
      };
    },
    dispose() {
      lifetime.abort();
      if (link) drop(link);
    },
  };
}
