// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatArchiveFeedback } from "../../packages/ui/src/chat/ChatArchiveFeedback";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);
const notice = { label: "Archived 2 chats in Design", chats: [{chatId:"chat_a"},{chatId:"chat_b"}] };

it.each(["ctrlKey", "metaKey"])("confirms archive Undo while an archive selection checkbox has focus (%s)", modifier => {
  const onUndo = vi.fn();
  render(<div data-chat-notification-host><ChatArchiveFeedback notice={notice} onUndo={onUndo}/>
    <input type="checkbox" aria-label="Select archived chat"/>
  </div>);
  const checkbox = screen.getByRole("checkbox", { name: "Select archived chat" });
  checkbox.focus();
  expect(fireEvent.keyDown(checkbox, { key: "z", [modifier]: true })).toBe(false);
  expect(screen.getByRole("dialog", { name: "Undo archive?" })).toBeTruthy();
  expect(onUndo).not.toHaveBeenCalled();
});

it.each(["input", "textarea", "contenteditable", "terminal", "editor", "modal", "menu", "another window"])("preserves %s keyboard ownership", target => {
  const onUndo = vi.fn();
  const {container} = render(<>
    <div data-chat-notification-host><ChatArchiveFeedback notice={notice} onUndo={onUndo}/>
      {target === "input" ? <input data-testid="owner"/> : target === "textarea" ? <textarea data-testid="owner"/>
        : target === "contenteditable" ? <div contentEditable data-testid="owner"/>
        : target === "terminal" ? <div className="xterm" data-testid="owner" tabIndex={0}/>
        : target === "editor" ? <div className="cm-editor" data-testid="owner" tabIndex={0}/>
        : target === "menu" ? <div role="menu" data-state="open" data-testid="owner"/>
        : target === "modal" ? <div role="dialog" aria-modal="true" data-testid="owner"/> : null}
    </div>
    {target === "another window" ? <div data-chat-notification-host><button data-testid="owner">Other app</button></div> : null}
  </>);
  const owner = container.querySelector('[data-testid="owner"]')!;
  expect(fireEvent.keyDown(owner, {key:"z",ctrlKey:true})).toBe(true);
  expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
  expect(onUndo).not.toHaveBeenCalled();
});

it("names a bulk archive, cancels with Escape, and ignores an inactive Chat window", () => {
  const onUndo = vi.fn();
  const {rerender} = render(<ChatArchiveFeedback notice={notice} onUndo={onUndo}/>);
  fireEvent.keyDown(window,{key:"z",metaKey:true});
  const dialog = screen.getByRole("dialog",{name:"Undo archive?"});
  expect(dialog.textContent).toContain("Restore 2 archived chats to their previous locations?");
  fireEvent(dialog, new Event("cancel",{cancelable:true}));
  expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
  rerender(<ChatArchiveFeedback notice={notice} enabled={false} onUndo={onUndo}/>);
  fireEvent.keyDown(window,{key:"z",metaKey:true});
  expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
  expect(onUndo).not.toHaveBeenCalled();
});

it("shows the confirmation in the Chat window when its sidebar is collapsed", () => {
  const {container} = render(<div data-chat-notification-host><div hidden>
    <ChatArchiveFeedback notice={notice} onUndo={vi.fn()}/>
  </div></div>);
  fireEvent.keyDown(window,{key:"z",metaKey:true});
  const dialog = screen.getByRole("dialog",{name:"Undo archive?"});
  expect(dialog.parentElement).toBe(container.querySelector("[data-chat-notification-host]"));
});
