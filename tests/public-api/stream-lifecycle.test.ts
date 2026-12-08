import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStreamReplayLog } from "@matrix-os/contracts/public-api";
import { clearStreamSources, MAX_STREAMS_PER_CALLER, mountPublicStreams, registerStreamSource } from "../../packages/gateway/src/public-api/streams";

const path = "/stream/themes.events";

function streamWorld(cleanup: () => void | Promise<void> = () => undefined) {
  const app = new Hono();
  const log = createStreamReplayLog<{ kind: "active" }>({ epoch: "live" });
  const listeners = new Set<(frame: ReturnType<typeof log.append>) => void>();
  const streams = mountPublicStreams(app, {
    guards: [(_c, next) => next(), (_c, next) => next()],
    callerOf: () => ({ kind: "owner", principal: { userId: "owner", source: "dev-default" } }),
    auditTokenCall: vi.fn(),
    heartbeatMs: 10,
  });
  registerStreamSource("themes.events", {
    log: () => log,
    subscribe: (_principal, listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); return cleanup(); };
    },
  });
  return { app, log, streams, listeners, publish() {
    const frame = log.append({ kind: "active" });
    for (const listener of listeners) listener(frame);
  } };
}

afterEach(() => {
  clearStreamSources();
  vi.useRealTimers();
});

describe("public SSE subscriber lifecycle", () => {
  it("disconnects a reader whose live event queue overflows and serves its missed events on resume", async () => {
    const { app, log, publish, streams, listeners } = streamWorld();
    try {
      const cursor = log.head();
      const slow = await app.request(path);
      for (let i = 0; i < 1_000; i++) publish();
      await vi.waitFor(() => expect(listeners.size).toBe(0));
      expect(await slow.text()).not.toContain("event: event");

      // Replay itself may exceed the live queue cap. A reader making progress can drain it.
      const resumed = await app.request(`${path}?after=${cursor}`);
      const reader = resumed.body!.getReader();
      const decoder = new TextDecoder();
      const ids: string[] = [];
      while (ids.length < 1_000) {
        const { done, value } = await reader.read();
        expect(done).toBe(false);
        for (const match of decoder.decode(value).matchAll(/^id: (.+)$/gm)) ids.push(match[1]!);
      }
      expect(ids).toEqual(Array.from({ length: 1_000 }, (_, i) => `live.${i + 1}`));
      await reader.cancel();
    } finally {
      await streams.closeAll();
    }
  });

  it("sweeps stalled readers, frees capacity, and completes teardown before shutdown returns", async () => {
    vi.useFakeTimers();
    const { app, streams, listeners } = streamWorld();
    try {
      for (let i = 0; i < MAX_STREAMS_PER_CALLER; i++) expect((await app.request(path)).status).toBe(200);
      expect((await app.request(path)).status).toBe(429);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(listeners.size).toBe(0);
      const replacement = await app.request(path);
      expect(replacement.status).toBe(200);

      const closing = streams.closeAll();
      expect(closing).toBeInstanceOf(Promise);
      await closing;
      expect(streams.openCount()).toBe(0);
      expect(listeners.size).toBe(0);
      expect(await replacement.text()).toEqual(expect.any(String));
      expect((await app.request(path)).status).toBe(503);
    } finally {
      await streams.closeAll();
    }
  });

  it("keeps a reader alive on heartbeats and awaits asynchronous source cleanup on shutdown", async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<void>();
    const cleanup = vi.fn(() => pending.promise);
    const { app, streams } = streamWorld(cleanup);
    try {
      const response = await app.request(path);
      const reader = response.body!.getReader();
      const received: string[] = [];
      const reading = (async () => {
        const decoder = new TextDecoder();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          received.push(decoder.decode(chunk.value));
        }
      })();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(streams.openCount()).toBe(1);
      expect(received.length).toBeGreaterThan(1);
      expect(received[0]).toContain("event: cursor\nid: live.0");
      expect(received.slice(1).every((frame) => frame.startsWith("event: heartbeat"))).toBe(true);

      const closed = vi.fn();
      const closing = streams.closeAll().then(closed);
      await reading;
      expect(cleanup).toHaveBeenCalledOnce();
      expect(closed).not.toHaveBeenCalled();
      pending.resolve();
      await closing;
      expect(streams.openCount()).toBe(0);
    } finally {
      pending.resolve();
      await streams.closeAll();
    }
  });
});
