// @vitest-environment jsdom
// Herdr ⌘W / L10.2 Delete (Hamed: in-app, non-blocking, keyboard-friendly): the in-pane "End X?" card. Faults
// detected: Enter not ending (focus not on End), Escape not keeping, a failed end silently closing the card.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaneEndConfirm } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("PaneEndConfirm", () => {
  it("asks with focus on End; Escape keeps; a failed end says so", async () => {
    const onKeep = vi.fn();
    const onEnd = vi.fn(async () => false);
    render(<PaneEndConfirm title="fix-ci" program="claude" onKeep={onKeep} onEnd={onEnd} />);
    const card = screen.getByRole("alertdialog", { name: "End fix-ci?" });
    expect(card).toHaveTextContent("claude is still running.");
    expect(screen.getByRole("button", { name: "End" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await waitFor(() => expect(card).toHaveTextContent("It could not be ended. Try again."));
    fireEvent.keyDown(card, { key: "Escape" });
    expect(onKeep).toHaveBeenCalledOnce();
  });
});
