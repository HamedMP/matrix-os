import type { BrowserAgentTabEvent } from "@matrix-os/contracts";
import type { BrowserAgentTabs } from "./agent-tabs.js";

const MAX_WATCHERS = 16;
const MAX_REPLAY = 32;
const MAX_PENDING_FRAMES = MAX_REPLAY + 8;
const HEARTBEAT_MS = 15_000;
const STALE_MS = 45_000;
const WATCH_LIFETIME_MS = 5 * 60_000;

interface Watcher {
  startedAt: number;
  lastTouched: number;
  send(frame: Uint8Array): void;
  close(): void;
}

export function createBrowserAgentTabFeed(tabs: BrowserAgentTabs, enabled: () => Promise<boolean>) {
  const watchers = new Map<number, Watcher>(); // Capped at admission, abort/cancel/TTL eviction.
  const encoder = new TextEncoder();
  const heartbeat = encoder.encode(": heartbeat\n\n");
  const frame = (event: BrowserAgentTabEvent) =>
    encoder.encode(`id: ${event.revision}\nevent: browser.tab\ndata: ${JSON.stringify(event)}\n\n`);
  const replay: BrowserAgentTabEvent[] = [];
  let nextWatcher = 0;
  let closed = false;
  let checking = false;

  const drain = () => {
    for (const watcher of watchers.values()) watcher.close();
  };
  const publish = (event: BrowserAgentTabEvent) => {
    if (replay.length === MAX_REPLAY) replay.shift();
    replay.push(event);
    const encoded = frame(event);
    for (const watcher of watchers.values()) watcher.send(encoded);
  };
  const unobserve = tabs.observe(publish);

  function sweep() {
    const now = Date.now();
    for (const watcher of watchers.values()) {
      if (now - watcher.lastTouched >= STALE_MS || now - watcher.startedAt >= WATCH_LIFETIME_MS) watcher.close();
    }
  }

  const timer = setInterval(() => {
    sweep();
    if (watchers.size === 0 || checking) return;
    checking = true;
    void enabled().then((on) => {
      if (!on) return drain();
      for (const watcher of watchers.values()) watcher.send(heartbeat);
    }).catch((error: unknown) => {
      console.warn("[agent-tabs] Watch gate unavailable", error instanceof Error ? error.name : "UnknownError");
      drain();
    }).finally(() => { checking = false; });
  }, HEARTBEAT_MS);
  timer.unref();

  function open(signal: AbortSignal, cursor?: number): ReadableStream<Uint8Array> | "busy" | "resync_required" {
    sweep();
    if (closed || signal.aborted || watchers.size >= MAX_WATCHERS) return "busy";
    const snapshot = tabs.list();
    const firstRetained = replay[0]?.revision ?? snapshot.revision + 1;
    if (cursor !== undefined && (cursor > snapshot.revision || cursor < firstRetained - 1)) return "resync_required";
    const initial = cursor === undefined
      ? snapshot.tabs.sort((left, right) => left.revision - right.revision)
      : replay.filter((event) => event.revision > cursor);
    const id = ++nextWatcher;
    let watcher: Watcher;
    let lastDesiredSize = MAX_PENDING_FRAMES;
    const forget = () => {
      signal.removeEventListener("abort", onAbort);
      return watchers.delete(id);
    };
    const onAbort = () => watcher.close();

    return new ReadableStream<Uint8Array>({
      start(controller) {
        watcher = {
          startedAt: Date.now(),
          lastTouched: Date.now(),
          send(encoded) {
            const before = controller.desiredSize ?? 0;
            if (before <= 0) {
              // Close at the last queued event. A reconnect can replay the rest.
              watcher.close();
              return;
            }
            try {
              controller.enqueue(encoded);
              const after = controller.desiredSize ?? 0;
              // A chunk that fulfilled a pending read did not grow the queue.
              if (before > lastDesiredSize || after === before) watcher.lastTouched = Date.now();
              lastDesiredSize = after;
            } catch (error) {
              console.warn("[agent-tabs] Watch enqueue failed", error instanceof Error ? error.name : "UnknownError");
              watcher.close();
            }
          },
          close() {
            if (!forget()) return;
            try {
              controller.close();
            } catch (error) {
              console.warn("[agent-tabs] Watch close failed", error instanceof Error ? error.name : "UnknownError");
            }
          },
        };
        watchers.set(id, watcher);
        signal.addEventListener("abort", onAbort, { once: true });
        for (const event of initial) watcher.send(frame(event));
        if (initial.length === 0) watcher.send(heartbeat);
      },
      pull(controller) {
        const available = controller.desiredSize ?? 0;
        // Streams may pull to fill unused queue capacity without a reader.
        if (available > lastDesiredSize) {
          watcher.lastTouched = Date.now();
          lastDesiredSize = available;
        }
      },
      cancel() {
        forget();
      },
    }, new CountQueuingStrategy({ highWaterMark: MAX_PENDING_FRAMES }));
  }

  return {
    open,
    close() {
      closed = true;
      clearInterval(timer);
      unobserve();
      drain();
      replay.length = 0;
    },
  };
}
