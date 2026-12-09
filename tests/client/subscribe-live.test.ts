import { describe, expect, it, vi } from "vitest";
import { subscribeWithResume, type StreamHandlers } from "@matrix-os/client";

/**
 * Codex re-review 2 P1: Appearance read its snapshot, then opened the stream without a
 * cursor. A theme change in between was behind the stream's first head cursor and was never
 * delivered. `onLive` tells a cursorless subscriber when the stream's head is known, so a
 * snapshot taken from then on misses nothing (later changes arrive as events).
 */
describe("subscribe onLive", () => {
  function connector() {
    const sockets: StreamHandlers<number>[] = [];
    const afters: (string | undefined)[] = [];
    return {
      sockets, afters,
      connect: (after: string | undefined, handlers: StreamHandlers<number>) => {
        afters.push(after);
        sockets.push(handlers);
        handlers.onOpen();
        return { close: vi.fn() };
      },
    };
  }

  it("fires once when a cursorless stream learns its head, not on events or resumes", () => {
    const io = connector();
    const onLive = vi.fn();
    const timers = { setTimeout: (fn: () => void) => { fn(); return 1; }, clearTimeout: () => {} };
    subscribeWithResume<number>({ connect: io.connect, onEvent: vi.fn(), resync: async () => undefined, onLive, timers });
    expect(onLive).not.toHaveBeenCalled();
    io.sockets[0]!.onFrame({ type: "cursor", cursor: "e1.4" });
    expect(onLive).toHaveBeenCalledTimes(1);
    io.sockets[0]!.onFrame({ type: "event", seq: 5, cursor: "e1.5", event: 1 });
    io.sockets[0]!.onClose();
    expect(io.afters.at(-1)).toBe("e1.5");
    io.sockets.at(-1)!.onFrame({ type: "cursor", cursor: "e1.5" });
    expect(onLive).toHaveBeenCalledTimes(1);
  });

  it("does not fire when the subscriber resumes from its own snapshot cursor", () => {
    const io = connector();
    const onLive = vi.fn();
    subscribeWithResume<number>({ connect: io.connect, after: "e1.2", onEvent: vi.fn(), resync: async () => undefined, onLive });
    io.sockets[0]!.onFrame({ type: "cursor", cursor: "e1.2" });
    expect(onLive).not.toHaveBeenCalled();
  });
});
