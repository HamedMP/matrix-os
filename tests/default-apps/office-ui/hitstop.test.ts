// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { HITSTOP_CLASS, HITSTOP_SETTLE_MS, withHitstop } from "../../../home/apps/_shared/office-ui/hitstop";

function motion(reduce: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: reduce }) as never;
}

afterEach(() => { vi.useRealTimers(); });

describe("withHitstop (spec 2788 §4)", () => {
  // Fault: the settle blocks forever, or the action runs before the settle.
  it("runs the action after a 70 ms settle and pulses the item once", () => {
    vi.useFakeTimers();
    motion(false);
    const target = document.createElement("div");
    const action = vi.fn();
    withHitstop(action, target);
    expect(action).not.toHaveBeenCalled();
    vi.advanceTimersByTime(HITSTOP_SETTLE_MS);
    expect(action).toHaveBeenCalledTimes(1);
    expect(target.classList.contains(HITSTOP_CLASS)).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(target.classList.contains(HITSTOP_CLASS)).toBe(false);
  });

  // Fault: reduced motion still delays or animates.
  it("runs at once with no pulse under reduced motion", () => {
    motion(true);
    const target = document.createElement("div");
    const action = vi.fn();
    withHitstop(action, target);
    expect(action).toHaveBeenCalledTimes(1);
    expect(target.classList.contains(HITSTOP_CLASS)).toBe(false);
  });
});
