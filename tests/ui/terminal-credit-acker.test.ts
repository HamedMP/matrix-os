// Detects: a viewer acking output before xterm wrote it (defeating flow control),
// flooding one ack per frame, or a late write callback from an earlier
// attachment or generation acking the replacement's bytes (spec 2772 P7).
import { describe, expect, it, vi } from "vitest";
import { createTerminalCreditAcker } from "../../packages/ui/src/terminal/credit-acker.js";

function harness() {
  const frames: Array<() => void> = [];
  const send = vi.fn();
  const acker = createTerminalCreditAcker({ send, requestFrame: (callback) => { frames.push(callback); return frames.length; } });
  const tick = () => { for (const frame of frames.splice(0)) frame(); };
  return { acker, send, tick };
}

const offer = (attachment = "attach-12345678") => ({ attachment, window: 262_144, bufferBytes: 1_048_576, repaintAfterBytes: 4_194_304 });

describe("terminal credit acker", () => {
  it("sends one cumulative ack per animation frame for what xterm has written", () => {
    const h = harness();
    h.acker.offer(offer());
    const token = h.acker.token();
    h.acker.written(100, token);
    h.acker.written(300, token);
    h.acker.written(200, token);
    expect(h.send).not.toHaveBeenCalled();
    h.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({ attachment: "attach-12345678", generation: 0, consumed: 300 });
    h.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("ignores writes from an earlier generation after a resync", () => {
    const h = harness();
    h.acker.offer(offer());
    const before = h.acker.token();
    h.acker.resync(1);
    h.acker.written(500, before);
    h.acker.written(40, h.acker.token());
    h.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({ attachment: "attach-12345678", generation: 1, consumed: 40 });
  });

  it("a late callback from the previous attachment never acks the replacement, though both start at generation 0", () => {
    const h = harness();
    h.acker.offer(offer("first-attach-1"));
    const old = h.acker.token();
    h.acker.offer(offer("second-attach-2"));
    h.acker.written(9_000, old);
    h.tick();
    expect(h.send).not.toHaveBeenCalled();
    h.acker.written(10, h.acker.token());
    h.tick();
    expect(h.send).toHaveBeenCalledWith({ attachment: "second-attach-2", generation: 0, consumed: 10 });
  });

  it("does nothing without an offer (an old gateway) or after dispose", () => {
    const h = harness();
    expect(h.acker.token()).toBeNull();
    h.acker.written(10, null);
    h.tick();
    h.acker.offer(offer());
    const token = h.acker.token();
    h.acker.dispose();
    h.acker.written(10, token);
    h.tick();
    expect(h.send).not.toHaveBeenCalled();
  });
});
