import { describe, expect, it, vi } from "vitest";
import { overlayTalkAction } from "../../../packages/ui/src/matrix-agent/overlay-talk";

describe("the overlay's mic button", () => {
  it("closes the overlay and starts hands-free talk, whatever mode is saved (a click is not a hold)", () => {
    const talk = { start: vi.fn(async () => undefined) };
    const close = vi.fn();
    overlayTalkAction(talk, close)!();
    expect(close).toHaveBeenCalled();
    expect(talk.start).toHaveBeenCalledWith("hands_free");
  });

  it("offers no mic action when talk is unavailable", () => {
    expect(overlayTalkAction(null, vi.fn())).toBeUndefined();
  });
});
