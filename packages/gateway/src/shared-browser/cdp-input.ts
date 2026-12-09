import type { BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";

export interface CdpInputCall { method: "Input.dispatchMouseEvent" | "Input.insertText" | "Input.dispatchKeyEvent"; params: Record<string, unknown> }

const KEYS = {
  Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Tab: { code: "Tab", windowsVirtualKeyCode: 9 },
  Backspace: { code: "Backspace", windowsVirtualKeyCode: 8 },
  Escape: { code: "Escape", windowsVirtualKeyCode: 27 },
  ArrowLeft: { code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowUp: { code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowRight: { code: "ArrowRight", windowsVirtualKeyCode: 39 },
  ArrowDown: { code: "ArrowDown", windowsVirtualKeyCode: 40 },
} as const;

/**
 * Live-view owner input (spec 2787 browser-use, V2) as CDP calls on the agent's page. Pointer frames carry
 * 0..1 points mapped onto the last screencast frame's CSS size; without one they are refused (null).
 */
export function toCdpInput(frame: BrowserViewClientFrame, metrics: { cssWidth: number; cssHeight: number } | null): CdpInputCall[] | null {
  switch (frame.t) {
    case "tap": {
      if (!metrics) return null;
      const point = { x: Math.round(frame.x * metrics.cssWidth), y: Math.round(frame.y * metrics.cssHeight) };
      return [
        { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", ...point, button: "left", clickCount: 1 } },
        { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", ...point, button: "left", clickCount: 1 } },
      ];
    }
    case "scroll": {
      if (!metrics) return null;
      return [{ method: "Input.dispatchMouseEvent", params: {
        type: "mouseWheel", x: Math.round(frame.x * metrics.cssWidth), y: Math.round(frame.y * metrics.cssHeight), deltaX: frame.dx, deltaY: frame.dy } }];
    }
    case "text":
      return [{ method: "Input.insertText", params: { text: frame.text } }];
    case "key": {
      const key = KEYS[frame.key];
      return [
        { method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: frame.key, ...key } },
        { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: frame.key, code: key.code, windowsVirtualKeyCode: key.windowsVirtualKeyCode } },
      ];
    }
  }
}

/** A token bucket: `perSecond` frames, refilled continuously. */
export function createInputLimiter(options: { perSecond: number; now?: () => number }) {
  const now = options.now ?? Date.now;
  let tokens = options.perSecond;
  let last = now();
  return {
    take(): boolean {
      const at = now();
      tokens = Math.min(options.perSecond, tokens + ((at - last) / 1_000) * options.perSecond);
      last = at;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}
