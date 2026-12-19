import { describe, expect, it } from "vitest";
import {
  describeLiveControlCommand, INITIAL_LIVE_CONTROL_STATE, LIVE_CONTROL_FEED_MAX, reduceLiveControl, type LiveControlEvent, type LiveControlState,
} from "../../packages/ui/src/live-control/state.js";

// Outcome: the bar shows what the owner said, what Matrix did and what needs an
// answer, in plain words, and never shows raw server text or grows without bound.
const run = (events: LiveControlEvent[], from: LiveControlState = INITIAL_LIVE_CONTROL_STATE) => events.reduce(reduceLiveControl, from);
const frame = (value: Extract<LiveControlEvent, { type: "frame" }>["frame"], now = 1000): LiveControlEvent => ({ type: "frame", frame: value, now });
const live = () => run([{ type: "opening" }, frame({ type: "ready", sessionId: "s1" }), frame({ type: "state", phase: "idle", revision: 1 })]);
const texts = (state: LiveControlState) => state.entries.map((entry) => `${entry.kind}: ${entry.text}`);

describe("Live Control bar state", () => {
  it("goes from connecting to live and shows the owner's request with what was done", () => {
    expect(run([{ type: "opening" }])).toMatchObject({ status: "connecting", phase: "connecting" });
    const state = run([
      { type: "sent", text: "add buy milk" },
      frame({ type: "state", phase: "acting", revision: 2 }),
      frame({ type: "command", command: { kind: "type", element: 0, text: "Buy milk" }, element: { index: 0, role: "textbox", name: "New task" } }),
      frame({ type: "command", command: { kind: "click", element: 1 }, element: { index: 1, role: "button", name: "Add" } }),
      frame({ type: "say", text: "Added it." }),
    ], live());
    expect(state).toMatchObject({ status: "live", phase: "acting" });
    expect(texts(state)).toEqual(["you: add buy milk", "action: Type “Buy milk” into “New task”", "action: Click “Add”", "matrix: Added it."]);
  });

  it("holds a review until it is answered and says plainly when nothing was done", () => {
    const asked = run([frame({ type: "state", phase: "reviewing", revision: 2 }),
      frame({ type: "review.request", reviewId: "rv_1", action: "send", element: { index: 3, role: "button", name: "Send report" }, expiresInMs: 30_000 }, 5000)], live());
    expect(asked.review).toEqual({ reviewId: "rv_1", action: "send", elementName: "Send report", expiresAt: 35_000 });
    const denied = run([frame({ type: "review.closed", reviewId: "rv_1", outcome: "denied" })], asked);
    expect(denied.review).toBeNull();
    expect(texts(denied).at(-1)).toBe("notice: Not done.");
    const timedOut = run([frame({ type: "review.closed", reviewId: "rv_1", outcome: "timeout" }), frame({ type: "error", code: "review_timeout" })], asked);
    expect(texts(timedOut)).toEqual(["notice: No answer, so nothing was done."]);
    expect(run([frame({ type: "review.closed", reviewId: "rv_1", outcome: "allowed" })], asked).entries).toEqual([]);
  });

  it("joins spoken captions into one line per speaker turn", () => {
    const state = run([
      frame({ type: "caption", role: "owner", text: "add a task" }), frame({ type: "caption", role: "owner", text: "called buy milk" }), frame({ type: "caption", role: "owner", text: "." }),
      frame({ type: "caption", role: "assistant", text: "Done" }),
    ], live());
    expect(texts(state)).toEqual(["you: add a task called buy milk.", "matrix: Done"]);
  });

  it("shows fixed wording for errors and endings, and ignores frames after the end", () => {
    const busy = run([frame({ type: "error", code: "busy" })], live());
    expect(texts(busy)).toEqual(["notice: Another agent is using the browser. Stop it there, then try again."]);
    const ended = run([frame({ type: "ended", reason: "idle" }), frame({ type: "say", text: "late" }), { type: "sent", text: "late" }], busy);
    expect(ended).toMatchObject({ status: "ended", ended: "idle", review: null });
    expect(texts(ended).at(-1)).toBe("notice: Live Control ended after a quiet spell.");
    expect(run([{ type: "closed" }], live())).toMatchObject({ status: "ended", ended: "connection_lost" });
    expect(run([{ type: "closed" }], ended)).toBe(ended);
  });

  it("says the same notice once when it arrives several times in a row", () => {
    const unreachable = frame({ type: "error", code: "unavailable" });
    const state = run([unreachable, unreachable, unreachable, frame({ type: "say", text: "I could not open it." }), unreachable], live());
    expect(texts(state)).toEqual(["notice: Live Control can't reach the screen right now.", "matrix: I could not open it.", "notice: Live Control can't reach the screen right now."]);
  });

  it("keeps the feed bounded and never mutates the state it was given", () => {
    const start = live();
    const frozen = Object.freeze({ ...start, entries: Object.freeze([...start.entries]) as never });
    const many = Array.from({ length: LIVE_CONTROL_FEED_MAX + 25 }, (_, index) => frame({ type: "say", text: `line ${index}` }));
    const state = run(many, frozen);
    expect(state.entries).toHaveLength(LIVE_CONTROL_FEED_MAX);
    expect(state.entries.at(-1)?.text).toBe(`line ${LIVE_CONTROL_FEED_MAX + 24}`);
    expect(new Set(state.entries.map((entry) => entry.id)).size).toBe(LIVE_CONTROL_FEED_MAX);
  });

  it("describes every kind of command in words", () => {
    expect(describeLiveControlCommand({ kind: "press", keys: ["meta", "shift", "t"] })).toBe("Press Cmd+Shift+T");
    expect(describeLiveControlCommand({ kind: "scroll", direction: "down", steps: 3 })).toBe("Scroll down");
    expect(describeLiveControlCommand({ kind: "open", target: "https://example.com" })).toBe("Open https://example.com");
    expect(describeLiveControlCommand({ kind: "select", element: 2, option: "Sweden" }, { index: 2, role: "combobox", name: "Country" })).toBe("Choose “Sweden” in “Country”");
    expect(describeLiveControlCommand({ kind: "point", element: 1, label: "Click here" }, { index: 1, role: "button", name: "Save" })).toBe("Look at “Save”: Click here");
    expect(describeLiveControlCommand({ kind: "click", element: 1 })).toBe("Click the control");
    expect(describeLiveControlCommand({ kind: "tab_new", target: "https://example.com" })).toBe("Open https://example.com in a new tab");
    expect(describeLiveControlCommand({ kind: "tab_switch", tab: 2 })).toBe("Switch to tab 2");
    expect(describeLiveControlCommand({ kind: "tab_close", tab: "all" })).toBe("Close all tabs");
    expect(describeLiveControlCommand({ kind: "tab_close", tab: "current" })).toBe("Close this tab");
    expect(describeLiveControlCommand({ kind: "show", surface: "desktop" })).toBe("Look at Matrix");
  });
});
