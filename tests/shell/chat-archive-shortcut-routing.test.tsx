// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatArchiveFeedback } from "../../packages/ui/src/chat/ChatArchiveFeedback";
import { useGlobalShortcuts } from "../../shell/src/hooks/useGlobalShortcuts";
import { useCommandStore } from "../../shell/src/stores/commands";

const commandsBefore = useCommandStore.getState().commands;
const shellUndo = vi.fn();
const restore = vi.fn();
const notice = { label: "Archived planning", chatTitle: "Planning", chats: [{ chatId: "chat_planning" }] };
function ShellKeyboardOwner() { useGlobalShortcuts(vi.fn()); return null; }
beforeEach(() => {
  shellUndo.mockClear(); restore.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  useCommandStore.getState().register([{ id: "edit:undo", label: "Undo", group: "Edit", shortcut: "Cmd+Z", execute: shellUndo }]);
  // Desktop's shell owner mounts before the asynchronously loaded Chat window.
  render(<ShellKeyboardOwner/>);
});
afterEach(() => { cleanup(); useCommandStore.setState({ commands: commandsBefore }); });

it.each(["Control", "Meta"])("routes %s-Z to active Chat confirmation before the shell Edit Undo command", modifier => {
  render(<div data-chat-notification-host><button>Chat window</button>
    <ChatArchiveFeedback notice={notice} onUndo={restore}/>
  </div>);
  fireEvent.keyDown(screen.getByRole("button", { name: "Chat window" }), { key: "z", ctrlKey: modifier === "Control", metaKey: modifier === "Meta" });
  const dialog = screen.getByRole("dialog", { name: "Undo archive?" });
  expect(shellUndo).not.toHaveBeenCalled(); expect(restore).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(restore).not.toHaveBeenCalled();
});

it("keeps text Undo and the shell fallback when Chat cannot claim the shortcut", () => {
  const view = render(<div data-chat-notification-host><textarea aria-label="Draft"/>
    <ChatArchiveFeedback notice={notice} onUndo={restore}/>
  </div>);
  expect(fireEvent.keyDown(screen.getByRole("textbox"), { key: "z", metaKey: true })).toBe(true);
  expect(shellUndo).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<button>Other app</button>);
  fireEvent.keyDown(screen.getByRole("button", { name: "Other app" }), { key: "z", metaKey: true });
  expect(shellUndo).toHaveBeenCalledOnce();
});
