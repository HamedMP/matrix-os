import { beforeEach, describe, expect, it, vi } from "vitest";
import { linkAfter, OFFLINE_AFTER, registerRetry, retryDelay, retryPanes, useLinks } from "./links";

describe("pane links (3f.3 Reconnecting, 3f.4 Computer offline)", () => {
  beforeEach(() => useLinks.setState({ panes: {} }));

  it("backs off 1 s, 2 s, 4 s, 8 s, then retries every 15 s for good", () => {
    expect([1, 2, 3, 4, 5, 9, 40].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });

  it("reads as reconnecting first and offline after a few failed tries or when the computer is offline", () => {
    expect(linkAfter(1, false)).toBe("reconnecting");
    expect(linkAfter(OFFLINE_AFTER - 1, false)).toBe("reconnecting");
    expect(linkAfter(OFFLINE_AFTER, false)).toBe("offline");
    expect(linkAfter(1, true)).toBe("offline");
  });

  it("keeps one entry per pane and drops it when the pane is live again", () => {
    const { set } = useLinks.getState();
    set("p1", { link: "reconnecting", computer: "primary", lastAt: 1 });
    const before = useLinks.getState().panes;
    set("p1", { link: "reconnecting", computer: "primary", lastAt: 1 });
    expect(useLinks.getState().panes).toBe(before);
    set("p1", null);
    expect(useLinks.getState().panes).toEqual({});
  });

  it("Retry now reaches only the panes it names, and a removed pane is forgotten", () => {
    const one = vi.fn();
    const two = vi.fn();
    const offOne = registerRetry("p1", one);
    registerRetry("p2", two);
    retryPanes(["p1"]);
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).not.toHaveBeenCalled();
    offOne();
    retryPanes(["p1", "p2"]);
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).toHaveBeenCalledTimes(1);
  });
});
