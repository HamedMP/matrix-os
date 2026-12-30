// Outcome: Studio tabs behave like a browser's: opening a row focuses its tab, ⌘W/⌘⇧T round-trip,
// and the strip never grows without bound. Faults detected: duplicate tabs for one surface, lost
// reopen history, focus jumping to a closed tab, the 51st tab silently replacing another.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_STUDIO_TABS_PREFS, StudioTabsPrefsV1Schema, studioTabKey, type StudioTabRef } from "@matrix-os/contracts/studio";
import {
  activateTabByNumber, closeTab, dropComputerTabs, moveTab, openTab, reopenTab, type TabsState,
} from "@matrix-os/ui/studio/model";

let counter = 0;
const newId = () => `t${++counter}`;
const chat = (chatId: string, computerId = "local"): StudioTabRef => ({ kind: "chat", computerId, chatId });

function openMany(n: number, state: TabsState = DEFAULT_STUDIO_TABS_PREFS): TabsState {
  for (let i = 0; i < n; i += 1) state = openTab(state, { ref: chat(`c${i}`), title: `Chat ${i}` }, newId).state;
  return state;
}

describe("tabs model", () => {
  it("opening the same surface twice focuses the existing tab", () => {
    const first = openTab(DEFAULT_STUDIO_TABS_PREFS, { ref: chat("a"), title: "A" }, newId);
    const other = openTab(first.state, { ref: chat("b"), title: "B" }, newId);
    const again = openTab(other.state, { ref: chat("a"), title: "A" }, newId);
    expect(again.state.open).toHaveLength(2);
    expect(again.tabId).toBe(first.tabId);
    expect(again.state.activeId).toBe(first.tabId);
  });

  it("refuses the 51st tab instead of replacing one", () => {
    const state = openMany(50);
    const result = openTab(state, { ref: chat("overflow"), title: "x" }, newId);
    expect(result.error).toBe("tab-limit");
    expect(result.state).toBe(state);
  });

  it("keeps at most 20 closed tabs, newest first, and ⌘⇧T reopens the newest", () => {
    let state = openMany(25);
    for (const tab of [...state.open]) state = closeTab(state, tab.id);
    expect(state.closed).toHaveLength(20);
    expect(state.closed[0]!.title).toBe("Chat 24");
    const reopened = reopenTab(state, newId);
    expect(reopened.state.open.map((t) => t.title)).toEqual(["Chat 24"]);
    expect(reopened.state.closed).toHaveLength(19);
  });

  it("closing the active tab focuses its right neighbour, else the left", () => {
    const state = openMany(3);
    const [a, b, c] = state.open;
    const afterB = closeTab({ ...state, activeId: b!.id }, b!.id);
    expect(afterB.activeId).toBe(c!.id);
    const afterC = closeTab({ ...afterB, activeId: c!.id }, c!.id);
    expect(afterC.activeId).toBe(a!.id);
  });

  it("⌘1-8 pick by position and ⌘9 is the last tab", () => {
    const state = openMany(12);
    expect(activateTabByNumber(state, 1).activeId).toBe(state.open[0]!.id);
    expect(activateTabByNumber(state, 9).activeId).toBe(state.open[11]!.id);
  });

  it("split_right with focus:false adds a split without stealing focus", () => {
    const base = openTab(DEFAULT_STUDIO_TABS_PREFS, { ref: chat("a"), title: "A" }, newId);
    const split = openTab(base.state, { ref: chat("b"), title: "B" }, newId, );
    const result = openTab(split.state, { ref: chat("c"), title: "C", placement: "split_right", focus: false }, newId);
    expect(result.state.activeId).toBe(split.state.activeId);
    expect(result.state.splitId).toBe(result.tabId);
  });

  it("dropping a computer's tabs keeps the others and the history", () => {
    let state = openTab(DEFAULT_STUDIO_TABS_PREFS, { ref: chat("a", "computer:main"), title: "A" }, newId).state;
    state = openTab(state, { ref: chat("b", "local"), title: "B" }, newId).state;
    state = dropComputerTabs(state, "computer:main");
    expect(state.open.map((t) => t.title)).toEqual(["B"]);
    expect(state.closed.map((t) => t.title)).toEqual(["A"]);
  });

  it("property: any action sequence keeps the state valid (caps, unique surfaces, active tab exists)", () => {
    const action = fc.oneof(
      fc.record({ type: fc.constant("open" as const), chatId: fc.integer({ min: 0, max: 70 }), focus: fc.boolean(), split: fc.boolean() }),
      fc.record({ type: fc.constant("close" as const), index: fc.nat(60) }),
      fc.record({ type: fc.constant("reopen" as const) }),
      fc.record({ type: fc.constant("move" as const), index: fc.nat(60), to: fc.nat(60) }),
      fc.record({ type: fc.constant("number" as const), n: fc.integer({ min: 1, max: 9 }) }),
    );
    fc.assert(fc.property(fc.array(action, { maxLength: 200 }), (actions) => {
      let state: TabsState = DEFAULT_STUDIO_TABS_PREFS;
      for (const a of actions) {
        if (a.type === "open") state = openTab(state, { ref: chat(`c${a.chatId}`), title: "x", focus: a.focus, placement: a.split ? "split_right" : "tab" }, newId).state;
        else if (a.type === "close") { const t = state.open[a.index % Math.max(1, state.open.length)]; if (t) state = closeTab(state, t.id); }
        else if (a.type === "reopen") state = reopenTab(state, newId).state;
        else if (a.type === "move") { const t = state.open[a.index % Math.max(1, state.open.length)]; if (t) state = moveTab(state, t.id, a.to); }
        else state = activateTabByNumber(state, a.n);
        expect(StudioTabsPrefsV1Schema.safeParse(state).success).toBe(true);
        const keys = state.open.map((t) => studioTabKey(t.ref));
        expect(new Set(keys).size).toBe(keys.length);
        if (state.open.length > 0) expect(state.open.some((t) => t.id === state.activeId)).toBe(true);
        else expect(state.activeId).toBeNull();
        if (state.splitId) expect(state.open.some((t) => t.id === state.splitId)).toBe(true);
        expect(new Set(state.open.map((t) => t.id)).size).toBe(state.open.length);
      }
    }), { numRuns: 200 });
  });
});
