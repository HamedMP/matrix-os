import { act, renderHook } from "@testing-library/react-native";

import { useAfter } from "../../lib/session/use-after";

describe("delayed flags (Greptile #4132)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("gives every reconnect its own grace window", () => {
    const { result, rerender } = renderHook(({ on }) => useAfter(on, 800), { initialProps: { on: true } });
    act(() => { jest.advanceTimersByTime(800); });
    expect(result.current).toBe(true);
    rerender({ on: false });
    expect(result.current).toBe(false);
    rerender({ on: true });
    expect(result.current).toBe(false);
    act(() => { jest.advanceTimersByTime(799); });
    expect(result.current).toBe(false);
    act(() => { jest.advanceTimersByTime(1); });
    expect(result.current).toBe(true);
  });
});
