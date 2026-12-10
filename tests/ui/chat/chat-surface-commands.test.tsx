// @vitest-environment jsdom
// Outcome (Figma 3b.12, WS-5): the shortcut sheet lists the Chat keys that work in the focused Chat composer, with this
// platform's keys, and the keys act only there. Faults detected: Chat keys missing from the sheet or listed while no
// Chat is focused; the shell's chord dispatch running a Chat key from a terminal; Escape stopping a run while a menu
// or popover is open or from outside the composer; the palette offering the "@" hint; re-registration on every render.
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ShortcutSheet, shortcutEntries, studioCommandForEvent, studioCommands, useStudioCommandItems,
} from "../../../packages/ui/src/studio/index";
import { ChatApprovalDockProvider } from "../../../packages/ui/src/chat/chat-approval-dock";
import { ChatSurfaceKeyScope } from "../../../packages/ui/src/chat/ChatSurfaceKeyScope";
import { useChatSurfaceCommands, useNewChatCommand } from "../../../packages/ui/src/chat/chat-surface-commands";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); studioCommands.clear(); });

function HostCommands() {
  useChatSurfaceCommands();
  return null;
}

/** A host (one `useChatSurfaceCommands`) with one Chat composer region, a terminal and a side chat beside it. */
function Host({ enabled = true, stop, openModelPicker, dock = true, popupOpen = false }: {
  enabled?: boolean; stop?: () => void; openModelPicker?: () => void; dock?: boolean; popupOpen?: boolean;
}) {
  const surface = (
    <ChatSurfaceKeyScope enabled={enabled} stop={stop} openModelPicker={openModelPicker}>
      <div data-slot="chat-composer">
        <textarea aria-label="Message chat" />
        <button type="button" aria-haspopup="dialog" aria-expanded={popupOpen}>Permission mode</button>
        <div role="menu" aria-label="Turn actions"><button type="button" role="menuitem">Copy</button></div>
      </div>
    </ChatSurfaceKeyScope>
  );
  return (
    <>
      <HostCommands />
      {dock ? <ChatApprovalDockProvider studio>{surface}</ChatApprovalDockProvider> : surface}
      <div data-terminal="" tabIndex={0} aria-label="Terminal" />
      <aside aria-label="Side chat"><textarea aria-label="Ask side chat" /></aside>
    </>
  );
}

const chatEntries = (mac: boolean) => shortcutEntries(studioCommands.list(), "", [], mac)
  .filter((entry) => entry.group === "Chat" || entry.group === "Attention" || entry.group === "Tabs" && /chat/i.test(entry.title))
  .map(({ group, title, shortcut }) => ({ group, title, shortcut }));

describe("Chat keys in the shortcut sheet (Figma 3b.12)", () => {
  it("lists Stop, Model picker and Mention under Chat, leaving approval to the host", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    expect(chatEntries(true)).toEqual([
      { group: "Chat", title: "Stop", shortcut: "Escape" },
      { group: "Chat", title: "Model picker", shortcut: "Mod+Shift+M" },
      { group: "Chat", title: "Mention", shortcut: "@" },
    ]);
    cleanup();
    platform.mockReturnValue("Linux x86_64");
    render(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    expect(chatEntries(false).map((entry) => entry.shortcut)).toEqual(["Escape", "Ctrl+Alt+Shift+M", "@"]);
    platform.mockRestore();
  });

  it("shows Chat keys on the sheet without adding a separate approval shortcut", () => {
    render(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    render(<ShortcutSheet open onClose={() => undefined} isFlagOn={() => true} />);
    const keys = (group: string, title: string) => {
      const row = [...screen.getByRole("region", { name: group }).querySelectorAll(".st-shortcut-row")].find((el) => el.textContent?.startsWith(title))!;
      return [...row.querySelectorAll(".st-kbd")].map((el) => el.textContent);
    };
    // jsdom is not macOS.
    expect(keys("Chat", "Stop")).toEqual(["Esc"]);
    expect(keys("Chat", "Model picker")).toEqual(["Ctrl", "Alt", "Shift", "M"]);
    expect(keys("Chat", "Mention")).toEqual(["@"]);
    expect(screen.queryByText("Approve")).toBeNull();
  });

  it("lists nothing while no Chat is focused and drops the entries when the Chat tab is left", () => {
    const view = render(<Host enabled={false} stop={vi.fn()} openModelPicker={vi.fn()} />);
    expect(chatEntries(true)).toEqual([]);
    view.rerender(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    expect(chatEntries(true)).toHaveLength(3);
    view.rerender(<Host enabled={false} stop={vi.fn()} openModelPicker={vi.fn()} />);
    expect(chatEntries(true)).toEqual([]);
    view.rerender(<Host dock={false} />);
    expect(chatEntries(true).map((entry) => entry.title)).toEqual(["Stop", "Mention"]);
  });

  it("registers again only when the offered entries change, not on a re-render or a new run", () => {
    const register = vi.spyOn(studioCommands, "register");
    const view = render(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    const first = register.mock.calls.length;
    view.rerender(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    view.rerender(<Host stop={undefined} openModelPicker={vi.fn()} />);
    expect(register.mock.calls.length).toBe(first);
    view.rerender(<Host stop={vi.fn()} />);
    expect(register.mock.calls.length).toBeGreaterThan(first);
    register.mockRestore();
  });

  it("keeps the @ hint out of the palette and runs Stop and Model picker from it on the focused Chat", () => {
    const stop = vi.fn();
    const openModelPicker = vi.fn();
    render(<Host stop={stop} openModelPicker={openModelPicker} />);
    const { result } = renderHook(() => useStudioCommandItems(() => true));
    const ids = result.current.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(["command:chat.stop", "command:chat.model-picker"]));
    expect(ids).not.toContain("command:chat.mention");
    expect(ids).not.toContain("command:attention.approve");
    result.current.find((item) => item.id === "command:chat.stop")!.run({ split: false });
    result.current.find((item) => item.id === "command:chat.model-picker")!.run({ split: false });
    expect(stop).toHaveBeenCalledOnce();
    expect(openModelPicker).toHaveBeenCalledOnce();
  });

  it("is never run by the shell's chord dispatch, so a terminal keeps the keys", () => {
    render(<Host stop={vi.fn()} openModelPicker={vi.fn()} />);
    const chord = (code: string, key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) =>
      ({ code, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
    expect(studioCommandForEvent(chord("KeyM", "M", { ctrlKey: true, altKey: true, shiftKey: true }), studioCommands.list(), () => true, false)).toBeNull();
    expect(studioCommandForEvent(chord("KeyM", "m", { metaKey: true, shiftKey: true }), studioCommands.list(), () => true, true)).toBeNull();
    expect(studioCommandForEvent(chord("Enter", "Enter", { ctrlKey: true }), studioCommands.list(), () => true, false)).toBeNull();
  });
});

describe("New chat in the Studio keymap", () => {
  const keyN = { code: "KeyN", key: "n", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

  it.each([["MacIntel", true, "Meta+N"], ["Linux x86_64", false, "Ctrl+N"]] as const)(
    "opens a draft from the Electron Studio chord on %s, even without an active Chat",
    (platform, mac, shortcut) => {
      const navigatorPlatform = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      try {
        const newChat = vi.fn();
        const view = renderHook(() => useNewChatCommand("electron", newChat));
        expect(chatEntries(mac)).toContainEqual({ group: "Tabs", title: "New chat", shortcut });
        const chord = { ...keyN, metaKey: mac, ctrlKey: !mac };
        const command = studioCommandForEvent(chord, studioCommands.list(), () => true, mac);
        expect(command?.id).toBe("tabs.new-chat");
        command?.run();
        expect(newChat).toHaveBeenCalledOnce();
        expect(studioCommandForEvent({ ...chord, shiftKey: true }, studioCommands.list(), () => true, mac)).toBeNull();
        view.unmount();
        expect(studioCommands.get("tabs.new-chat")).toBeUndefined();
      } finally {
        navigatorPlatform.mockRestore();
      }
    },
  );

  it("shows the Web shortcut while leaving dispatch with the Web keyboard listener", () => {
    renderHook(() => useNewChatCommand("web", vi.fn()));
    expect(chatEntries(false)).toContainEqual({ group: "Tabs", title: "New chat", shortcut: "Alt+Shift+N" });
    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true, shiftKey: true }]) {
      expect(studioCommandForEvent({ ...keyN, ...mods }, studioCommands.list(), () => true, false)).toBeNull();
    }
  });
});

describe("Chat keys act only in the focused Chat composer", () => {
  const modelPickerKey = { key: "M", code: "KeyM", ctrlKey: true, altKey: true, shiftKey: true };

  it("Esc in the composer stops the active run; with no run it passes on", () => {
    const stop = vi.fn();
    const view = render(<Host stop={stop} />);
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), { key: "Escape" })).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
    view.rerender(<Host />);
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), { key: "Escape" })).toBe(true);
  });

  it("Esc closes an open menu or popover first and never stops the run then", () => {
    const stop = vi.fn();
    const view = render(<Host stop={stop} popupOpen />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), { key: "Escape" });
    view.rerender(<Host stop={stop} />);
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), { key: "Escape" });
    // A composer menu that handled Escape (the @ or / picker) marks it handled.
    const textarea = screen.getByRole("textbox", { name: "Message chat" });
    const dismiss = (event: KeyboardEvent) => event.preventDefault();
    textarea.addEventListener("keydown", dismiss);
    fireEvent.keyDown(textarea, { key: "Escape" });
    textarea.removeEventListener("keydown", dismiss);
    fireEvent.keyDown(textarea, { key: "Escape", isComposing: true });
    expect(stop).not.toHaveBeenCalled();
  });

  it("Esc and the model picker key do nothing from the terminal or the side chat, and leave the key to them", () => {
    const stop = vi.fn();
    const openModelPicker = vi.fn();
    render(<Host stop={stop} openModelPicker={openModelPicker} />);
    for (const target of [screen.getByLabelText("Terminal"), screen.getByRole("textbox", { name: "Ask side chat" })]) {
      expect(fireEvent.keyDown(target, { key: "Escape" })).toBe(true);
      expect(fireEvent.keyDown(target, modelPickerKey)).toBe(true);
    }
    expect(stop).not.toHaveBeenCalled();
    expect(openModelPicker).not.toHaveBeenCalled();
  });

  it("the model picker key opens the picker from the composer, once per press, and nothing while the Chat is not focused", () => {
    const openModelPicker = vi.fn();
    const view = render(<Host openModelPicker={openModelPicker} />);
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), modelPickerKey)).toBe(false);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), { ...modelPickerKey, repeat: true });
    expect(openModelPicker).toHaveBeenCalledOnce();
    view.rerender(<Host enabled={false} openModelPicker={openModelPicker} />);
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), modelPickerKey)).toBe(true);
    expect(openModelPicker).toHaveBeenCalledOnce();
  });

  it("keeps one Chat's entries when another Chat tab takes focus in the same commit", () => {
    function Tabs() {
      const [first, setFirst] = useState(true);
      return (
        <>
          <HostCommands />
          <ChatSurfaceKeyScope enabled={first} openModelPicker={vi.fn()}><textarea aria-label="First" /></ChatSurfaceKeyScope>
          <ChatSurfaceKeyScope enabled={!first} openModelPicker={vi.fn()}><textarea aria-label="Second" /></ChatSurfaceKeyScope>
          <button type="button" onClick={() => setFirst((value) => !value)}>Switch</button>
        </>
      );
    }
    render(<Tabs />);
    expect(studioCommands.get("chat.model-picker")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(studioCommands.get("chat.model-picker")).toBeDefined();
  });
});
