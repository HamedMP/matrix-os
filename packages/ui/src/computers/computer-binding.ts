import { createContext, useContext, useSyncExternalStore } from "react";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, type ChatDefaultsWriteTarget } from "@matrix-os/contracts";

/**
 * One authenticated binding to the selected computer, shared by Settings and Chat (spec 2798 §3.5/§3.6,
 * requests/ws15-ws5-computer-binding.md). The host (Electron main/renderer, Web) produces it; features only consume it.
 * Invalidation (owner switch, removal, lost connection, reconnect, new selection) aborts `signal` and bumps `generation`.
 */
export interface ComputerBinding {
  readonly computerId: string;
  readonly kind: "hosted" | "local-node";
  /** Sent as `x-matrix-expected-target` on writes and opted-in reads. */
  readonly target: ChatDefaultsWriteTarget;
  readonly generation: number;
  readonly signal: AbortSignal;
  /** Revalidate the physical target after decoding a result, when the host supports it. */
  verifyTarget?(signal?: AbortSignal): Promise<void>;
  request(path: string, init?: ComputerRequestInit): Promise<Response>;
}

export interface ComputerRequestInit {
  method?: ComputerRequestMethod;
  /** Include this binding's target on a read whose producer requires it. */
  expectedTarget?: true;
  /** Opt in to the canonical Chat response format for an owner-targeted read. */
  canonicalChatRead?: true;
  /** JSON-encoded by the binding. Callers cannot pass headers: authority comes from the host only. */
  body?: unknown;
  /** Per-call cancellation (view unmount), combined with the binding's own signal. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type ComputerRequestMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ComputerBindingState =
  | { status: "bound"; binding: ComputerBinding }
  | { status: "connecting"; computerId: string }
  | { status: "unbound"; computerId: string; reason: "local_terminal_only" | "offline" | "removed" | "version_skew" | "signed_out" };

/** Implemented once per host. Snapshots must be stable between changes (useSyncExternalStore). */
export interface ComputerBindingSource {
  current(): ComputerBindingState;
  subscribe(listener: () => void): () => void;
}

/** The host side of a request: adds this computer's authentication and performs it (fetch, or IPC to Electron main). */
export type ComputerTransport = (path: string, init: {
  method: ComputerRequestMethod;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}) => Promise<Response>;

export const COMPUTER_REQUEST_DEFAULT_TIMEOUT_MS = 30_000;
const COMPUTER_REQUEST_MAX_TIMEOUT_MS = 10 * 60_000;
const METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const WRITES: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SAFE_PATH = /^\/(?!\/)[\x21-\x7e]{0,2047}$/;

function assertRelativePath(path: string): void {
  if (!SAFE_PATH.test(path)) throw new TypeError("Computer requests take a same-origin path");
  const pathname = path.split(/[?#]/, 1)[0]!;
  for (const segment of pathname.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch (error: unknown) {
      if (error instanceof URIError) throw new TypeError("Computer requests take a same-origin path");
      throw error;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
      throw new TypeError("Computer requests take a same-origin path");
    }
  }
}

function abortError(): DOMException {
  return new DOMException("The computer binding was invalidated", "AbortError");
}

/**
 * One signal that aborts with any input or after `timeoutMs`. Listeners are removed when it aborts, and it always
 * aborts by the timeout, so long-lived binding signals never accumulate listeners.
 */
function combinedSignal(signals: Array<AbortSignal | undefined>, timeoutMs: number): AbortSignal {
  const controller = new AbortController();
  const inputs = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  const abort = () => controller.abort(abortError());
  const timer = setTimeout(abort, timeoutMs);
  controller.signal.addEventListener("abort", () => {
    clearTimeout(timer);
    for (const signal of inputs) signal.removeEventListener("abort", abort);
  }, { once: true });
  for (const signal of inputs) {
    if (signal.aborted) { abort(); break; }
    signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

/** Builds `ComputerBinding.request` with a checked path, JSON body, binding-owned target and cancellation. */
export function createBindingRequest({ target, signal, transport }: {
  target: ChatDefaultsWriteTarget;
  signal: AbortSignal;
  transport: ComputerTransport;
}): ComputerBinding["request"] {
  const targetHeader = encodeChatExpectedTargetHeader(target);
  return async (path, init = {}) => {
    assertRelativePath(path);
    const method = init.method ?? "GET";
    if (!METHODS.has(method)) throw new TypeError("Unsupported computer request method");
    if (signal.aborted || init.signal?.aborted) throw abortError();
    const timeoutMs = Math.min(Math.max(1, init.timeoutMs ?? COMPUTER_REQUEST_DEFAULT_TIMEOUT_MS), COMPUTER_REQUEST_MAX_TIMEOUT_MS);
    const headers: Record<string, string> = { accept: "application/json" };
    if (WRITES.has(method) || init.expectedTarget === true) headers[CHAT_EXPECTED_TARGET_HEADER] = targetHeader;
    if (method === "GET" && init.expectedTarget && init.canonicalChatRead) {
      headers["x-matrix-chat-metadata"] = "1";
      headers["x-matrix-chat-import-source"] = "1";
    }
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    return transport(path, { method, headers, body, signal: combinedSignal([signal, init.signal], timeoutMs) });
  };
}

export function computerBindingKey(binding: ComputerBinding): string {
  const { ownerId, machineId, runtimeSlot } = binding.target;
  return [binding.computerId, ownerId, machineId, runtimeSlot, String(binding.generation)].join("\u0000");
}

export interface ComputerClientRegistry {
  /** The feature's client for this binding, created once; a new binding or generation gets a new client. */
  client<T>(binding: ComputerBinding, feature: string, create: (binding: ComputerBinding) => T): T;
  size(): number;
}

/** Clients per binding with LRU eviction; an invalidated binding's clients are dropped when its signal aborts. */
export function createComputerClientRegistry({ maxBindings = 8 }: { maxBindings?: number } = {}): ComputerClientRegistry {
  const entries = new Map<string, Map<string, unknown>>();
  return {
    client<T>(binding: ComputerBinding, feature: string, create: (binding: ComputerBinding) => T): T {
      const key = computerBindingKey(binding);
      let clients = entries.get(key);
      if (clients && binding.signal.aborted) {
        entries.delete(key);
        clients = undefined;
      }
      if (clients) {
        entries.delete(key);
        entries.set(key, clients);
      } else {
        clients = new Map();
        entries.set(key, clients);
        if (!binding.signal.aborted) binding.signal.addEventListener("abort", () => entries.delete(key), { once: true });
        while (entries.size > maxBindings) entries.delete(entries.keys().next().value as string);
      }
      if (!clients.has(feature)) clients.set(feature, create(binding));
      return clients.get(feature) as T;
    },
    size: () => entries.size,
  };
}

export interface ComputerBindingStore extends ComputerBindingSource {
  set(state: ComputerBindingState): void;
  readonly registry: ComputerClientRegistry;
}

/** A simple host source: the producer calls `set` on every binding change. */
export function createComputerBindingStore(initial: ComputerBindingState, registry = createComputerClientRegistry()): ComputerBindingStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next) {
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    registry,
  };
}

export const ComputerBindingContext = createContext<ComputerBindingStore | null>(null);

const SIGNED_OUT: ComputerBindingState = { status: "unbound", computerId: "", reason: "signed_out" };
const noSubscription = () => () => undefined;
const signedOut = () => SIGNED_OUT;

/** The selected computer's binding state; without a host source it fails closed as signed out. */
export function useComputerBinding(): ComputerBindingState {
  const store = useContext(ComputerBindingContext);
  return useSyncExternalStore(store?.subscribe ?? noSubscription, store?.current ?? signedOut, store?.current ?? signedOut);
}

/** The feature's client for the bound computer, or null while connecting or unbound. */
export function useComputerClient<T>(feature: string, create: (binding: ComputerBinding) => T): T | null {
  const store = useContext(ComputerBindingContext);
  const state = useComputerBinding();
  if (!store || state.status !== "bound") return null;
  return store.registry.client(state.binding, feature, create);
}
