import {
  APP_OS_CALLS_IN_FLIGHT_PER_APP, APP_OS_ENVELOPE_BYTES, APP_OS_HOST_TIMEOUT_MS, APP_OS_PROMPT_TIMEOUT_MS, AppOsError,
  MATRIX_APP_OS_SOURCE, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_CALL_REPLY_BYTES, MAX_APP_OS_SEND_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure,
  isAppOsAppOperationName,
} from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";
import type { MobileAppOsHost } from "./app-os-host";

/** Characters of JSON text in one injected script. */
const MAX_BATCH_CHARS = 64 * 1024;
const MAX_BATCH_ITEMS = 256;
/** Events too large for one script that may wait on one stream. */
const MAX_WAITING_SNAPSHOTS = 2;
/** Memory of everything that waits for one page: four replies of the largest size, at two bytes a character. */
const MAX_QUEUED_BYTES = 4 * 2 * MAX_APP_OS_CALL_REPLY_BYTES;
/** Replies and streams that may wait at once. The injected client has at most 32 requests and 8 streams. */
const MAX_LANES = 64;
/**
 * A page that confirms nothing for this many checks in a row has stalled. The
 * phone can suspend the app between two checks, so one late check is not enough.
 */
const CONFIRM_CHECK_MS = 10_000;
const CONFIRM_CHECKS = 3;
/** The same, when the document may have been replaced. */
const PRESENCE_CHECK_MS = 1_000;
/** How long an App OS request of a new page waits for the key of its document. */
const KEY_TIMEOUT_MS = 10_000;
/** The page gives up only after every native deadline has passed. */
export const APP_OS_PAGE_TIMEOUT_MS = APP_OS_PROMPT_TIMEOUT_MS + 4 * APP_OS_HOST_TIMEOUT_MS;

const StreamId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const OperationInput = z.strictObject({ operation: z.string(), input: z.unknown() });
const RequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("os.describe") }),
  z.object({ kind: z.literal("os.call"), input: OperationInput }),
  z.object({ kind: z.literal("os.open"), input: OperationInput.extend({ stream: StreamId }) }),
]);

/**
 * Every field of a stream message. JSON has no `undefined`, so a payload is
 * missing exactly when it is undefined; `null` is one.
 */
const envelope = { type: z.literal("matrix:app-stream"), launchId: z.string(), documentId: z.string(), key: z.string() };
const StreamMessageSchema = z.union([
  z.strictObject({ ...envelope, confirm: StreamId }),
  z.strictObject({ ...envelope, stream: StreamId, close: z.literal(true) }),
  z.strictObject({ ...envelope, stream: StreamId, frame: z.unknown().refine((frame) => frame !== undefined) }),
]);

export function isAppOsKind(kind: unknown): kind is string {
  return typeof kind === "string" && kind.startsWith("os.");
}

/** Bytes one page message may have, or null when this is not an App OS message. */
export function maxAppOsMessageBytes(frame: { type?: unknown; kind?: unknown }): number | null {
  if (frame.type === "matrix:app-stream") return MAX_APP_OS_SEND_BYTES + APP_OS_ENVELOPE_BYTES;
  if (frame.type !== "matrix:app-request" || !isAppOsKind(frame.kind)) return null;
  return (frame.kind === "os.call" ? MAX_APP_OS_CALL_INPUT_BYTES : MAX_APP_OS_SEND_BYTES) + APP_OS_ENVELOPE_BYTES;
}

type Item = { text: string; offset: number } | { close: string };
interface Lane { target: { reply: number } | { stream: number }; items: Item[]; smallChars: number; snapshots: number }

/**
 * Sends JSON to the page in bounded scripts. The next script waits until the
 * page confirms the last one, so a busy page slows delivery instead of
 * collecting scripts. Each stream and reply has its own lane and lanes take
 * turns, so a long snapshot does not hold up the others.
 *
 * When the page stops confirming, or too much waits for it, everything that
 * waits is dropped for one last `ended` script. Nothing else is queued until
 * the page confirms that one.
 */
function createPageQueue({ inject, onOverflow, onStalled, onResumed, onPresent }: {
  inject(batch: object): void; onOverflow(stream: number): void; onStalled(): void; onResumed(): void; onPresent(): void;
}) {
  const lanes = new Map<string, Lane>();
  let queuedBytes = 0;
  let stalled = false;
  let check: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let unconfirmed = 0;
  /** The document must still answer a script sent after the last navigation report. */
  let presenceDue = false;
  let presenceDeadline = false;

  function stall(): void {
    console.warn("[app-os] the page stopped taking messages");
    clearTimeout(check);
    presenceDue = presenceDeadline = false;
    lanes.clear();
    queuedBytes = 0;
    stalled = true;
    onStalled();
    unconfirmed = ++seq;
    inject({ seq, ended: true });
  }

  function expectConfirmation(checks: number, ms: number): void {
    check = setTimeout(() => { if (checks === 1) stall(); else expectConfirmation(checks - 1, ms); }, ms);
  }

  /** Queues one item, or stalls when the page has too much waiting. */
  function push(target: Lane["target"], item: Item): void {
    if (stalled) return;
    const lane = laneFor(target);
    if ("text" in item) queuedBytes += 2 * item.text.length;
    if (lanes.size > MAX_LANES || queuedBytes > MAX_QUEUED_BYTES) { stall(); return; }
    lane.items.push(item);
    flush();
  }

  function send(batch: object, checkMs: number): void {
    unconfirmed = ++seq;
    expectConfirmation(CONFIRM_CHECKS, checkMs);
    inject({ seq, ...batch });
  }

  function flush(): void {
    if (unconfirmed) return;
    if (presenceDue) {
      presenceDue = false;
      presenceDeadline = true;
      send({ items: [] }, PRESENCE_CHECK_MS);
      return;
    }
    const next = lanes.entries().next();
    if (next.done) return;
    const [key, lane] = next.value;
    const items: object[] = [];
    for (let room = MAX_BATCH_CHARS, item = lane.items[0]; item && room > 0 && items.length < MAX_BATCH_ITEMS; item = lane.items[0]) {
      if ("close" in item) { items.push(item); lane.items.shift(); continue; }
      let stop = Math.min(item.text.length, item.offset + room);
      // Keep a surrogate pair in one script.
      if (stop < item.text.length && (item.text.charCodeAt(stop - 1) & 0xfc00) === 0xd800) stop--;
      if (stop === item.offset) break;
      const last = stop === item.text.length;
      items.push({ part: item.text.slice(item.offset, stop), last });
      room -= stop - item.offset;
      item.offset = stop;
      if (!last) break;
      lane.items.shift();
      queuedBytes -= 2 * item.text.length;
      if (item.text.length > MAX_BATCH_CHARS) lane.snapshots--; else lane.smallChars -= item.text.length;
    }
    lanes.delete(key);
    if (lane.items.length > 0) lanes.set(key, lane);
    send({ ...lane.target, items }, CONFIRM_CHECK_MS);
  }

  function laneFor(target: Lane["target"]): Lane {
    const key = JSON.stringify(target);
    let lane = lanes.get(key);
    if (!lane) lanes.set(key, lane = { target, items: [], smallChars: 0, snapshots: 0 });
    return lane;
  }

  /** Drops what waits for one stream. A script already with the page stays. */
  function drop(stream: number): void {
    const key = JSON.stringify({ stream });
    for (const item of lanes.get(key)?.items ?? []) if ("text" in item) queuedBytes -= 2 * item.text.length;
    lanes.delete(key);
  }

  /** The document has not yet answered for the last navigation report. */
  const checking = () => presenceDue || presenceDeadline;

  return {
    drop,
    checking,
    reply(id: number, body: unknown) { push({ reply: id }, { text: JSON.stringify(body), offset: 0 }); },
    event(stream: number, event: unknown) {
      if (stalled) return;
      const text = JSON.stringify(event);
      const lane = laneFor({ stream });
      if (text.length > MAX_BATCH_CHARS) lane.snapshots++; else lane.smallChars += text.length;
      if (lane.snapshots > MAX_WAITING_SNAPSHOTS || lane.smallChars > MAX_APP_OS_STREAM_BUFFER_BYTES) {
        drop(stream);
        onOverflow(stream);
        return;
      }
      push({ stream }, { text, offset: 0 });
    },
    /** Only after a normal end does the app still get what waits. */
    close(stream: number, reason: string) {
      if (reason !== "ended" && reason !== "closed") drop(stream);
      push({ stream }, { close: reason });
    },
    confirm(confirmed: number) {
      if (!unconfirmed || confirmed !== unconfirmed) return;
      clearTimeout(check);
      unconfirmed = 0;
      presenceDeadline = false;
      if (stalled) { stalled = false; onResumed(); }
      flush();
      if (!checking()) onPresent();
    },
    checkPresence() {
      if (stalled) return;
      presenceDue = true;
      if (unconfirmed && !presenceDeadline) {
        clearTimeout(check);
        presenceDeadline = true;
        expectConfirmation(CONFIRM_CHECKS, PRESENCE_CHECK_MS);
      }
      flush();
    },
    dispose() { clearTimeout(check); lanes.clear(); },
  };
}

/**
 * Native side of `MatrixOS.os` for one document. A page that stalls loses its host, and gets
 * a new one once it runs again.
 */
export function createAppOsPage(createHost: (present: () => Promise<void>) => MobileAppOsHost, inject: (batch: object) => void) {
  const streams = new Map<number, { send(frame: unknown): void; close(): void } | null>();
  /** Hosts that wait for the document to answer. A host that ends stops waiting itself. */
  let waiting: Array<() => void> = [];
  function present(): Promise<void> {
    // Another check can have started by the time one is answered.
    return queue.checking() ? new Promise<void>((resolve) => { waiting.push(resolve); }).then(present) : Promise.resolve();
  }
  let host: MobileAppOsHost | null = createHost(present);
  let active = true;
  let stalled = false;
  let stalls = 0;
  /** A host nobody used holds nothing that must end. */
  let used = false;
  let running = 0;
  function endHost(): void {
    streams.clear();
    host?.dispose();
    host = null;
    waiting = [];
  }
  const queue = createPageQueue({
    inject: (batch) => { if (active) inject(batch); },
    onOverflow: (stream) => finish(stream, "overflow"),
    onStalled: () => { stalled = true; stalls++; endHost(); },
    onResumed: () => { stalled = false; host = createHost(present); },
    onPresent: () => { for (const resolve of waiting.splice(0)) resolve(); },
  });

  function finish(stream: number, reason: string): void {
    const handle = streams.get(stream);
    if (!active || !streams.delete(stream)) return;
    handle?.close();
    queue.close(stream, reason);
  }

  async function answer(frame: unknown): Promise<unknown> {
    const request = RequestSchema.safeParse(frame);
    if (!request.success) return appOsFailure("invalid_request");
    if (!host) return appOsFailure("unavailable");
    if (request.data.kind === "os.describe") return { ok: true, result: await host.describe() };
    const { operation, input } = request.data.input;
    // A page can skip the injected client, which refuses these as well.
    if (!isAppOsAppOperationName(operation)) return appOsFailure("invalid_request");
    if (request.data.kind === "os.call") return host.call(operation, input);
    const { stream } = request.data.input;
    if (streams.has(stream)) return appOsFailure("invalid_request");
    streams.set(stream, null);
    try {
      const handle = await host.open(operation, input, {
        onEvent: (event) => { if (active && streams.has(stream)) queue.event(stream, event); },
        onClose: (reason) => finish(stream, reason),
      });
      // It may have ended while the open was being answered.
      if (streams.has(stream)) streams.set(stream, handle); else handle.close();
      return { ok: true, result: null };
    } catch (error: unknown) { streams.delete(stream); throw error; }
  }

  return {
    async request(id: number, frame: unknown): Promise<void> {
      // The `ended` script rejects this one in the page.
      if (!active || stalled) return;
      used = true;
      const before = stalls;
      let body: unknown;
      if (running >= APP_OS_CALLS_IN_FLIGHT_PER_APP) body = appOsFailure("busy");
      else {
        running++;
        try { body = await answer(frame); }
        catch (error: unknown) {
          if (!(error instanceof AppOsError)) console.warn("[app-os] request failed", error instanceof Error ? error.name : "UnknownError");
          const { code, message, scope } = error instanceof AppOsError ? error : new AppOsError("unavailable");
          body = { ok: false, error: { code, message, ...(scope ? { scope } : {}) } };
        } finally { running--; }
      }
      if (active && stalls === before) queue.reply(id, body);
    },
    /** `{ confirm }`, `{ stream, frame }` or `{ stream, close: true }` with the envelope. Anything else is dropped. */
    receive(untrusted: unknown): void {
      const { data: message } = StreamMessageSchema.safeParse(untrusted);
      if (!message) { console.warn("[app-os] malformed stream message"); return; }
      if ("confirm" in message) { queue.confirm(message.confirm); return; }
      const { stream } = message;
      // What waits may outlive the stream itself.
      if ("close" in message) queue.drop(stream);
      const handle = streams.get(stream);
      if (!handle) return;
      if ("close" in message) { streams.delete(stream); handle.close(); return; }
      try { handle.send(message.frame); }
      catch (error: unknown) {
        console.warn("[app-os] stream send refused", error instanceof Error ? error.name : "UnknownError");
        finish(stream, "unavailable");
      }
    },
    /**
     * The document may have been replaced. Unless it answers, its host ends as
     * for a stalled page: one that was only busy gets a new host.
     */
    checkPresence(): void { if (used) queue.checkPresence(); },
    dispose(): void { active = false; queue.dispose(); endHost(); },
  };
}

/**
 * Page half, placed inside the bridge function. It uses that function's
 * `call`, `resolveReply`, `rejectOsRequests`, `launch` and `documentId`, and defines `appOs` and `osKey`.
 */
export const APP_OS_PAGE_SOURCE = `
    ${MATRIX_APP_OS_SOURCE}
    var osStreams={}, osStreamSeq=0, osParts={}, osKey, osKeyWaiting=[];
    window.__matrixAppOsKey=function(message){
      if(!message||message.launchId!==launch||message.documentId!==documentId)return;
      osKey=message.key;osKeyWaiting.splice(0).forEach(function(run){run();});
    };
    function callOs(kind,input){
      if(osKey)return call(kind,input);
      return new Promise(function(resolve,reject){
        if(osKeyWaiting.length>=32){reject(new Error("App request unavailable"));return;}
        function run(){clearTimeout(timer);resolve(call(kind,input));}
        var timer=setTimeout(function(){osKeyWaiting.splice(osKeyWaiting.indexOf(run),1);reject(new Error("App request unavailable"));},${KEY_TIMEOUT_MS});
        osKeyWaiting.push(run);
      });
    }
    function postStream(message){message.type="matrix:app-stream";message.launchId=launch;message.documentId=documentId;message.key=osKey;window.ReactNativeWebView.postMessage(JSON.stringify(message));}
    function endOsStream(id,reason){var handlers=osStreams[id];delete osStreams[id];if(handlers)handlers.onClose(reason);}
    window.__matrixAppStream=function(batch){
      if(!batch||batch.launchId!==launch||batch.documentId!==documentId)return;
      if(batch.ended){
        postStream({confirm:batch.seq});osParts={};
        rejectOsRequests();
        Object.keys(osStreams).forEach(function(id){endOsStream(id,"unavailable");});
        return;
      }
      var key=batch.reply?"r"+batch.reply:"s"+batch.stream;
      batch.items.forEach(function(item){
        if(item.close!==undefined){delete osParts[key];endOsStream(batch.stream,item.close);return;}
        if(!batch.reply&&!osStreams[batch.stream]){delete osParts[key];return;}
        (osParts[key]=osParts[key]||[]).push(item.part);
        if(!item.last)return;
        var value=JSON.parse(osParts[key].join(""));delete osParts[key];
        if(batch.reply)resolveReply(batch.reply,value);
        else osStreams[batch.stream].onEvent(value);
      });
      postStream({confirm:batch.seq});
    };
    window.addEventListener("pagehide",function(){Object.keys(osStreams).forEach(function(id){endOsStream(id,"unavailable");});osParts={};});
    var appOs=createMatrixAppOs({
      describe:function(){return callOs("os.describe",{}).then(function(reply){return reply.ok?reply.result:null;});},
      call:function(operation,input){return callOs("os.call",{operation:operation,input:input});},
      open:function(operation,input,handlers){
        var id=++osStreamSeq;osStreams[id]=handlers;
        return callOs("os.open",{stream:id,operation:operation,input:input}).then(function(reply){
          if(!reply.ok)throw reply.error;
          return {send:function(frame){postStream({stream:id,frame:frame});},close:function(){delete osStreams[id];delete osParts["s"+id];postStream({stream:id,close:true});}};
        }).then(null,function(error){delete osStreams[id];throw error;});
      }
    });`;
