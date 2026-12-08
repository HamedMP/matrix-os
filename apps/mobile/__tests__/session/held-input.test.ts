import fc from "fast-check";

import { EMPTY_HELD_INPUT, HELD_INPUT_MAX_BYTES, HELD_INPUT_MAX_FRAMES, holdInput, replayHeldInput, type HeldInput } from "../../lib/session/held-input";

function holdAll(frames: string[]): { held: HeldInput; accepted: string[] } {
  let held = EMPTY_HELD_INPUT;
  const accepted: string[] = [];
  for (const frame of frames) {
    const result = holdInput(held, frame);
    held = result.held;
    if (result.accepted && frame) accepted.push(frame);
  }
  return { held, accepted };
}

describe("held terminal input while reconnecting (MB-V7)", () => {
  it("replays held keys in order, exactly once", () => {
    const { held } = holdAll(["l", "s", "\r"]);
    const sent: string[] = [];
    const after = replayHeldInput(held, (data) => { sent.push(data); return true; });
    expect(sent).toEqual(["l", "s", "\r"]);
    expect(after.frames).toEqual([]);
  });

  it("pauses at 256 frames instead of dropping", () => {
    const { held, accepted } = holdAll(Array.from({ length: HELD_INPUT_MAX_FRAMES + 3 }, () => "x"));
    expect(accepted).toHaveLength(HELD_INPUT_MAX_FRAMES);
    expect(held.paused).toBe(true);
  });

  it("pauses at 4 KiB", () => {
    const { held } = holdAll(["a".repeat(HELD_INPUT_MAX_BYTES - 1), "bb"]);
    expect(held.paused).toBe(true);
    expect(held.bytes).toBe(HELD_INPUT_MAX_BYTES - 1);
  });

  it("keeps order and loses nothing when the socket refuses mid-replay (property)", () => {
    fc.assert(fc.property(
      fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 300 }),
      fc.integer({ min: 0, max: 300 }),
      (frames, failAt) => {
        const { held, accepted } = holdAll(frames);
        const sent: string[] = [];
        let calls = 0;
        const rest = replayHeldInput(held, (data) => {
          if (calls++ === failAt) return false;
          sent.push(data);
          return true;
        });
        const total: string[] = [...sent];
        replayHeldInput(rest, (data) => { total.push(data); return true; });
        return JSON.stringify(total) === JSON.stringify(accepted) && held.bytes <= HELD_INPUT_MAX_BYTES && held.frames.length <= HELD_INPUT_MAX_FRAMES;
      },
    ));
  });
});
