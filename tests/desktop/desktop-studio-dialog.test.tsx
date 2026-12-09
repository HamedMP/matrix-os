// @vitest-environment jsdom
// WS-15 compatibility advisory host (requests/ws15-to-ws3-compatibility-advisory.md): a required advisory over
// Studio keeps the native titlebar draggable, keeps keyboard focus inside the dialog, and on dismissal returns
// focus to the element that had it (an open terminal's input), not <body>.
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopStudioDialog } from "@desktop/renderer/src/features/studio/DesktopStudioDialog";

afterEach(cleanup);

function Host() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <textarea aria-label="terminal input" />
      <button type="button" onClick={() => setOpen(true)}>show</button>
      <DesktopStudioDialog open={open} onClose={() => setOpen(false)} title="Update Matrix OS" description="This computer needs an update."
        footer={<button type="button" onClick={() => setOpen(false)}>Later</button>}>
        <p>Version rows</p>
      </DesktopStudioDialog>
    </>
  );
}

describe("DesktopStudioDialog", () => {
  it("keeps the titlebar draggable, shows Studio dialog content and holds focus inside", async () => {
    render(<Host />);
    act(() => { fireEvent.click(screen.getByRole("button", { name: "show" })); });
    const dialog = await screen.findByRole("dialog");
    expect(document.querySelector("[data-dialog-titlebar]")).not.toBeNull();
    expect(dialog).toHaveTextContent("Update Matrix OS");
    expect(dialog).toHaveTextContent("This computer needs an update.");
    expect(screen.getAllByRole("heading", { name: "Update Matrix OS" })).toHaveLength(1);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it("returns focus to the element focused before it opened (the terminal), on Escape or an action", async () => {
    render(<Host />);
    const input = screen.getByRole("textbox", { name: "terminal input" });
    input.focus();
    act(() => { openAdvisory(); });
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(input));

    input.focus();
    act(() => { openAdvisory(); });
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() => expect(document.activeElement).toBe(input));
  });
});

// Opens without moving focus first (a required advisory appears on its own, not from a click).
function openAdvisory() {
  const show = screen.getByRole("button", { name: "show" }) as HTMLButtonElement;
  show.click();
}
