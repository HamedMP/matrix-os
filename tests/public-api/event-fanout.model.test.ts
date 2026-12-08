import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { sseConnector, subscribeWithResume, type StreamHandlers, type Subscription } from "@matrix-os/client";
import {
  createStreamReplayLog, STREAM_REPLAY_MAX_AGE_MS,
  type StreamCursor, type StreamFrame,
} from "@matrix-os/contracts/public-api";

const SLOT = [0, 1] as const;
type Slot = (typeof SLOT)[number];
type Frame = StreamFrame<string>;

type Step =
  | { kind: "append"; writer: string }
  | { kind: "restart" | "age" }
  | { kind: "deliver" | "lose" | "duplicate" | "drop" | "retry" | "snapshot" | "late"; slot: Slot };

type Position = { epoch: number; through: number; cursor: StreamCursor };
type Entry = { event: string; at: number; position: Position };
type Snapshot = { position: Position; events: string[]; resolve(cursor: StreamCursor): void };
type Socket = { after: StreamCursor | undefined; handlers: StreamHandlers<string>; frames: Frame[] };
type Surface = {
  shown: string[];
  last: Position;
  wire: Socket | null;
  retired: Socket | null;
  pendingSnapshot: Snapshot | null;
  retry: (() => void) | null;
  subscription: Subscription | null;
  resyncs: number;
};

function nextPosition(epoch: number, through: number, seq: number): Position {
  return { epoch, through, cursor: `e${epoch}.${seq}` };
}

function fanOut(window: number) {
  // The domain commits in this order. A snapshot projects that history and its
  // watermark together. The replay log itself is in-memory and resets on restart.
  const history: Entry[] = [];
  let now = 0;
  let start = 0;
  let head = nextPosition(1, 0, 0);
  const newLog = () => createStreamReplayLog<string>({
    epoch: `e${head.epoch}`, maxEvents: window, now: () => now,
  });
  let log = newLog();

  function connectSurface(): Surface {
    const surface: Surface = {
      shown: [],
      last: head,
      wire: null,
      retired: null,
      pendingSnapshot: null,
      retry: null,
      subscription: null,
      resyncs: 0,
    };
    surface.subscription = subscribeWithResume<string>({
      after: log.head(),
      timers: {
        setTimeout(handler) { surface.retry = handler; return handler; },
        clearTimeout() { surface.retry = null; },
      },
      connect(after, handlers) {
        const replay = log.since(after);
        const wire: Socket = {
          after, handlers,
          frames: replay.kind === "events" ? replay.frames : [{ type: "resync_required" }],
        };
        surface.wire = wire;
        handlers.onOpen();
        return {
          close() {
            surface.retired = wire;
            surface.wire = null;
          },
        };
      },
      onEvent(event) { surface.shown.push(event); },
      resync() {
        surface.resyncs += 1;
        return new Promise<StreamCursor>((resolve) => {
          surface.pendingSnapshot = { position: head, events: history.map(({ event }) => event), resolve };
        });
      },
    });
    checkReplay(surface, surface.wire);
    return surface;
  }

  // Compare the actual replay payload to the history suffix by event identity.
  // Expiry and capacity decide whether that whole suffix is still available.
  function checkReplay(surface: Surface, wire: Socket | null) {
    if (!wire) throw new Error("expected an open stream");
    expect(wire.after).toBe(surface.last.cursor);
    const needed = history.slice(surface.last.through);
    const held = history.slice(start).slice(-window)
      .filter(({ at }) => at >= now - STREAM_REPLAY_MAX_AGE_MS);
    if (surface.last.epoch !== head.epoch || needed.length > held.length) {
      expect(wire.frames).toEqual([{ type: "resync_required" }]);
    } else {
      expect(wire.frames.map((frame) => frame.type === "event" && frame.event))
        .toEqual(needed.map(({ event }) => event));
    }
  }

  const surfaces = SLOT.map(() => connectSurface());

  function drop(surface: Surface) {
    const wire = surface.wire;
    if (!wire) return;
    surface.wire = null;
    wire.handlers.onClose();
  }

  function deliver(surface: Surface) {
    const wire = surface.wire;
    const frame = wire?.frames.shift();
    if (!wire || !frame) return;
    const entry = frame.type === "event" ? history.find(({ event }) => frame.event === event) : undefined;
    const before = surface.last;
    const resyncs = surface.resyncs;
    const shown = surface.shown.length;
    wire.handlers.onFrame(frame);

    if (frame.type === "event" && !entry) throw new Error("stream delivered an unknown event");
    if (entry?.position.epoch === before.epoch && entry.position.through <= before.through) {
      expect(surface.shown).toHaveLength(shown);
      expect(surface.resyncs).toBe(resyncs);
    } else if (entry?.position.epoch === before.epoch && entry.position.through === before.through + 1) {
      surface.last = entry.position;
      expect(surface.shown).toHaveLength(shown + 1);
      expect(surface.resyncs).toBe(resyncs);
    } else {
      expect(surface.shown, "a frame crossed a gap before snapshot resync").toHaveLength(shown);
      expect(surface.resyncs, "the gap must start one snapshot fetch").toBe(resyncs + 1);
      expect(surface.wire, "resync must close the old stream").toBeNull();
    }
  }

  async function step(action: Step) {
    switch (action.kind) {
      case "append": {
        const event = `${action.writer}/${history.length + 1}`;
        const frame = log.append(event);
        head = nextPosition(head.epoch, history.length + 1, history.length - start + 1);
        history.push({ event, position: head, at: now });
        expect(frame).toEqual({ type: "event", event, seq: history.length - start, cursor: head.cursor });
        for (const { wire } of surfaces) wire?.frames.push(frame);
        break;
      }
      case "age":
        now += STREAM_REPLAY_MAX_AGE_MS + 1;
        break;
      case "restart":
        for (const surface of surfaces) drop(surface);
        start = history.length;
        head = nextPosition(head.epoch + 1, start, 0);
        log = newLog();
        break;
      default: {
        const surface = surfaces[action.slot]!;
        const { wire, retired, pendingSnapshot, retry } = surface;
        switch (action.kind) {
          case "deliver":
            deliver(surface);
            break;
          case "lose":
            wire?.frames.shift();
            break;
          case "duplicate": {
            const frame = wire?.frames[0];
            if (wire && frame) wire.frames.unshift(frame);
            break;
          }
          case "drop":
            drop(surface);
            break;
          case "retry":
            if (retry) {
              surface.retry = null;
              retry();
              checkReplay(surface, surface.wire);
            }
            break;
          case "snapshot":
            if (pendingSnapshot) {
              surface.pendingSnapshot = null;
              surface.shown = pendingSnapshot.events.slice();
              surface.last = pendingSnapshot.position;
              pendingSnapshot.resolve(surface.last.cursor);
              await Promise.resolve();
              checkReplay(surface, surface.wire);
            }
            break;
          case "late": {
            if (!retired) break;
            const frame = retired.frames.shift();
            if (frame) retired.handlers.onFrame(frame);
            else retired.handlers.onClose();
            break;
          }
        }
      }
    }

    expect(log.head()).toBe(head.cursor);
    for (const surface of surfaces) {
      const shown = surface.shown;
      expect(shown).toEqual(history.slice(0, surface.last.through).map(({ event }) => event));
      expect(new Set(shown).size).toBe(shown.length);
      expect(surface.subscription?.cursor()).toBe(surface.last.cursor);
      expect([surface.wire, surface.pendingSnapshot, surface.retry].filter(Boolean)).toHaveLength(1);
    }
    const a = surfaces[0]!.shown;
    const b = surfaces[1]!.shown;
    const shared = Math.min(a.length, b.length);
    expect(a.slice(0, shared)).toEqual(b.slice(0, shared));
  }

  async function recover() {
    // An isolated loss can leave no later frame to reveal it. SSE expires its
    // connection and retries from the cursor even when the stream goes quiet.
    for (const slot of SLOT) {
      const surface = surfaces[slot]!;
      for (let attempts = 0; attempts < 4; attempts += 1) {
        await step({ kind: "snapshot", slot });
        await step({ kind: "retry", slot });
        while (surface.wire?.frames.length) await step({ kind: "deliver", slot });
        if (surface.last.cursor === head.cursor && surface.wire) break;
        if (surface.wire) await step({ kind: "drop", slot });
      }
      expect(surface.wire).not.toBeNull();
      expect(surface.last.cursor).toBe(head.cursor);
      expect(surface.shown).toEqual(history.map(({ event }) => event));
    }
  }

  return {
    step, recover, surfaces,
    close() { for (const surface of surfaces) surface.subscription?.close(); },
  };
}

const subscriberStep: fc.Arbitrary<Step> = fc.record({
  kind: fc.constantFrom("deliver", "deliver", "lose", "duplicate", "drop", "retry", "snapshot", "late"),
  slot: fc.constantFrom(...SLOT),
});
const steps = fc.array(fc.oneof(
  { weight: 5, arbitrary: subscriberStep },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("append" as const), writer: fc.constantFrom("terminal", "chat") }) },
  { weight: 1, arbitrary: fc.constantFrom<Step>({ kind: "age" }, { kind: "restart" }) },
), { maxLength: 80, size: "large" });

async function play(actions: readonly Step[], window = 3) {
  const world = fanOut(window);
  try {
    for (const action of actions) await world.step(action);
    await world.recover();
    return world.surfaces.map(({ resyncs }) => resyncs);
  } finally {
    world.close();
  }
}

describe("S5 event fan-out", () => {
  it("keeps both subscribers on prefixes of the same order across transport faults", async () => {
    await fc.assert(fc.asyncProperty(steps, fc.integer({ min: 1, max: 4 }), async (actions, window) => {
      await play(actions, window);
    }), { seed: 2773, numRuns: 200 });
  });

  it("refetches before delivering past a lost frame while the other subscriber stays live", async () => {
    await expect(play([
      { kind: "append", writer: "terminal" },
      { kind: "append", writer: "chat" },
      { kind: "duplicate", slot: 0 },
      { kind: "deliver", slot: 0 },
      { kind: "deliver", slot: 0 },
      { kind: "deliver", slot: 0 },
      { kind: "append", writer: "terminal" },
      { kind: "lose", slot: 1 },
      { kind: "deliver", slot: 1 },
      { kind: "append", writer: "chat" },
      { kind: "late", slot: 1 },
    ])).resolves.toEqual([0, 1]);
  });

  it.each([
    { boundary: "the oldest retained event", steps: [], window: 1, expected: [0, 0] },
    { boundary: "a capacity-evicted event", steps: [{ kind: "append", writer: "terminal" }], window: 1, expected: [1, 1] },
    { boundary: "an expired replay window", steps: [{ kind: "age" }], window: 1, expected: [1, 1] },
    { boundary: "a restarted producer", steps: [{ kind: "restart" }, { kind: "append", writer: "chat" }], window: 2, expected: [1, 1] },
  ] satisfies { boundary: string; steps: Step[]; window: number; expected: number[] }[])(
    "recovers from each subscriber's cursor at $boundary",
    async ({ steps: changes, window, expected }) => {
      await expect(play([
        { kind: "append", writer: "terminal" },
        { kind: "deliver", slot: 0 },
        { kind: "deliver", slot: 1 },
        { kind: "drop", slot: 0 },
        { kind: "drop", slot: 1 },
        { kind: "append", writer: "chat" },
        ...changes,
      ], window)).resolves.toEqual(expected);
    },
  );

  it("recovers a lost final frame on reconnect without waiting for another append", async () => {
    await expect(play([
      { kind: "append", writer: "terminal" },
      { kind: "deliver", slot: 0 },
      { kind: "lose", slot: 1 },
    ])).resolves.toEqual([0, 0]);
  });

  it("resyncs when the SSE parser skips an unreadable block in a chunk", async () => {
    const log = createStreamReplayLog<string>({ epoch: "e1" });
    const after = log.head();
    const events = ["first", "missing", "third"];
    for (const event of events) log.append(event);
    const shown = SLOT.map(() => [] as string[]);
    const delivered = SLOT.map(() => [] as string[]);
    const resynced = SLOT.map(() => false);
    const requested = SLOT.map(() => [] as (string | undefined)[]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const subscriptions = SLOT.map((slot) => subscribeWithResume({
      after,
      timers: { setTimeout: (handler) => handler, clearTimeout: vi.fn() },
      connect: sseConnector<string>({
        baseUrl: "https://computer.test",
        operation: "themes.events",
        auth: { kind: "session" },
        async fetch(url) {
          const cursor = new URL(String(url)).searchParams.get("after") ?? undefined;
          requested[slot]!.push(cursor);
          const replay = log.since(cursor);
          const frames = replay.kind === "events" ? replay.frames : [{ type: "resync_required" }];
          const body = frames.map((frame, index) =>
            `data: ${slot === 1 && index === 1 ? "{" : JSON.stringify(frame)}\n\n`).join("");
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
      }),
      onEvent(event) {
        delivered[slot]!.push(event);
        shown[slot]!.push(event);
      },
      async resync() {
        resynced[slot] = true;
        shown[slot] = events.slice();
        return log.head();
      },
    }));
    try {
      await vi.waitFor(() => expect(requested).toEqual([[after], [after, log.head()]]));
      expect(delivered).toEqual([events, ["first"]]);
      expect(resynced).toEqual([false, true]);
      expect(shown).toEqual([events, events]);
      expect(warn).toHaveBeenCalledWith("[matrix-client] stream frame unreadable");
    } finally {
      for (const subscription of subscriptions) subscription.close();
      warn.mockRestore();
    }
  });
});
