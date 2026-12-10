import { afterEach, expect, it, vi } from "vitest";
import { subscribeWithResume, type StreamHandlers } from "@matrix-os/client";
import { sseConnector } from "../../packages/client/src/stream-sse.js";

afterEach(() => { vi.useRealTimers(); });

it("backs off repeated HTTP 429s even when each cursorless snapshot refresh succeeds", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => new Response(null, { status: 429 }));
  const resync = vi.fn(async () => undefined);
  const subscription = subscribeWithResume({
    connect: sseConnector({ baseUrl: "https://fixture.invalid", operation: "themes.events", auth: { kind: "session" }, fetch: fetcher }),
    onEvent: vi.fn(), resync,
  });
  try {
    let calls = 1;
    for (const delay of [250, 500, 1000, 2000, 4000, 8000, 10000, 10000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetcher).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(resync).toHaveBeenCalledTimes(calls);
      expect(fetcher).toHaveBeenCalledTimes(++calls);
    }
    subscription.close();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetcher).toHaveBeenCalledTimes(calls);
  } finally { subscription.close(); }
});

it("retains the retry delay across short-lived 200 responses and resets it after a stable connection", async () => {
  vi.useFakeTimers();
  let wire: StreamHandlers<unknown>;
  const connect = vi.fn((_after, handlers: StreamHandlers<unknown>) => {
    wire = handlers;
    wire.onOpen();
    return { close() {} };
  });
  const subscription = subscribeWithResume({ connect, after: "e1.1", onEvent: vi.fn(), resync: vi.fn() });
  try {
    wire!.onClose();
    await vi.advanceTimersByTimeAsync(250);
    expect(connect).toHaveBeenCalledTimes(2);
    wire!.onClose();
    await vi.advanceTimersByTimeAsync(499);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(10_000);
    wire!.onClose();
    await vi.advanceTimersByTimeAsync(249);
    expect(connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(4);
  } finally { subscription.close(); }
});
