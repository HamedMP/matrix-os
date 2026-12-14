import { type ComputerId, SessionId, StreamItem } from "@mos/contracts";

import { ChatError } from "./port.ts";

type Reply =
  | { readonly id: number; readonly result: unknown }
  | { readonly id: number; readonly error: string }
  | { readonly stream: SessionId; readonly item: unknown }
  | { readonly restarted: true };

const field = (raw: unknown, key: string): unknown =>
  typeof raw === "object" && raw !== null && key in raw ? Reflect.get(raw, key) : undefined;

const parseReply = (raw: unknown): Reply | null => {
  const id = field(raw, "id");
  if (typeof id === "number" && Number.isSafeInteger(id)) {
    const error = field(field(raw, "error"), "message");
    if (typeof error === "string") return { id, error: error.slice(0, 512) };
    return { id, result: field(raw, "result") };
  }
  const method = field(raw, "method");
  if (method === "restarted") return { restarted: true };
  if (method !== "stream") return null;
  const params = field(raw, "params");
  const sessionId = SessionId.safeParse(field(params, "sessionId"));
  return sessionId.success ? { stream: sessionId.data, item: field(params, "item") } : null;
};

type Pending = { resolve: (value: unknown) => void; reject: (error: ChatError) => void; timer: number };

export type StreamListener = (sessionId: SessionId, item: StreamItem) => void;

export type Rpc = {
  readonly request: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
  readonly onStream: (listener: StreamListener) => () => void;
  readonly onRestart: (listener: () => void) => () => void;
};

const maxPending = 256;

export const createRpc = (port: Promise<MessagePort>, computerId: ComputerId): Rpc => {
  const pending = new Map<number, Pending>();
  const streams = new Set<StreamListener>();
  const restarts = new Set<() => void>();
  let next = 1;

  const settle = (id: number) => {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    window.clearTimeout(entry.timer);
    return entry;
  };

  const receive = (event: MessageEvent) => {
    const message = parseReply(event.data);
    if (!message) return;
    if ("id" in message) {
      const entry = settle(message.id);
      if (!entry) return;
      if ("error" in message) entry.reject(new ChatError("rejected", message.error));
      else entry.resolve(message.result);
      return;
    }
    if ("restarted" in message) {
      for (const listener of restarts) listener();
      return;
    }
    const item = StreamItem.safeParse(message.item);
    if (!item.success) return;
    for (const listener of streams) listener(message.stream, item.data);
  };

  const ready = port.then((resolved) => {
    resolved.addEventListener("message", receive);
    resolved.start();
    return resolved;
  });

  return {
    request: async (method, params, timeoutMs = 30_000) => {
      if (pending.size >= maxPending) throw new ChatError("rejected", "Too many chat requests at once.");
      const resolved = await ready;
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
          settle(id)?.reject(new ChatError("timeout", "The chat engine did not answer in time."));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        resolved.postMessage({ id, computerId, method, params }, []);
      });
    },
    onStream: (listener) => {
      streams.add(listener);
      return () => streams.delete(listener);
    },
    onRestart: (listener) => {
      restarts.add(listener);
      return () => restarts.delete(listener);
    },
  };
};
