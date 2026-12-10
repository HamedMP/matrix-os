// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatTurnMenu, MessageActionBar } from "@matrix-os/ui";

// Figma 5.12 `3067:21821` turn menu: Revert to this turn, Fork side chat and Copy on a user turn. Its keys are
// menu-local (integration lead + WS-3): they act only while the turn has focus or its menu is open, never globally,
// so ⌘⇧F stays Search all output (3b.12) and ⌘C stays system copy everywhere else. jsdom is not macOS: Ctrl forms.

afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); });

function renderTurn() {
  const actions = { onRevert: vi.fn(), onForkSide: vi.fn(), onCopy: vi.fn(async () => {}) };
  render(
    <>
      <p>Outside the turn</p>
      <ChatTurnMenu {...actions}>
        <MessageActionBar onFork={() => {}} onRewind={() => {}} onReply={() => {}} />
      </ChatTurnMenu>
    </>,
  );
  return actions;
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Turn actions" }), { key: "Enter" });
  return screen.getByRole("menu", { name: "Turn actions" });
}

// Fault: the menu drifted from 5.12's three items, or showed the keys in another format than the shared one.
it("offers Revert to this turn, Fork side chat and Copy with their keys as display text", () => {
  renderTurn();
  const menu = openMenu();
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Revert to this turnCtrl+Backspace", "Fork side chatCtrl+Shift+F", "CopyCtrl+C",
  ]);
});

it("runs each item's action from the menu", async () => {
  const actions = renderTurn();
  fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /Revert to this turn/ }));
  expect(actions.onRevert).toHaveBeenCalledExactlyOnceWith("menu");
  fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /Fork side chat/ }));
  expect(actions.onForkSide).toHaveBeenCalledOnce();
  const copy = within(openMenu()).getByRole("menuitem", { name: /Copy/ });
  await act(async () => { fireEvent.click(copy); });
  expect(actions.onCopy).toHaveBeenCalledOnce();
});

// Fault: the keys did nothing with the turn focused, or did not work inside the open menu.
it("handles the keys while the turn has focus or its menu is open", async () => {
  const actions = renderTurn();
  const rewind = screen.getByRole("button", { name: "Rewind" });
  rewind.focus();
  fireEvent.keyDown(rewind, { key: "Backspace", ctrlKey: true });
  // The host tells a keyboard revert (it toasts with Undo) from a menu pick (it keeps today's marker only).
  expect(actions.onRevert).toHaveBeenCalledExactlyOnceWith("keyboard");
  fireEvent.keyDown(rewind, { key: "F", ctrlKey: true, shiftKey: true });
  expect(actions.onForkSide).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.keyDown(rewind, { key: "c", ctrlKey: true }); });
  expect(actions.onCopy).toHaveBeenCalledOnce();

  const menu = openMenu();
  fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0]!, { key: "Backspace", ctrlKey: true });
  expect(actions.onRevert).toHaveBeenCalledTimes(2);
});

// Fault: a global binding shadowed Search all output (⌘⇧F) or Revert fired from anywhere in the window.
it("ignores the keys outside the turn: no window or document binding", () => {
  const actions = renderTurn();
  const outside = screen.getByText("Outside the turn");
  for (const target of [window, document.body, outside] as const) {
    const shiftF = fireEvent.keyDown(target, { key: "F", ctrlKey: true, shiftKey: true });
    const back = fireEvent.keyDown(target, { key: "Backspace", ctrlKey: true });
    const copy = fireEvent.keyDown(target, { key: "c", ctrlKey: true });
    expect([shiftF, back, copy]).toEqual([true, true, true]);
  }
  expect(actions.onForkSide).not.toHaveBeenCalled();
  expect(actions.onRevert).not.toHaveBeenCalled();
  expect(actions.onCopy).not.toHaveBeenCalled();
});

// Fault: the turn's Copy key took ⌘C from a text selection the owner made.
it("leaves Ctrl+C to the system while text is selected and the menu is closed", () => {
  const actions = renderTurn();
  const rewind = screen.getByRole("button", { name: "Rewind" });
  rewind.focus();
  window.getSelection()!.selectAllChildren(screen.getByText("Outside the turn"));
  expect(window.getSelection()!.isCollapsed).toBe(false);
  const notPrevented = fireEvent.keyDown(rewind, { key: "c", ctrlKey: true });
  expect(notPrevented).toBe(true);
  expect(actions.onCopy).not.toHaveBeenCalled();
});

it("leaves out items without a handler", () => {
  render(<ChatTurnMenu onCopy={() => {}}><span>turn</span></ChatTurnMenu>);
  expect(within(openMenu()).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["CopyCtrl+C"]);
});
