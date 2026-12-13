// @vitest-environment jsdom
/**
 * Calendar Today decline feedback (ui-review of ad4c64623f): when the store refuses a
 * decline because too many are pending, the owner is told so instead of nothing happening.
 */
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeclineFeedback } from "../../../../home/apps/calendar/src/ui/home/DeclineFeedback";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderFeedback(limitReached: boolean) {
  vi.stubGlobal("React", React);
  return render(<DeclineFeedback pending={{ declining: [], limitReached, start: vi.fn(), undo: vi.fn() }} attempts={[]} onRetry={vi.fn()} />);
}

describe("Calendar decline feedback", () => {
  // Fault: at the decline limit the Decline button silently did nothing.
  it("says to wait when the decline limit is reached", () => {
    renderFeedback(true);
    expect(screen.getByRole("status").textContent).toBe("Wait for a decline to finish, then try again.");
  });

  it("says nothing about the limit below it", () => {
    renderFeedback(false);
    expect(screen.queryByText("Wait for a decline to finish, then try again.")).toBeNull();
  });
});
