import { describe, expect, it } from "vitest";
import { BrainLiveStream, type BrainConnection } from "../../../packages/ui/src/brain/brain-stream";
import type { BrainStreamHandlers } from "../../../packages/ui/src/brain/brain-client";

const at = "2026-12-08T00:00:00.000Z";

/** A fake clock and timer queue driving the stream exactly like the store does. */
function harness() {
  let now = 0;
  const timers: Array<{ due: number; run: () => void; id: number }> = [];
  let nextId = 1;
  let handlers: BrainStreamHandlers | null = null;
  let connection: BrainConnection = "connecting";
  const stream = new BrainLiveStream({
    client: { events: { subscribe: (_after, next) => { handlers = next; return () => { handlers = null; }; } } },
    now: () => now,
    setTimer: (run, ms) => { const id = nextId++; timers.push({ due: now + ms, run, id }); return id; },
    clearTimer: (id) => { const index = timers.findIndex((timer) => timer.id === id); if (index !== -1) timers.splice(index, 1); },
    connection: () => connection,
    onConnection: (next) => { connection = next; },
    onEvent: () => undefined,
    onResync: () => undefined,
  });
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      timers.sort((a, b) => a.due - b.due);
      const next = timers[0];
      if (!next || next.due > target) break;
      timers.shift();
      now = next.due;
      next.run();
    }
    now = target;
  };
  return { stream, advance, handlers: () => handlers!, state: () => connection };
}

describe("Brain stream coyote timing (measured from the next heartbeat's due time)", () => {
  it("a quiet healthy stream with a heartbeat every 15 s never shows reconnecting or offline", () => {
    const h = harness();
    h.stream.connect();
    h.handlers().onOpen?.();
    for (let i = 0; i < 20; i++) {
      h.advance(15_000);
      h.handlers().onHeartbeat(at);
      expect(h.state()).toBe("live");
    }
    h.stream.dispose();
  });

  it("a missed heartbeat shows reconnecting at due + 800 ms and offline at due + 5 s", () => {
    const h = harness();
    h.stream.connect();
    h.handlers().onOpen?.();
    h.advance(15_000 + 700);
    expect(h.state()).toBe("live");
    h.advance(300);
    expect(h.state()).toBe("reconnecting");
    h.advance(3_700);
    expect(h.state()).toBe("reconnecting");
    h.advance(500);
    expect(h.state()).toBe("offline");
    h.stream.dispose();
  });

  it("any frame (an event) moves the due time like a heartbeat does", () => {
    const h = harness();
    h.stream.connect();
    h.handlers().onOpen?.();
    h.advance(14_000);
    h.handlers().onEvent({ type: "brain.paused", seq: "7", at, payload: { paused: true, revision: 2 } });
    h.advance(15_500);
    expect(h.state()).toBe("live");
    h.stream.dispose();
  });

  it("a closed or errored stream starts both timers at once", () => {
    const h = harness();
    h.stream.connect();
    h.handlers().onOpen?.();
    h.advance(2_000);
    h.handlers().onError();
    h.advance(799);
    expect(h.state()).toBe("live");
    h.advance(1);
    expect(h.state()).toBe("reconnecting");
    h.advance(4_200);
    expect(h.state()).toBe("offline");
    h.stream.dispose();
  });
});
