// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectionPhase,
  connectionView,
  createHeldInput,
  HELD_INPUT_MAX_BYTES,
  reattachDelay,
} from "../../packages/ui/src/terminal/connection-state";
import { TerminalConnectionBanner } from "../../packages/ui/src/terminal/TerminalConnectionBanner";

afterEach(cleanup);

describe("terminal connection states (E7)", () => {
  it("nothing changes for 800ms, then reconnecting, then offline at 5s", () => {
    expect(connectionPhase(null, 10_000)).toBe("live");
    expect(connectionPhase(10_000, 10_799)).toBe("grace");
    expect(connectionPhase(10_000, 10_800)).toBe("reconnecting");
    expect(connectionPhase(10_000, 14_999)).toBe("reconnecting");
    expect(connectionPhase(10_000, 15_000)).toBe("offline");
    expect(connectionView(10_000, null, 10_500).dimmed).toBe(false);
    expect(connectionView(10_000, null, 11_000).dimmed).toBe(true);
  });

  it("re-attach backs off from 250ms to 5s, then every 30s once offline", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => reattachDelay(n, 1_000))).toEqual([250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]);
    expect(reattachDelay(2, 6_000)).toBe(30_000);
    fc.assert(fc.property(fc.integer({ min: 0, max: 1_000 }), fc.integer({ min: 0, max: 10_000_000 }), (attempt, down) => {
      const delay = reattachDelay(attempt, down);
      expect(delay).toBeGreaterThanOrEqual(250);
      expect(delay).toBeLessThanOrEqual(30_000);
    }));
  });

  it("keys typed during an 800ms–5s outage arrive once; a longer outage drops them with a count", () => {
    let now = 0;
    const held = createHeldInput(() => now);
    held.hold("ls");
    held.hold("\r");
    now = 4_000;
    expect(held.release()).toEqual({ send: "ls\r" });
    expect(held.release()).toBeNull();
    held.hold("rm -rf build\r");
    now = 10_000;
    expect(held.release()).toEqual({ dropped: 13 });
  });

  it("holds at most 64KB", () => {
    const held = createHeldInput(() => 0);
    expect(held.hold("x".repeat(HELD_INPUT_MAX_BYTES))).toBe(true);
    expect(held.hold("y")).toBe(false);
    expect(held.release()).toMatchObject({ dropped: expect.any(Number) });
  });

  it("banners use the 3f.3 and 3f.4 copy and overlay the output", () => {
    const onRetry = vi.fn();
    const last = new Date(2026, 11, 8, 14, 2).getTime();
    const { rerender, container } = render(<TerminalConnectionBanner view={{ phase: "grace", dimmed: false, lastOutputAt: last }} computer="build-server" onRetry={onRetry} />);
    expect(container.textContent).toBe("");
    rerender(<TerminalConnectionBanner view={{ phase: "reconnecting", dimmed: true, lastOutputAt: last }} computer="build-server" onRetry={onRetry} />);
    expect(screen.getByRole("status").textContent).toBe("Reconnecting to build-server. Your tabs and agents keep running there. · Last update 14:02");
    rerender(<TerminalConnectionBanner view={{ phase: "offline", dimmed: true, lastOutputAt: last }} computer="build-server" onRetry={onRetry} />);
    expect(screen.getByRole("status").textContent).toContain("build-server is offline · Output up to 14:02 is kept. Agents resume when it's back; nothing is lost.");
    fireEvent.click(screen.getByText("Retry"));
    expect(onRetry).toHaveBeenCalled();
  });
});
