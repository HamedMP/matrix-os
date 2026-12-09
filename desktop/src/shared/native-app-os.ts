import {
  APP_OS_HELPER_NAMESPACES, APP_OS_OPERATIONS, AppOsError, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, appOsUtf8Bytes, createMatrixAppOs,
  type AppOsCallReply, type AppOsDescription, type AppOsErrorBody, type AppOsErrorCode, type AppOsScope, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";

/**
 * Electron Desktop half of `MatrixOS.os`. The preload hands the main process
 * one MessagePort per document. The port dies with the document, so nothing
 * started on it can outlive it or reach the next one.
 */
export const NATIVE_APP_OS_CHANNEL = "native-app:os";
/** Calls and streams one document may have waiting for an answer, counting those that wait for the owner. Both ends apply it. */
export const NATIVE_APP_OS_MAX_PENDING = 32;

const Id = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const Operation = z.string().max(128);
/** What a sent frame counts besides its JSON, so many tiny ones are bounded too. */
const FRAME_OVERHEAD_BYTES = 64;
/**
 * `data`, `ack` and `close` name an open stream. `ack` confirms one delivered
 * event. `bytes` is what `data` counts until the main process answers `taken`.
 */
export const NativeAppOsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ id: Id, kind: z.literal("describe") }),
  z.strictObject({ id: Id, kind: z.literal("call"), operation: Operation, input: z.unknown() }),
  z.strictObject({ id: Id, kind: z.literal("open"), operation: Operation, input: z.unknown() }),
  z.strictObject({ id: Id, kind: z.literal("data"), frame: z.unknown(), bytes: z.number().int().min(0).max(MAX_APP_OS_STREAM_BUFFER_BYTES) }),
  z.strictObject({ id: Id, kind: z.literal("ack") }),
  z.strictObject({ id: Id, kind: z.literal("close") }),
]);
export type NativeAppOsRequest = z.infer<typeof NativeAppOsRequestSchema>;
type SafeError = Omit<AppOsErrorBody, "installation">;
export type NativeAppOsMessage =
  | { id: number; type: "reply"; reply: { ok: true; result: unknown } | { ok: false; error: SafeError } }
  | { id: number; type: "opened" }
  /** `text` is the JSON of the event. */
  | { id: number; type: "event"; text: string }
  | { id: number; type: "taken"; bytes: number }
  | { id: number; type: "closed"; reason: string }
  | { id: number; type: "error"; error: SafeError };

/** Runs in the preload. `connect` gives the main process the other end of a new port. */
export function createNativeAppOsTransport(connect: () => MessagePort): AppOsTransport {
  const waiting = new Map<number, (message: NativeAppOsMessage | null) => void>();
  let port: MessagePort | null = null;
  let nextId = 0;
  let pending = 0;

  function connected(): MessagePort {
    if (port) return port;
    const opened = connect();
    port = opened;
    opened.onmessage = ({ data }: MessageEvent<NativeAppOsMessage>) => { waiting.get(data.id)?.(data); };
    opened.addEventListener("close", () => {
      if (port === opened) port = null;
      for (const [id, receive] of [...waiting]) { waiting.delete(id); receive(null); }
    });
    return opened;
  }
  /** Takes one of the places and returns how to give it back, which counts once. */
  function takePlace(): (() => void) | null {
    if (pending >= NATIVE_APP_OS_MAX_PENDING) return null;
    pending++;
    let taken = true;
    return () => { if (taken) pending--; taken = false; };
  }
  function request(message: { kind: "describe" } | { kind: "call"; operation: string; input: unknown }): Promise<AppOsCallReply> {
    const leave = takePlace();
    if (!leave) return Promise.resolve(appOsFailure("busy"));
    return new Promise((resolve) => {
      const id = ++nextId;
      const receive = (answer: NativeAppOsMessage | null) => {
        waiting.delete(id);
        leave();
        resolve(answer?.type === "reply" ? answer.reply as AppOsCallReply : appOsFailure("unavailable"));
      };
      waiting.set(id, receive);
      try { connected().postMessage({ id, ...message } satisfies NativeAppOsRequest); }
      catch (error: unknown) {
        console.warn("[app-os] request not sent", error instanceof Error ? error.name : "UnknownError");
        receive(null);
      }
    });
  }

  return {
    async describe() {
      const reply = await request({ kind: "describe" });
      if (!reply.ok) throw new AppOsError(reply.error.code);
      return reply.result as AppOsDescription;
    },
    call: (operation, input) => request({ kind: "call", operation, input }),
    open: (operation, input, handlers) => new Promise((resolve, reject) => {
      const leave = takePlace();
      if (!leave) { reject(new AppOsError("busy")); return; }
      const id = ++nextId;
      let to: MessagePort | null = null;
      const post = (message: NativeAppOsRequest) => to?.postMessage(message);
      let open = false;
      /** Sent, and not taken by the main process yet. */
      let untaken = 0;
      const send = (frame: unknown) => {
        if (!waiting.has(id)) return;
        const bytes = appOsUtf8Bytes(JSON.stringify(frame)) + FRAME_OVERHEAD_BYTES;
        if (untaken + bytes > MAX_APP_OS_STREAM_BUFFER_BYTES) {
          waiting.delete(id);
          post({ id, kind: "close" });
          handlers.onClose("overflow");
          return;
        }
        untaken += bytes;
        post({ id, kind: "data", frame, bytes });
      };
      const receive = (message: NativeAppOsMessage | null) => {
        if (message?.type !== "event") leave();
        if (message?.type === "event") {
          handlers.onEvent(JSON.parse(message.text));
          post({ id, kind: "ack" });
        } else if (message?.type === "taken") {
          untaken -= message.bytes;
        } else if (message?.type === "opened") {
          open = true;
          resolve({
            send,
            close: () => { waiting.delete(id); post({ id, kind: "close" }); },
          });
        } else {
          waiting.delete(id);
          if (open) handlers.onClose(message?.type === "closed" ? message.reason : "closed");
          else reject(message?.type === "error" ? new AppOsError(message.error.code, message.error.scope) : new AppOsError("unavailable"));
        }
      };
      waiting.set(id, receive);
      try {
        to = connected();
        post({ id, kind: "open", operation, input });
      } catch (error: unknown) {
        console.warn("[app-os] request not sent", error instanceof Error ? error.name : "UnknownError");
        receive(null);
      }
    }),
  };
}

type Result = { ok: true; value: unknown } | { ok: false; code: AppOsErrorCode; message: string; scope?: AppOsScope };
interface ResultStream { send(text: string | null): Result; close(): void }

function failure(error: unknown): Result {
  const { code, message, scope } = error instanceof AppOsError ? error : new AppOsError("unavailable");
  return { ok: false, code, message, ...(scope ? { scope } : {}) };
}
async function settled(work: () => Promise<unknown>): Promise<Result> {
  try { return { ok: true, value: await work() }; }
  catch (error: unknown) { return failure(error); }
}
/** The page sends JSON text, or null for a value that has none. */
function fromText(text: unknown): unknown {
  if (typeof text !== "string") throw new AppOsError("invalid_request");
  return JSON.parse(text) as unknown;
}

/**
 * What crosses `contextBridge`, which drops an error's fields and copies values
 * its own way: JSON text in, plain results out. `defineNativeAppOsPage` turns
 * them back into the API. Each stream's callbacks are let go when it closes.
 */
export function createNativeAppOsBridge(transport: AppOsTransport) {
  const { os } = createMatrixAppOs(transport) as unknown as { os: {
    describe(): Promise<unknown>; call(name: string, input: unknown): Promise<unknown>;
    subscribe(name: string, input: unknown, handlers: { onEvent(event: unknown): void; onClose(reason: string): void }): Promise<{ send(frame: unknown): void; close(): void }>;
  } };
  return Object.freeze({
    helpers: Object.entries(APP_OS_OPERATIONS).filter(([name]) => (APP_OS_HELPER_NAMESPACES as readonly string[]).includes(name.split(".")[0]!))
      .map(([name, { kind }]) => ({ name, kind })),
    describe: () => settled(() => os.describe()),
    call: (name: string, text: string | null) => settled(async () => os.call(name, fromText(text))),
    subscribe(name: string, text: string | null, onEvent: (event: unknown) => void, onClose: (reason: string) => void) {
      let page: { onEvent: typeof onEvent; onClose: typeof onClose } | null = { onEvent, onClose };
      return settled(async (): Promise<ResultStream> => {
        try {
          const stream = await os.subscribe(name, fromText(text), {
            onEvent: (event) => page?.onEvent(event),
            onClose: (reason) => {
              const last = page;
              page = null;
              last?.onClose(reason);
            },
          });
          return {
            send(frame) {
              try { stream.send(fromText(frame)); return { ok: true, value: undefined }; }
              catch (error: unknown) { return failure(error); }
            },
            close: () => stream.close(),
          };
        } catch (error: unknown) {
          page = null;
          throw error;
        }
      });
    },
  });
}
export type NativeAppOsBridge = ReturnType<typeof createNativeAppOsBridge>;

/**
 * Runs in the page through `executeInMainWorld`, so it may use nothing from
 * this module. It leaves the API for the preload's `MatrixOS` definition.
 */
export function defineNativeAppOsPage(): void {
  const world = window as unknown as { __matrixNativeBridge: { appOs: NativeAppOsBridge }; __matrixNativeAppOs?: Record<string, unknown> };
  const native = world.__matrixNativeBridge.appOs;
  const settle = (result: Result): unknown => {
    if (result.ok) return result.value;
    const error = Object.assign(new Error(result.message), { code: result.code, ...(result.scope ? { scope: result.scope } : {}) });
    error.name = "AppOsError";
    throw error;
  };
  const warn = (error: unknown) => console.warn("[app-os] app handler failed", error instanceof Error ? error.name : "UnknownError");
  const nameOf = (name: unknown) => typeof name === "string" ? name : "";
  const textOf = (value: unknown): string | null => {
    try { return JSON.stringify(value) ?? null; }
    catch (error: unknown) { console.warn("[app-os] payload rejected", error instanceof Error ? error.name : "UnknownError"); return null; }
  };
  const call = async (name: unknown, input: unknown = {}) => settle(await native.call(nameOf(name), textOf(input)));
  const subscribe = async (name: unknown, input: unknown, handlers: unknown) => {
    let current = handlers as Record<string, unknown> | null | undefined;
    const notify = (method: string, value: unknown) => {
      const handler = current?.[method];
      if (typeof handler !== "function") return;
      try { Promise.resolve(handler.call(current, value)).catch(warn); }
      catch (error: unknown) { warn(error); }
    };
    const stream = settle(await native.subscribe(nameOf(name), textOf(input ?? {}), (event) => notify("onEvent", event), (reason) => {
      notify("onClose", reason);
      current = null;
    })) as ResultStream;
    return Object.freeze({
      send: (frame: unknown) => { settle(stream.send(textOf(frame))); },
      close: () => stream.close(),
    });
  };
  const api: Record<string, unknown> = {
    os: Object.freeze({ describe: async () => settle(await native.describe()), call, subscribe, dynamic: Object.freeze({ call, subscribe }) }),
  };
  for (const { name, kind } of native.helpers) {
    const path = name.split(".");
    let target = api;
    for (const part of path.slice(0, -1)) target = (target[part] ??= {}) as Record<string, unknown>;
    target[path.at(-1)!] = kind === "call"
      ? (input?: unknown) => call(name, input)
      : (input: unknown, handlers: unknown) => subscribe(name, input, handlers);
  }
  world.__matrixNativeAppOs = api;
}
