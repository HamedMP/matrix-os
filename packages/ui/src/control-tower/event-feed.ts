import { FactoryLiveEventSchema } from "@matrix-os/contracts/factory/client";
import type { ControlTowerEvent } from "./client.js";

export interface ControlTowerEventFeedOptions {
  url: string;
  fetch: typeof globalThis.fetch;
  /** Backoff after a dropped stream; doubles up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
}

/** A stream is reopened after this long even when healthy, so no request is unbounded. */
const STREAM_MAX_MS = 5 * 60_000;
const MAX_LISTENERS = 32;
const MAX_FRAME_BYTES = 16 * 1024;
const MAX_BUFFER_BYTES = 64 * 1024;
/** One blank line ends an SSE frame. */
const FRAME_BOUNDARY = /\r?\n\r?\n/;
const unsubscribeNothing = (): void => undefined;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Parses one SSE frame's `data:` lines into a live event; anything malformed is dropped. */
export function parseControlTowerEventFrame(frame: string): ControlTowerEvent | null {
  if (frame.length > MAX_FRAME_BYTES) return null;
  const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
  if (!data) return null;
  try {
    const parsed = FactoryLiveEventSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The coordinator's live event stream (`/api/factory/events`, SSE) read through
 * the surface's own fetch, so Electron Desktop's injected credential and the
 * shell's session cookie both apply. Signals only: listeners refetch. After any
 * (re)connect listeners get `resync`, since signals may have been missed.
 */
export function createControlTowerEventFeed(options: ControlTowerEventFeedOptions) {
  const listeners = new Set<(event: ControlTowerEvent) => void>();
  const baseRetry = options.retryMs ?? 2_000;
  const maxRetry = options.maxRetryMs ?? 30_000;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  function emit(event: ControlTowerEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (error: unknown) {
        console.warn("[control-tower] event listener failed:", errorName(error));
      }
    }
  }

  async function readStream(signal: AbortSignal): Promise<boolean> {
    const response = await options.fetch(options.url, {
      headers: { accept: "text/event-stream" }, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(STREAM_MAX_MS)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch((error: unknown) => console.warn("[control-tower] stream cancel failed:", errorName(error)));
      return false;
    }
    emit({ type: "resync" });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_BUFFER_BYTES) {
        await reader.cancel();
        return false;
      }
      for (let boundary = FRAME_BOUNDARY.exec(buffer); boundary; boundary = FRAME_BOUNDARY.exec(buffer)) {
        const event = parseControlTowerEventFrame(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (event) emit(event);
      }
    }
  }

  function start(delayMs = 0): void {
    if (listeners.size === 0 || controller) return;
    const current = new AbortController();
    controller = current;
    const run = async () => {
      retryTimer = null;
      let healthy = false;
      try {
        healthy = await readStream(current.signal);
      } catch (error: unknown) {
        if (!current.signal.aborted) console.warn("[control-tower] event stream dropped:", errorName(error));
      }
      if (controller !== current) return;
      controller = null;
      if (listeners.size > 0) start(healthy ? baseRetry : Math.min(maxRetry, Math.max(baseRetry, delayMs * 2)));
    };
    if (delayMs > 0) retryTimer = setTimeout(() => void run(), delayMs);
    else void run();
  }

  function stop(): void {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    controller?.abort();
    controller = null;
  }

  return {
    subscribe(listener: (event: ControlTowerEvent) => void): () => void {
      if (listeners.size >= MAX_LISTENERS) {
        console.warn("[control-tower] too many event listeners; this one gets no live updates");
        return unsubscribeNothing;
      }
      listeners.add(listener);
      start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    /** For shutdown and tests. */
    close(): void {
      listeners.clear();
      stop();
    },
  };
}
