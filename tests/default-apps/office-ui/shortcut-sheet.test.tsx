// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ShortcutSheet, useShortcutSheet } from "../../../home/apps/_shared/office-ui/ShortcutSheet";

afterEach(cleanup);

function Host() {
  const [open, setOpen] = useShortcutSheet();
  return <ShortcutSheet open={open} onClose={() => setOpen(false)} rows={[{ keys: [["?"]], label: "Show shortcuts" }]} />;
}

describe("useShortcutSheet", () => {
  // Fault: pressing ? again cannot close the sheet (toggle consistency, UX guide rule 2).
  it("opens on ? and closes on ? again", () => {
    render(<Host />);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", cancelable: true })); });
    expect(screen.queryByText("Show shortcuts")).not.toBeNull();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", cancelable: true })); });
    expect(screen.queryByText("Show shortcuts")).toBeNull();
  });

  it("keeps the shortcut sheet open while the key repeats", () => {
    render(<Host />);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", cancelable: true })); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", repeat: true, cancelable: true })); });
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  });
});
