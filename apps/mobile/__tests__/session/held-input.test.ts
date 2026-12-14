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

import { HELD_INPUT_WINDOW_MS, discardHeldInput, droppedNotice, expireHeldInput, startOutage } from "../../lib/session/held-input";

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
    // The next outage starts fresh once this device is attached again.
    expect(holdInput(discardHeldInput(late.held), "c", 8_000).accepted).toBe(true);
  });

  it("the window starts when the socket drops: a key typed 6 s into the outage is never sent (Codex P0-3)", () => {
    const dropped = startOutage(EMPTY_HELD_INPUT, 0);
    const late = holdInput(dropped, "x", 6_000);
    expect(late.accepted).toBe(false);
    expect(late.held.frames).toEqual([]);
    expect(droppedNotice(late.held)).toBe("1 keystroke was not sent");
    const sent: string[] = [];
    replayHeldInput(late.held, (data) => { sent.push(data); return true; }, 6_500);
    expect(sent).toEqual([]);
  });

  it("a key typed late in an outage does not get its own five seconds (Codex P0-3)", () => {
    const held = holdInput(startOutage(EMPTY_HELD_INPUT, 0), "x", 4_000).held;
    expect(held.frames).toEqual(["x"]);
    const sent: string[] = [];
    const after = replayHeldInput(held, (data) => { sent.push(data); return true; }, 6_000);
    expect(sent).toEqual([]);
    expect(after.dropped).toBe(1);
  });

  it("a second drop in the same outage does not restart the window (Codex P0-3)", () => {
    const first = startOutage(EMPTY_HELD_INPUT, 0);
    expect(startOutage(first, 3_000)).toBe(first);
    const lapsed = expireHeldInput(holdInput(first, "a", 1_000).held, 5_001);
    expect(lapsed).toMatchObject({ frames: [], dropped: 1, closed: true });
    // Still the same outage: a later drop must not reopen it for new keys.
    expect(holdInput(startOutage(lapsed, 7_000), "b", 7_500).accepted).toBe(false);
  });

  it("an attach ends the outage, so the next one gets a full window (Codex P0-3)", () => {
    const back = discardHeldInput(startOutage(EMPTY_HELD_INPUT, 0));
    expect(back.since).toBeNull();
    const next = holdInput(startOutage(back, 60_000), "x", 62_000);
    expect(next.accepted).toBe(true);
    expect(expireHeldInput(next.held, 64_999).frames).toEqual(["x"]);
    expect(expireHeldInput(next.held, 65_000)).toMatchObject({ frames: [], dropped: 1 });
  });

  it("an attach drops what was held, inside the window too: nothing is left to send (Codex run 2 P0-2)", () => {
    let held = holdInput(startOutage(EMPTY_HELD_INPUT, 0), "x", 1_000).held;
    held = holdInput(held, "y", 1_200).held;
    const back = discardHeldInput(held);
    expect(back).toEqual({ ...EMPTY_HELD_INPUT, dropped: 2 });
    expect(droppedNotice(back)).toBe("2 keystrokes were not sent");
    const sent: string[] = [];
    replayHeldInput(back, (data) => { sent.push(data); return true; }, 1_500);
    expect(sent).toEqual([]);
  });

  it("losing control ends the outage and counts what was held (Codex P0-3)", () => {
    const held = holdInput(startOutage(EMPTY_HELD_INPUT, 0), "x", 1_000).held;
    expect(discardHeldInput(held)).toEqual({ ...EMPTY_HELD_INPUT, dropped: 1 });
    expect(discardHeldInput(startOutage(EMPTY_HELD_INPUT, 0))).toEqual(EMPTY_HELD_INPUT);
    expect(discardHeldInput(EMPTY_HELD_INPUT)).toBe(EMPTY_HELD_INPUT);
  });

  it("keeps binary frames binary when they replay (Greptile #4132)", () => {
    let held = holdInput(EMPTY_HELD_INPUT, "t", 0).held;
    held = holdInput(held, "\x1b[M\xff\x80", 0, true).held;
    const sent: [string, boolean][] = [];
    replayHeldInput(held, (data, binary) => { sent.push([data, binary]); return true; }, 1_000);
    expect(sent).toEqual([["t", false], ["\x1b[M\xff\x80", true]]);
  });
});
