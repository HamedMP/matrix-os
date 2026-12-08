import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnectionMonitor, OFFLINE_AFTER_MS, RECONNECTING_AFTER_MS } from "@matrix-os/client";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

// Fault: a network blip flashes "reconnecting"/"offline" (quality bar coyote time).
describe("connection monitor", () => {
  it("shows nothing before 800 ms, reconnecting after, offline at 5 s", () => {
    const monitor = createConnectionMonitor();
    const seen: string[] = [];
    monitor.subscribe((state) => seen.push(state));
    monitor.markLost();
    vi.advanceTimersByTime(RECONNECTING_AFTER_MS - 1);
    expect(monitor.state).toBe("connected");
    vi.advanceTimersByTime(1);
    expect(monitor.state).toBe("reconnecting");
    vi.advanceTimersByTime(OFFLINE_AFTER_MS - RECONNECTING_AFTER_MS - 1);
    expect(monitor.state).toBe("reconnecting");
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["reconnecting", "offline"]);
  });

  it("a blip that recovers inside 800 ms never changes state", () => {
    const monitor = createConnectionMonitor();
    const listener = vi.fn();
    monitor.subscribe(listener);
    monitor.markLost();
    vi.advanceTimersByTime(500);
    monitor.markAlive();
    vi.advanceTimersByTime(10_000);
    expect(listener).not.toHaveBeenCalled();
  });

  it("repeated losses do not restart the grace windows", () => {
    const monitor = createConnectionMonitor();
    monitor.markLost();
    vi.advanceTimersByTime(700);
    monitor.markLost();
    vi.advanceTimersByTime(100);
    expect(monitor.state).toBe("reconnecting");
  });
});
