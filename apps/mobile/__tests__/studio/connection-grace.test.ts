import fc from "fast-check";

import {
  FOREGROUND_GRACE_MS,
  OFFLINE_AFTER_MS,
  RECONNECTING_AFTER_MS,
  connectionView,
  nextConnectionChange,
} from "../../lib/studio/connection-grace";

describe("reconnect grace (M2.7, MB-S4)", () => {
  it("shows nothing for 800 ms, Reconnecting until 5 s, then Offline", () => {
    const failingSince = 10_000;
    expect(connectionView({ failingSince }, failingSince + RECONNECTING_AFTER_MS - 1)).toBe("connected");
    expect(connectionView({ failingSince }, failingSince + RECONNECTING_AFTER_MS)).toBe("reconnecting");
    expect(connectionView({ failingSince }, failingSince + OFFLINE_AFTER_MS - 1)).toBe("reconnecting");
    expect(connectionView({ failingSince }, failingSince + OFFLINE_AFTER_MS)).toBe("offline");
  });

  it("never shows a sleeping computer as offline", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 1e9 }), fc.integer({ min: 0, max: 1e7 }), (since, elapsed) =>
      connectionView({ failingSince: since, asleep: true }, since + elapsed) === "asleep"));
  });

  it("does not flash Reconnecting right after the app returns to the foreground", () => {
    const failingSince = 0;
    const foregroundedAt = 3_000;
    expect(connectionView({ failingSince, foregroundedAt }, foregroundedAt + FOREGROUND_GRACE_MS - 1)).toBe("connected");
    expect(connectionView({ failingSince, foregroundedAt }, foregroundedAt + FOREGROUND_GRACE_MS)).toBe("reconnecting");
  });

  it("is monotone: once offline, later moments stay offline while the failure lasts", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 1e6 }), fc.integer({ min: 0, max: 1e6 }), fc.integer({ min: 0, max: 1e6 }), (since, a, b) => {
      const early = connectionView({ failingSince: since }, since + Math.min(a, b));
      const late = connectionView({ failingSince: since }, since + Math.max(a, b));
      const rank = { connected: 0, reconnecting: 1, offline: 2, asleep: 3 };
      return rank[late] >= rank[early];
    }));
  });

  it("wakes exactly at the next boundary", () => {
    expect(nextConnectionChange({ failingSince: null }, 0)).toBeNull();
    expect(nextConnectionChange({ failingSince: 1_000 }, 1_000)).toBe(1_000 + RECONNECTING_AFTER_MS);
    expect(nextConnectionChange({ failingSince: 1_000 }, 2_000)).toBe(1_000 + OFFLINE_AFTER_MS);
    expect(nextConnectionChange({ failingSince: 1_000 }, 7_000)).toBeNull();
  });
});

import { renderHook, act as hookAct } from "@testing-library/react-native";
import { useConnectionViews } from "../../lib/studio/connection-grace";

describe("useConnectionViews", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("moves from connected to reconnecting to offline on its own timers", () => {
    const start = Date.now();
    const { result } = renderHook(() => useConnectionViews({ a: start, b: null }, null));
    expect(result.current).toEqual({ a: "connected", b: "connected" });
    hookAct(() => { jest.advanceTimersByTime(RECONNECTING_AFTER_MS + 5); });
    expect(result.current.a).toBe("reconnecting");
    hookAct(() => { jest.advanceTimersByTime(OFFLINE_AFTER_MS); });
    expect(result.current.a).toBe("offline");
    expect(result.current.b).toBe("connected");
  });

  it("catches up at once when a failure started long ago", () => {
    const { result } = renderHook(() => useConnectionViews({ a: Date.now() - 60_000 }, null));
    hookAct(() => { jest.advanceTimersByTime(1); });
    expect(result.current.a).toBe("offline");
  });
});
