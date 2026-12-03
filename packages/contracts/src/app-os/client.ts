import {
  APP_OS_OPERATIONS,
  type AppOsCallName,
  type AppOsEvent,
  type AppOsInput,
  type AppOsOperationName,
  type AppOsOutput,
  type AppOsSend,
  type AppOsSubscribeName,
} from "#app-os/operations";
import {
  APP_OS_ERROR_CODES,
  APP_OS_CLOSE_REASONS,
  APP_OS_DESCRIBED_OPERATIONS,
  APP_OS_ERROR_MESSAGES,
  type APP_OS_HOST_OPERATIONS,
  APP_OS_OPENING_EVENTS,
  APP_OS_OPERATION_STATES,
  APP_OS_VERSION,
  MAX_APP_OS_CALL_INPUT_BYTES,
  MAX_APP_OS_SEND_BYTES,
  MAX_APP_OS_SNAPSHOT_BYTES,
  MAX_APP_OS_STREAM_BUFFER_BYTES,
  appOsUtf8Bytes,
  isAppOsAppOperationName,
  type AppOsCallReply,
  type AppOsDescription,
  type AppOsErrorCode,
  type AppOsOperationState,
} from "#app-os/protocol";
import { AppOsScopeSchema, type AppOsScope } from "#app-os/scopes";

/**
 * What a host gives the client. `describe` resolves with an `AppOsDescription`
 * and `call` with a reply. A refused `open` rejects with an error that has a
 * `code`, or whose message is the fixed message of that code.
 */
export interface AppOsTransport {
  describe(): Promise<AppOsDescription>;
  call(operation: string, input: unknown): Promise<AppOsCallReply>;
  open(operation: string, input: unknown, handlers: { onEvent(e: unknown): void; onClose(reason: string): void }): Promise<{ send(frame: unknown): void; close(): void }>;
}

/** The error every `MatrixOS.os` method fails with. It carries a fixed message only. */
export class AppOsError extends Error {
  readonly code: AppOsErrorCode;
  readonly scope?: AppOsScope;
  constructor(code: AppOsErrorCode, scope?: AppOsScope) {
    super(APP_OS_ERROR_MESSAGES[code]);
    this.name = "AppOsError";
    this.code = code;
    if (scope !== undefined) this.scope = scope;
  }
}

export interface AppOsStreamHandlers<N extends AppOsSubscribeName> {
  onEvent?(event: AppOsEvent<N>): void;
  /** Called once, also after the app's own `close()`. */
  onClose?(reason: string): void;
}
export interface AppOsStream<N extends AppOsSubscribeName> {
  send(frame: AppOsSend<N>): void;
  close(): void;
}

/** The input can be left out only when `{}` is valid. */
type CallInput<N extends AppOsCallName> = Record<string, never> extends AppOsInput<N> ? [input?: AppOsInput<N>] : [input: AppOsInput<N>];
/** Each name with its own input, so a name that could be several operations needs an input valid for all. */
type AppCallName = Exclude<AppOsCallName, (typeof APP_OS_HOST_OPERATIONS)[number]>;
type CallArgs = { [N in AppCallName]: [name: N, ...input: CallInput<N>] }[AppCallName];
/** `never` for a name that could be several operations: narrow it before subscribing. Keeps handler parameters inferred. */
type OneName<N extends string, All extends string = N> = N extends unknown ? ([All] extends [N] ? N : never) : never;
type Helper<N extends AppOsOperationName> = N extends AppOsSubscribeName
  ? (input: AppOsInput<N>, handlers: AppOsStreamHandlers<N>) => Promise<AppOsStream<N>>
  : N extends AppOsCallName ? (...input: CallInput<N>) => Promise<AppOsOutput<N>> : never;
/** `"tabs.list"` becomes `{ tabs: { list } }`. */
type Nest<Path extends string, Value> = Path extends `${infer Head}.${infer Rest}`
  ? { [K in Head]: Nest<Rest, Value> } : { [K in Path]: Value };
type Merge<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never;
type Helpers<Namespace extends string> = Merge<{
  [N in AppOsOperationName]: N extends `${Namespace}.${infer Rest}` ? Nest<Rest, Helper<N>> : never
}[AppOsOperationName]>;

/** Hosts put these on `window.MatrixOS`. They cannot call the host's own operations. */
export interface MatrixAppOs {
  os: {
    describe(): Promise<AppOsDescription>;
    dynamic: AppOsDynamic;
    call<A extends CallArgs>(...args: A): Promise<AppOsOutput<A[0]>>;
    subscribe<N extends AppOsSubscribeName>(name: N & OneName<N>, input: AppOsInput<N>, handlers: AppOsStreamHandlers<N>): Promise<AppOsStream<N>>;
  };
  terminal: Helpers<"terminal">;
}
/** For operations `describe()` names but this build does not type. Check every result and event before use. */
export interface AppOsDynamic {
  call(name: string, input?: unknown): Promise<unknown>;
  subscribe(name: string, input: unknown, handlers: UntypedHandlers): Promise<{ send(frame: unknown): void; close(): void }>;
}
export const APP_OS_HELPER_NAMESPACES = ["terminal"] as const;

export type UntypedHandlers = { onEvent?(event: unknown): void; onClose?(reason: string): void };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Only a standard name: a host's own error name can carry provider details into the app's console. */
const ERROR_KINDS = ["TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "AppOsError"];
function errorKind(error: unknown): string {
  return ERROR_KINDS.find((kind) => isRecord(error) && error.name === kind) ?? "Error";
}

function errorFrom(value: unknown): AppOsError {
  if (!isRecord(value)) return new AppOsError("unavailable");
  const code = APP_OS_ERROR_CODES.find((known) => known === value.code)
    ?? APP_OS_ERROR_CODES.find((known) => APP_OS_ERROR_MESSAGES[known] === value.message)
    ?? "unavailable";
  const scope = AppOsScopeSchema.safeParse(value.scope);
  return new AppOsError(code, scope.success ? scope.data : undefined);
}

function requireName(name: unknown): void {
  if (!isAppOsAppOperationName(name)) throw new AppOsError("invalid_request");
}

/** A JSON copy of the payload, so a host boundary never receives a value it cannot carry. */
function jsonCopy(value: unknown, maxBytes: number): unknown {
  let text: string | undefined;
  try { text = JSON.stringify(value); }
  catch (error: unknown) { console.warn("[app-os] payload rejected", errorKind(error)); }
  if (text === undefined) throw new AppOsError("invalid_request");
  if (appOsUtf8Bytes(text) > maxBytes) throw new AppOsError("too_large");
  return JSON.parse(text) as unknown;
}

/** What an event costs while it waits. One that is not JSON costs more than any limit. */
function heldCost(event: unknown): number {
  try { return appOsUtf8Bytes(JSON.stringify(event) ?? ""); }
  catch (error: unknown) { console.warn("[app-os] event rejected", errorKind(error)); return Infinity; }
}

/**
 * The app-facing API over a host transport. It checks only size and shape; the
 * gateway decides everything else. `MATRIX_APP_OS_SOURCE` is the same client
 * for page scripts, and both run one test table: change them together.
 */
export function createMatrixAppOs(transport: AppOsTransport): MatrixAppOs {
  async function describe(): Promise<AppOsDescription> {
    let reply: unknown;
    try { reply = await transport.describe(); }
    catch (error: unknown) { console.warn("[app-os] describe failed", errorKind(error)); }
    const entries: unknown[] = isRecord(reply) && Array.isArray(reply.operations) ? reply.operations.slice(0, APP_OS_DESCRIBED_OPERATIONS) : [];
    // A newer gateway can serve operations this host was not built with. Their calls pass through it unchanged.
    const names = [...entries.map((entry) => isRecord(entry) ? entry.name : undefined), ...Object.keys(APP_OS_OPERATIONS)];
    return {
      version: APP_OS_VERSION,
      operations: [...new Set(names.filter(isAppOsAppOperationName))].slice(0, APP_OS_DESCRIBED_OPERATIONS).map((name) => {
        const entry = entries.find((candidate) => isRecord(candidate) && candidate.name === name);
        const state: AppOsOperationState = APP_OS_OPERATION_STATES.find((known) => isRecord(entry) && entry.state === known) ?? "unavailable";
        return { name, state };
      }),
    };
  }

  async function call(name: string, input: unknown = {}): Promise<unknown> {
    requireName(name);
    const payload = jsonCopy(input, MAX_APP_OS_CALL_INPUT_BYTES);
    let reply: unknown;
    try { reply = await transport.call(name, payload); }
    catch (error: unknown) { throw errorFrom(error); }
    if (isRecord(reply) && reply.ok === true && reply.result !== undefined) return reply.result;
    throw errorFrom(isRecord(reply) ? reply.error : null);
  }

  async function subscribe(name: string, input: unknown, handlers?: UntypedHandlers): Promise<{ send(frame: unknown): void; close(): void }> {
    requireName(name);
    const payload = jsonCopy(input === undefined ? {} : input, MAX_APP_OS_SEND_BYTES);
    /** The app closed the stream, or heard that it closed. */
    let closed = false;
    /** The host ended the stream: nothing more comes or goes. */
    let ended: string | null = null;
    /** The host closed the stream, or was told to: it is told once at most. */
    let released = false;
    /** What the host said before the app had its stream, in order. Null once the app is caught up. */
    let held: (() => void)[] | null = [];
    let heldBytes = 0;
    let heldSnapshot = false;
    /** Whether one more event still fits. One snapshot has its own limit. */
    function fits(event: unknown): boolean {
      if (!held) return true;
      if (held.length >= APP_OS_OPENING_EVENTS) return false;
      const cost = heldCost(event);
      if (!heldSnapshot && isRecord(event) && event.type === "snapshot") {
        heldSnapshot = true;
        return cost <= MAX_APP_OS_SNAPSHOT_BYTES;
      }
      heldBytes += cost;
      return heldBytes <= MAX_APP_OS_STREAM_BUFFER_BYTES;
    }
    /** Ends the stream here and drops what waits. */
    function abandon(): void {
      ended = "unavailable";
      held = held && [];
    }
    function notify(method: "onEvent" | "onClose", value: unknown): void {
      const failed = (error: unknown) => console.warn("[app-os] app handler failed", errorKind(error));
      // Delivery does not wait for an async handler; its rejection is only logged.
      try { Promise.resolve((handlers?.[method] as ((value: unknown) => unknown) | undefined)?.call(handlers, value)).catch(failed); }
      catch (error: unknown) { failed(error); }
    }
    /** Nothing more is sent or delivered at once. The app hears of it after the transport let go. */
    function finish(reason: string, release?: () => Promise<void> | undefined): void {
      if (closed) return;
      closed = true;
      const tell = () => { notify("onClose", APP_OS_CLOSE_REASONS.find((known) => known === reason) ?? "unavailable"); };
      const released = release?.();
      if (released) void released.then(tell);
      else tell();
    }
    function deliver(step: () => void): void {
      if (held) held.push(step);
      else step();
    }
    let flooded = false;
    let stream: { send(frame: unknown): void; close(): void };
    try {
      stream = await transport.open(name, payload, {
        onEvent: (event) => {
          if (ended !== null) return;
          if (!fits(event)) { abandon(); flooded = true; return; }
          deliver(() => { if (!closed) notify("onEvent", event); });
        },
        onClose: (reason) => {
          released = true;
          if (ended !== null) return;
          ended = reason;
          deliver(() => { finish(reason); });
        },
      });
    } catch (error: unknown) { abandon(); throw errorFrom(error); }
    // One task later, not a number of promise turns: those differ between clients and realms.
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    // A source that finished is no failure: the app gets its stream, what it said, then the close.
    if (ended !== null && ended !== "ended") {
      const code = ended;
      abandon();
      void closeStream();
      throw errorFrom({ code });
    }
    setTimeout(() => {
      for (let step = held?.shift(); step; step = held?.shift()) step();
      held = null;
      if (flooded) finish("overflow", closeStream);
    }, 0);
    /** A promise only for an asynchronous close. It never rejects. */
    function closeStream(): Promise<void> | undefined {
      if (released) return undefined;
      released = true;
      const failed = (error: unknown) => { console.warn("[app-os] close failed", errorKind(error)); };
      try {
        const result = stream.close() as unknown;
        return isRecord(result) && typeof result.then === "function" ? Promise.resolve(result).then(() => undefined, failed) : undefined;
      } catch (error: unknown) { failed(error); return undefined; }
    }
    return Object.freeze({
      send(frame: unknown) {
        if (closed || ended !== null) throw new AppOsError("unavailable");
        const payload = jsonCopy(frame, MAX_APP_OS_SEND_BYTES);
        // A host may send over asynchronous IPC. Any failure, now or later, ends a stream that has not ended already.
        const failed = (error: unknown) => {
          console.warn("[app-os] send failed", errorKind(error));
          if (ended === null) finish("unavailable", closeStream);
        };
        try { Promise.resolve(stream.send(payload) as unknown).catch(failed); }
        catch (error: unknown) { failed(error); }
      },
      close() {
        // The transport first: an app may open a replacement from `onClose` while at the stream limit.
        finish("closed", closeStream);
      },
    });
  }

  const helpers: Record<string, unknown> = {};
  for (const [name, { kind }] of Object.entries(APP_OS_OPERATIONS)) {
    const path = name.split(".");
    if (!(APP_OS_HELPER_NAMESPACES as readonly string[]).includes(path[0]!)) continue;
    let target = helpers;
    for (const part of path.slice(0, -1)) target = (target[part] ??= {}) as Record<string, unknown>;
    target[path.at(-1)!] = kind === "call"
      ? (input?: unknown) => call(name, input)
      : (input: unknown, handlers: UntypedHandlers) => subscribe(name, input, handlers);
  }
  return { ...helpers, os: Object.freeze({ describe, call, subscribe, dynamic: Object.freeze({ call, subscribe }) }) } as unknown as MatrixAppOs;
}
