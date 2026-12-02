// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { AlertDialogActions, type AlertDialogActionsProps } from "../../packages/ui/src/AlertDialogActions";
import { drawnKeys } from "./kbd-keys";

function setup(props: Partial<AlertDialogActionsProps> = {}, children?: React.ReactNode) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <div role="alertdialog" aria-label="Test">
      {children}
      <AlertDialogActions confirmLabel="Delete chat" platform="mac" onConfirm={onConfirm} onCancel={onCancel} {...props} />
    </div>,
  );
  return { onConfirm, onCancel, dialog: screen.getByRole("alertdialog"),
    confirm: screen.getByRole("button", { name: "Delete chat" }), cancel: screen.getByRole("button", { name: "Cancel" }) };
}

afterEach(cleanup);

describe("AlertDialogActions", () => {
  it("shows the keys without changing the button names", () => {
    const { confirm, cancel } = setup();
    expect(drawnKeys(confirm)).toEqual(["Enter"]);
    expect(drawnKeys(cancel)).toEqual(["Esc"]);
    // Characters such as U+21A9 render as emoji on macOS.
    expect(confirm.textContent).toBe("Delete chat");
    expect(confirm).toHaveAttribute("aria-keyshortcuts", "Enter");
  });

  it("focuses confirm and answers plain Return once", async () => {
    const { confirm, onConfirm } = setup();
    await waitFor(() => expect(confirm).toHaveFocus());
    expect(fireEvent.keyDown(confirm, { key: "Enter" })).toBe(false);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it.each([["mac", { metaKey: true }, ["Cmd", "Enter"]], ["other", { ctrlKey: true }, ["Ctrl", "Enter"]]] as const)(
    "needs the modifier for a permanent delete on %s", async (platform, modifier, keys) => {
      const { confirm, cancel, onConfirm } = setup({ permanent: true, platform });
      await waitFor(() => expect(cancel).toHaveFocus());
      expect(drawnKeys(confirm)).toEqual(keys);
      expect(fireEvent.keyDown(confirm, { key: "Enter" })).toBe(false);
      expect(onConfirm).not.toHaveBeenCalled();
      fireEvent.keyDown(cancel, { key: "Enter", ...modifier });
      expect(onConfirm).toHaveBeenCalledOnce();
    });

  it("ignores a held Return, so the key that opened the dialog cannot answer it", () => {
    const { confirm, onConfirm } = setup();
    expect(fireEvent.keyDown(confirm, { key: "Enter", repeat: true })).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("ignores Return while composing text", () => {
    const { onConfirm } = setup({}, <input aria-label="Name" />);
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter", isComposing: true });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each([{ busy: true }, { confirmDisabled: true }])("does nothing when %o", (props) => {
    const { dialog, onConfirm } = setup(props);
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("leaves Return to Cancel and other focused buttons", () => {
    const { cancel, onConfirm } = setup();
    expect(fireEvent.keyDown(cancel, { key: "Enter" })).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps focus in a type-to-confirm field", async () => {
    setup({ permanent: true }, <input aria-label="Name" autoFocus />);
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });

  it("shows the busy label and blocks both buttons", () => {
    render(<div role="alertdialog"><AlertDialogActions confirmLabel="Delete" busyLabel="Deleting…" busy onConfirm={vi.fn()} onCancel={vi.fn()} /></div>);
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });
});
