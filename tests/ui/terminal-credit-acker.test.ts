// Detects: a viewer acking output before xterm wrote it (defeating flow control),
// flooding one ack per frame, or acking a previous generation after a resync
// (spec 2772 P7).
import { describe, expect, it, vi } from "vitest";
import { createTerminalCreditAcker } from "../../packages/ui/src/terminal/credit-acker.js";

function harness() {
  const frames: Array<() => void> = [];
  const send = vi.fn();
  const acker = createTerminalCreditAcker({ send, requestFrame: (callback) => { frames.push(callback); return frames.length; } });
  const tick = () => { for (const frame of frames.splice(0)) frame(); };
  return { acker, send, tick };
}

const offer = { attachment: "attach-12345678", window: 262_144, bufferBytes: 1_048_576, repaintAfterBytes: 4_194_304 };

describe("terminal credit acker", () => {
  it("sends one cumulative ack per animation frame for what xterm has written", () => {
    const h = harness();
    h.acker.offer(offer);
    h.acker.written(100, 0);
    h.acker.written(300, 0);
    h.acker.written(200, 0);
    expect(h.send).not.toHaveBeenCalled();
    h.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({ attachment: "attach-12345678", generation: 0, consumed: 300 });
    h.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("ignores writes from an earlier generation after a resync", () => {
    const h = harness();
    h.acker.offer(offer);
    h.acker.resync(1);
    h.acker.written(500, 0);
    h.acker.written(40, 1);
    h.tick();
    expect(h.send).toHaveBeenCalledWith({ attachment: "attach-12345678", generation: 1, consumed: 40 });
  });

  it("does nothing without an offer (an old gateway) or after dispose", () => {
    const h = harness();
    h.acker.written(10, 0);
    h.tick();
    h.acker.offer(offer);
    h.acker.dispose();
    h.acker.written(10, 0);
    h.tick();
    expect(h.send).not.toHaveBeenCalled();
  });
});
