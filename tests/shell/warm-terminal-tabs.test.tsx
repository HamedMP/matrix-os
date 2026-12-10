// @vitest-environment jsdom
// 6.5 Terminal speed (Figma `3070:23128`, Hamed via t14m): switching between recent Studio Terminal tabs stays instant.
// The last 3 active Terminal tabs stay attached; older ones suspend (cached screen, re-attach on show); while the page
// is hidden only the active tab may stay. Faults detected: every inactive tab suspended (slow switch back), every tab
// attached (the 21d26490cf attach storm), closed tabs kept warm, a hidden page keeping background sockets.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { nextWarmHistory, useWarmTerminalTabs, warmTerminalTabs, WARM_TERMINAL_TABS } from "../../shell/src/components/studio/use-warm-terminal-tabs";

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => setHidden(false));

describe("warm Studio Terminal tabs", () => {
  it("keeps the 3 most recently active terminal tabs, newest first", () => {
    expect(WARM_TERMINAL_TABS).toBe(3);
    let history: string[] = [];
    for (const id of ["t1", "t2", "t3", "t4", "t2"]) history = nextWarmHistory(history, id, ["t1", "t2", "t3", "t4"]);
    expect(history).toEqual(["t2", "t4", "t3"]);
    expect([...warmTerminalTabs(history, "chat", false)]).toEqual(["t2", "t4", "t3"]);
  });

  it("ignores non-terminal tabs and forgets closed terminals", () => {
    let history = nextWarmHistory([], "t1", ["t1", "t2"]);
    history = nextWarmHistory(history, "chat", ["t1", "t2"]);
    history = nextWarmHistory(history, "t2", ["t1", "t2"]);
    expect(history).toEqual(["t2", "t1"]);
    expect(nextWarmHistory(history, "chat", ["t2"])).toEqual(["t2"]);
  });

  it("drops the warm set while the page is hidden, keeping only the active tab", () => {
    expect([...warmTerminalTabs(["t2", "t1"], "t2", true)]).toEqual(["t2"]);
    expect([...warmTerminalTabs(["t2", "t1"], "chat", true)]).toEqual([]);
  });

  it("the hook follows the active tab and page visibility", () => {
    const { result, rerender } = renderHook(({ active, terminals }) => useWarmTerminalTabs(active, terminals), {
      initialProps: { active: "t1", terminals: ["t1", "t2", "t3", "t4"] },
    });
    for (const active of ["t2", "t3", "t4", "chat"]) rerender({ active, terminals: ["t1", "t2", "t3", "t4"] });
    expect([...result.current].sort()).toEqual(["t2", "t3", "t4"]);
    act(() => setHidden(true));
    expect([...result.current]).toEqual([]);
    act(() => setHidden(false));
    expect([...result.current].sort()).toEqual(["t2", "t3", "t4"]);
  });
});
