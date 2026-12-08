import fc from "fast-check";

import { EMPTY_HELD_INPUT, HELD_INPUT_MAX_BYTES, HELD_INPUT_MAX_FRAMES, holdInput, reopenHeldInput, replayHeldInput, type HeldInput } from "../../lib/session/held-input";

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

import { HELD_INPUT_WINDOW_MS, droppedNotice, expireHeldInput } from "../../lib/session/held-input";

describe("held input outage window", () => {
  it("drops keys held through an outage longer than 5 s and never sends them late", () => {
    let held = holdInput(EMPTY_HELD_INPUT, "l", 0).held;
    held = holdInput(held, "s", 1_000).held;
    const sent: string[] = [];
    const after = replayHeldInput(held, (d) => { sent.push(d); return true; }, HELD_INPUT_WINDOW_MS + 1);
    expect(sent).toEqual([]);
    expect(after.dropped).toBe(2);
    expect(droppedNotice(after)).toBe("2 keystrokes were not sent");
  });

  it("sends keys from a short reconnect once", () => {
    const held = holdInput(EMPTY_HELD_INPUT, "x", 0).held;
    const sent: string[] = [];
    const after = replayHeldInput(held, (d) => { sent.push(d); return true; }, HELD_INPUT_WINDOW_MS - 1);
    expect(sent).toEqual(["x"]);
    expect(after).toMatchObject({ frames: [], dropped: 0, since: null });
    expect(expireHeldInput(after, 1e9).dropped).toBe(0);
  });

  it("after an outage outlasts the window, later keys in that outage are dropped too, never sent (Greptile #4132)", () => {
    let held = holdInput(EMPTY_HELD_INPUT, "a", 0).held;
    held = expireHeldInput(held, 5_001);
    expect(held.dropped).toBe(1);
    const late = holdInput(held, "b", 6_000);
    expect(late.accepted).toBe(false);
    expect(late.held.frames).toEqual([]);
    expect(late.held.dropped).toBe(2);
    const sent: string[] = [];
    replayHeldInput(late.held, (data) => { sent.push(data); return true; }, 7_000);
    expect(sent).toEqual([]);
    // The next outage starts fresh once this device writes again.
    expect(holdInput(reopenHeldInput(late.held), "c", 8_000).accepted).toBe(true);
  });

  it("keeps binary frames binary when they replay (Greptile #4132)", () => {
    let held = holdInput(EMPTY_HELD_INPUT, "t", 0).held;
    held = holdInput(held, "\x1b[M\xff\x80", 0, true).held;
    const sent: [string, boolean][] = [];
    replayHeldInput(held, (data, binary) => { sent.push([data, binary]); return true; }, 1_000);
    expect(sent).toEqual([["t", false], ["\x1b[M\xff\x80", true]]);
  });
});
