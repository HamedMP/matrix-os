// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ringTerminalBell } from "../../shell/src/components/terminal/terminal-bell.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ringTerminalBell", () => {
  it("visual flashes the pane briefly, then restores its own filter", () => {
    vi.useFakeTimers();
    const pane = document.createElement("div");
    pane.style.filter = "saturate(0.9)";
    ringTerminalBell("visual", pane);
    expect(pane.style.filter).toBe("brightness(1.4)");
    ringTerminalBell("visual", pane);
    vi.advanceTimersByTime(200);
    expect(pane.style.filter).toBe("saturate(0.9)");
  });

  it("sound plays one short tone; off does nothing", () => {
    const start = vi.fn();
    const stop = vi.fn();
    const created = vi.fn();
    class FakeAudioContext {
      currentTime = 0;
      destination = {};
      constructor() { created(); }
      createOscillator() { return { frequency: { value: 0 }, connect: vi.fn(), start, stop }; }
      createGain() { return { gain: { value: 0 }, connect: vi.fn() }; }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const pane = document.createElement("div");
    ringTerminalBell("off", pane);
    expect(created).not.toHaveBeenCalled();
    expect(pane.style.filter).toBe("");
    ringTerminalBell("sound", pane);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(pane.style.filter).toBe("");
  });
});
