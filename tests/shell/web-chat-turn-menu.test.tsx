// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebMessageActions } from "../../shell/src/components/chat/WebMessageActions";
import { WebChatBranchingContext, type WebChatBranching } from "../../shell/src/components/chat/web-chat-branching-context";
import { ShellNotificationStack } from "../../shell/src/components/ShellNotificationStack";

// Figma 5.12 turn menu on Web Studio Chat: user turns get Revert to this turn · Fork side chat · Copy, wired to the
// existing rewind, side chat and clipboard actions, with menu-local keys. The hover bar is 34.12's Fork · Rewind ·
// Reply · Copy: Side chat moved into the turn menu.

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const applied = {
  id: "rwd_keyboard01", chatId: "chat_1", throughMessageId: "msg_turn", throughSeq: 3, hiddenMessages: 2, revisionAfter: 9,
  status: "applied" as const, filesRestored: false, createdAt: "2026-12-10T10:00:00.000Z",
};

function renderActions(role: "user" | "assistant") {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const branching = {
    chatId: "chat_1", busyMessageId: null, rewindBusy: null, rewind: null, pendingRewindConfirm: null,
    errorFor: () => null, fork: vi.fn(async () => null), rewindTo: vi.fn(async () => applied), askSide: vi.fn(),
    undoRewind: vi.fn(async () => {}),
  } as unknown as WebChatBranching;
  render(
    <>
      <ShellNotificationStack />
      <WebChatBranchingContext.Provider value={branching}>
        <WebMessageActions messageId="msg_turn" messageText="Find why the reconnect test flakes" role={role} onOpenChat={() => {}} />
      </WebChatBranchingContext.Provider>
    </>,
  );
  return { branching, writeText };
}

const openMenu = () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "Turn actions" }), { key: "Enter" });
  return screen.getByRole("menu", { name: "Turn actions" });
};

// Fault: Web had no 5.12 turn menu, so a user turn could not be reverted to or forked into a side chat from the turn.
it("reverts to, forks a side chat from, and copies a user turn through the existing actions", async () => {
  const { branching, writeText } = renderActions("user");
  fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /Revert to this turn/ }));
  expect(branching.rewindTo).toHaveBeenCalledWith("msg_turn");
  fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /Fork side chat/ }));
  expect(branching.askSide).toHaveBeenCalledWith("msg_turn");
  const copy = within(openMenu()).getByRole("menuitem", { name: /Copy/ });
  await act(async () => { fireEvent.click(copy); });
  expect(writeText).toHaveBeenCalledWith("Find why the reconnect test flakes");
});

it("answers the menu keys while the turn's actions have focus", () => {
  const { branching } = renderActions("user");
  const fork = screen.getByRole("button", { name: "Fork" });
  fork.focus();
  fireEvent.keyDown(fork, { key: "Backspace", ctrlKey: true });
  expect(branching.rewindTo).toHaveBeenCalledWith("msg_turn");
  fireEvent.keyDown(fork, { key: "F", ctrlKey: true, shiftKey: true });
  expect(branching.askSide).toHaveBeenCalledWith("msg_turn");
  fireEvent.keyDown(document.body, { key: "F", ctrlKey: true, shiftKey: true });
  expect(branching.askSide).toHaveBeenCalledOnce();
});

// Fault: Side chat stayed in the hover bar beside the turn menu, or replies grew a turn menu.
it("keeps the hover bar to Fork · Rewind · Reply · Copy and the turn menu on user turns only", () => {
  renderActions("assistant");
  const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
  expect([...toolbar.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["Fork", "Rewind", "Reply", "Copy"]);
  expect(screen.queryByRole("button", { name: "Turn actions" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask on the side" })).toBeNull();
});

// Fault (UI review): a keyboard ⌘⌫ revert gave no feedback near the pointer-free user's eyes and no quick way back.
it("toasts a keyboard revert in the shared notification stack, and Undo undoes that rewind", async () => {
  const { branching } = renderActions("user");
  const fork = screen.getByRole("button", { name: "Fork" });
  fork.focus();
  await act(async () => { fireEvent.keyDown(fork, { key: "Backspace", ctrlKey: true }); });
  const stack = screen.getByTestId("shell-notification-stack");
  expect(within(stack).getByRole("status")).toHaveTextContent("Rewound 2 messages");
  await act(async () => { fireEvent.click(within(stack).getByRole("button", { name: "Undo" })); });
  expect(branching.undoRewind).toHaveBeenCalledWith(applied);
  expect(within(stack).queryByRole("status")).toBeNull();
});

// Fault: the toast also fired for a menu pick, which already shows the inline "Rewound N messages · Undo" marker.
it("keeps a menu-picked revert without a toast", async () => {
  const { branching } = renderActions("user");
  const revert = within(openMenu()).getByRole("menuitem", { name: /Revert to this turn/ });
  await act(async () => { fireEvent.click(revert); });
  expect(branching.rewindTo).toHaveBeenCalledWith("msg_turn");
  expect(within(screen.getByTestId("shell-notification-stack")).queryByRole("status")).toBeNull();
});
