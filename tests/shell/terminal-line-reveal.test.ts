// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { requestTerminalLineReveal, revealPendingTerminalLine, watchTerminalLineReveal } from "../../shell/src/components/terminal/terminal-line-reveal";

function terminal(lines: string[]) {
  return {
    rows: 10,
    buffer: { active: { length: lines.length, getLine: (y: number) => (lines[y] === undefined ? undefined : { translateToString: () => lines[y]! }) } },
    scrollToLine: vi.fn(),
  };
}

// Fault detected (review of #4089): "open at line" lost its line on the way to the terminal.
describe("terminal line reveal", () => {
  it("scrolls to the newest row with the hit's text, centred, once", () => {
    const lines = Array.from({ length: 100 }, (_, i) => (i === 30 || i === 70 ? "FAIL src/a.test.ts" : `line ${i}`));
    const target = terminal(lines);
    requestTerminalLineReveal("ws:a", "  FAIL src/a.test.ts  ");
    expect(revealPendingTerminalLine("ws:a", target)).toBe(true);
    expect(target.scrollToLine).toHaveBeenCalledWith(65);
    expect(revealPendingTerminalLine("ws:a", target)).toBe(false);
  });

  it("waits for the text to arrive, then reveals it as output is parsed", () => {
    vi.useFakeTimers();
    const lines = ["$ "];
    const target = terminal(lines);
    let parsed: () => void = () => undefined;
    watchTerminalLineReveal({ ...target, onWriteParsed: (listener) => { parsed = listener; return { dispose: () => undefined }; }, loadAddon: () => undefined }, () => "ws:b");
    requestTerminalLineReveal("ws:b", "deploy failed");
    expect(target.scrollToLine).not.toHaveBeenCalled();
    lines.push("deploy failed");
    target.buffer.active.length = lines.length;
    vi.advanceTimersByTime(300);
    parsed();
    expect(target.scrollToLine).toHaveBeenCalledWith(0);
    vi.useRealTimers();
  });

  it("gives up after 15 s", () => {
    const target = terminal(["x"]);
    requestTerminalLineReveal("ws:c", "never", 0);
    expect(revealPendingTerminalLine("ws:c", target, 15_001)).toBe(false);
    expect(revealPendingTerminalLine("ws:c", terminal(["never"]), 15_002)).toBe(false);
  });

  it("finds the final replay chunk even when it arrives inside the scan interval", () => {
    vi.useFakeTimers({ now: 1_000 });
    const lines = ["$ "];
    const target = terminal(lines);
    let parsed: () => void = () => undefined;
    const dispose = watchTerminalLineReveal({ ...target,
      onWriteParsed: (listener) => { parsed = listener; return { dispose: vi.fn() }; },
      loadAddon: () => undefined,
    }, () => "ws:final-chunk");
    try {
      requestTerminalLineReveal("ws:final-chunk", "last replay line");
      vi.advanceTimersByTime(20);
      lines.push("last replay line");
      target.buffer.active.length = lines.length;
      parsed();
      expect(target.scrollToLine).not.toHaveBeenCalled();
      vi.advanceTimersByTime(250);
      expect(target.scrollToLine).toHaveBeenCalledExactlyOnceWith(0);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });
});
