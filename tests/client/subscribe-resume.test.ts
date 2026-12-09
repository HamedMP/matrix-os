import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { subscribeWithResume, type StreamHandlers } from "@matrix-os/client";
import { createStreamReplayLog, type StreamCursor, type StreamReplayLog } from "@matrix-os/contracts/public-api";

/** A manual clock so the model controls every retry. */
function manualTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeout: (handler: () => void) => { const id = next++; pending.set(id, handler); return id; },
    clearTimeout: (id: unknown) => { pending.delete(id as number); },
    flush() { for (let i = 0; i < 50 && pending.size > 0; i++) { const [id, fn] = pending.entries().next().value!; pending.delete(id); fn(); } },
  };
}

/** The real replay log behind a fake socket. Live sockets get each append; a dropped one closes. */
function world(maxEvents: number) {
  let epochCount = 0;
  let log: StreamReplayLog<number>;
  let truth: number[] = [];
  let value = 0;
  const sockets = new Set<StreamHandlers<number>>();
  const restart = () => { epochCount += 1; log = createStreamReplayLog<number>({ epoch: `e${epochCount}`, maxEvents }); truth = []; };
  restart();
  return {
    get log() { return log; },
    get truth() { return truth; },
    sockets,
    append() {
      value += 1;
      truth.push(value);
      const frame = log.append(value);
      for (const socket of sockets) socket.onFrame(frame);
    },
    connect(after: StreamCursor | undefined, handlers: StreamHandlers<number>) {
      const replay = log.since(after);
      sockets.add(handlers);
      handlers.onOpen();
      if (replay.kind === "resync_required") handlers.onFrame({ type: "resync_required" });
      else for (const frame of replay.frames) handlers.onFrame(frame);
      return { close: () => { sockets.delete(handlers); } };
    },
    /** An append whose live frame never reaches the sockets (a lost frame). */
    appendLost() {
      value += 1;
      truth.push(value);
      log.append(value);
    },
    dropAll() { for (const socket of [...sockets]) { sockets.delete(socket); socket.onClose(); } },
    duplicateLast() {
      const head = log.head();
      const replay = log.since(`${head.split(".")[0]}.${Math.max(0, Number(head.split(".")[1]) - 1)}`);
      if (replay.kind === "events") for (const socket of sockets) for (const frame of replay.frames) socket.onFrame(frame);
    },
    restart() { for (const socket of [...sockets]) { sockets.delete(socket); socket.onClose(); } restart(); },
  };
}

type Step = "append" | "lose" | "drop" | "dup" | "tick" | "restart";

describe("S5 resume (model-based)", () => {
  // Faults: an event is skipped across a reconnect, delivered twice, or a cursor gap passes silently.
  it("the client view is always a prefix of the server's events and converges once quiet", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.constantFrom<Step>("append", "append", "append", "lose", "drop", "dup", "tick", "tick", "restart"), { maxLength: 80 }),
      fc.integer({ min: 1, max: 6 }),
      async (steps, window) => {
        const w = world(window);
        const timers = manualTimers();
        let seen: number[] = [];
        let seenEpoch = w.log.epoch;
        const subscription = subscribeWithResume<number>({
          connect: (after, handlers) => w.connect(after, handlers),
          after: w.log.head(),
          onEvent: (event) => { seen.push(event); },
          resync: async () => { seen = [...w.truth]; seenEpoch = w.log.epoch; return w.log.head(); },
          timers,
        });
        const settle = async () => { for (let i = 0; i < 30; i++) { await Promise.resolve(); timers.flush(); } };
        for (const step of steps) {
          if (step === "append") w.append();
          else if (step === "lose") w.appendLost();
          else if (step === "drop") w.dropAll();
          else if (step === "dup") w.duplicateLast();
          else if (step === "tick") timers.flush();
          else w.restart();
          await Promise.resolve();
          // Within one epoch the view is never ahead, out of order or duplicated.
          if (seenEpoch === w.log.epoch) expect(seen).toEqual(w.truth.slice(0, seen.length));
        }
        // A lost frame is only noticed when a later one arrives; one more append makes it observable.
        w.append();
        await settle();
        expect(seenEpoch).toBe(w.log.epoch);
        expect(seen).toEqual(w.truth);
        subscription.close();
      },
    ), { numRuns: 300 });
  });

  it("drops repeated frames without a snapshot refetch", async () => {
    const w = world(10);
    const timers = manualTimers();
    let resyncs = 0;
    const seen: number[] = [];
    const sub = subscribeWithResume<number>({
      connect: (after, handlers) => w.connect(after, handlers), after: w.log.head(), timers,
      onEvent: (event) => { seen.push(event); }, resync: async () => { resyncs += 1; return w.log.head(); },
    });
    w.append(); w.append(); w.duplicateLast(); w.duplicateLast(); w.append();
    expect(seen).toEqual([1, 2, 3]);
    expect(resyncs).toBe(0);
    sub.close();
  });

  it("asks for a snapshot when the cursor fell out of the window, and only then", async () => {
    const w = world(2);
    const timers = manualTimers();
    const resync = { count: 0 };
    const sub = subscribeWithResume<number>({
      connect: (after, handlers) => w.connect(after, handlers), after: w.log.head(), timers,
      onEvent: () => undefined, resync: async () => { resync.count += 1; return w.log.head(); },
    });
    w.append(); w.append();
    expect(resync.count).toBe(0);
    w.dropAll();
    w.append(); w.append(); w.append();
    timers.flush();
    await Promise.resolve();
    expect(resync.count).toBe(1);
    sub.close();
  });
});
