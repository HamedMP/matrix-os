import { describe, expect, it, vi } from "vitest";
import { createListenerSet, MAX_STORE_LISTENERS } from "../../../packages/ui/src/matrix-agent/listeners";

describe("bounded store listeners", () => {
  it("notifies every subscriber and forgets one that unsubscribes", () => {
    const set = createListenerSet();
    const a = vi.fn(); const b = vi.fn();
    const offA = set.add(a); set.add(b);
    offA();
    set.notify();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("caps subscribers, evicting the oldest with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const set = createListenerSet();
    const first = vi.fn();
    set.add(first);
    for (let index = 0; index < MAX_STORE_LISTENERS; index += 1) set.add(() => undefined);
    expect(set.size()).toBe(MAX_STORE_LISTENERS);
    set.notify();
    expect(first).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
