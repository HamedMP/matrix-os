import {
  APP_OS_CALLS_IN_FLIGHT_PER_APP, APP_OS_ENVELOPE_BYTES, APP_OS_HOST_TIMEOUT_MS, APP_OS_PROMPT_TIMEOUT_MS, AppOsError,
  MATRIX_APP_OS_SOURCE, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_SEND_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure,
  isAppOsAppOperationName,
} from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";
import type { MobileAppOsHost } from "./app-os-host";

/** Characters of JSON text in one injected script. */
const MAX_BATCH_CHARS = 64 * 1024;
const MAX_BATCH_ITEMS = 256;
/** Events too large for one script that may wait on one stream. */
const MAX_WAITING_SNAPSHOTS = 2;
/** The page gives up only after every native deadline has passed. */
export const APP_OS_PAGE_TIMEOUT_MS = APP_OS_PROMPT_TIMEOUT_MS + 4 * APP_OS_HOST_TIMEOUT_MS;

const StreamId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const OperationInput = z.strictObject({ operation: z.string(), input: z.unknown() });
const RequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("os.describe") }),
  z.object({ kind: z.literal("os.call"), input: OperationInput }),
  z.object({ kind: z.literal("os.open"), input: OperationInput.extend({ stream: StreamId }) }),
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
 */
function createPageQueue(inject: (batch: object) => void, onOverflow: (stream: number) => void) {
  const lanes = new Map<string, Lane>();
  let seq = 0;
  let unconfirmed = 0;

  function flush(): void {
    const next = lanes.entries().next();
    if (unconfirmed || next.done) return;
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
      if (item.text.length > MAX_BATCH_CHARS) lane.snapshots--; else lane.smallChars -= item.text.length;
    }
    lanes.delete(key);
    if (lane.items.length > 0) lanes.set(key, lane);
    unconfirmed = ++seq;
    inject({ seq, ...lane.target, items });
  }

  function laneFor(target: Lane["target"]): Lane {
    const key = JSON.stringify(target);
    let lane = lanes.get(key);
    if (!lane) lanes.set(key, lane = { target, items: [], smallChars: 0, snapshots: 0 });
    return lane;
  }

  return {
    reply(id: number, body: unknown) { laneFor({ reply: id }).items.push({ text: JSON.stringify(body), offset: 0 }); flush(); },
    event(stream: number, event: unknown) {
      const text = JSON.stringify(event);
      const lane = laneFor({ stream });
      if (text.length > MAX_BATCH_CHARS) lane.snapshots++; else lane.smallChars += text.length;
      if (lane.snapshots > MAX_WAITING_SNAPSHOTS || lane.smallChars > MAX_APP_OS_STREAM_BUFFER_BYTES) {
        lane.items = [];
        onOverflow(stream);
        return;
      }
      lane.items.push({ text, offset: 0 });
      flush();
    },
    close(stream: number, reason: string) { laneFor({ stream }).items.push({ close: reason }); flush(); },
    confirm(confirmed: unknown) { if (unconfirmed && confirmed === unconfirmed) { unconfirmed = 0; flush(); } },
  };
}

/** Native side of `MatrixOS.os` for one document. `host` is null when the app has no App OS connection. */
export function createAppOsPage(host: MobileAppOsHost | null, inject: (batch: object) => void) {
  const streams = new Map<number, { send(frame: unknown): void; close(): void } | null>();
  let active = true;
  let running = 0;
  const queue = createPageQueue((batch) => { if (active) inject(batch); }, (stream) => finish(stream, "overflow"));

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
      if (active) queue.reply(id, body);
    },
    /** `{ confirm }`, `{ stream, frame }` or `{ stream, close: true }`. */
    receive(message: Record<string, unknown>): void {
      if (message.confirm !== undefined) { queue.confirm(message.confirm); return; }
      const stream = Number(message.stream);
      const handle = streams.get(stream);
      if (!handle) return;
      if (message.close === true) { streams.delete(stream); handle.close(); return; }
      try { handle.send(message.frame); }
      catch (error: unknown) {
        console.warn("[app-os] stream send refused", error instanceof Error ? error.name : "UnknownError");
        finish(stream, "unavailable");
      }
    },
    dispose(): void { active = false; streams.clear(); host?.dispose(); },
  };
}

/**
 * Page half, placed inside the bridge function. It uses that function's
 * `call`, `resolveReply`, `launch` and `documentId`, and defines `appOs`.
 */
export const APP_OS_PAGE_SOURCE = `
    ${MATRIX_APP_OS_SOURCE}
    var osStreams={}, osStreamSeq=0, osParts={};
    function postStream(message){message.type="matrix:app-stream";message.launchId=launch;message.documentId=documentId;window.ReactNativeWebView.postMessage(JSON.stringify(message));}
    function endOsStream(id,reason){var handlers=osStreams[id];delete osStreams[id];if(handlers)handlers.onClose(reason);}
    window.__matrixAppStream=function(batch){
      if(!batch||batch.launchId!==launch||batch.documentId!==documentId)return;
      var key=batch.reply?"r"+batch.reply:"s"+batch.stream;
      batch.items.forEach(function(item){
        if(item.close!==undefined){delete osParts[key];endOsStream(batch.stream,item.close);return;}
        (osParts[key]=osParts[key]||[]).push(item.part);
        if(!item.last)return;
        var value=JSON.parse(osParts[key].join(""));delete osParts[key];
        if(batch.reply)resolveReply(batch.reply,value);
        else if(osStreams[batch.stream])osStreams[batch.stream].onEvent(value);
      });
      postStream({confirm:batch.seq});
    };
    window.addEventListener("pagehide",function(){Object.keys(osStreams).forEach(function(id){endOsStream(id,"unavailable");});osParts={};});
    var appOs=createMatrixAppOs({
      describe:function(){return call("os.describe",{}).then(function(reply){return reply.ok?reply.result:null;});},
      call:function(operation,input){return call("os.call",{operation:operation,input:input});},
      open:function(operation,input,handlers){
        var id=++osStreamSeq;osStreams[id]=handlers;
        return call("os.open",{stream:id,operation:operation,input:input}).then(function(reply){
          if(!reply.ok)throw reply.error;
          return {send:function(frame){postStream({stream:id,frame:frame});},close:function(){delete osStreams[id];delete osParts["s"+id];postStream({stream:id,close:true});}};
        }).then(null,function(error){delete osStreams[id];throw error;});
      }
    });`;
