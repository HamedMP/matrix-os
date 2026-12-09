// @vitest-environment jsdom
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatDictationEditorSlot,
  ChatDictationMicButton,
  createTextareaDictationPort,
  insertDictatedText,
  useChatDictation,
  type ChatDictationSource,
} from "../../../packages/ui/src/chat/ChatDictationComposer";
import { createChatDictationFixture } from "../../../packages/ui/src/speech/chat-dictation";

afterEach(() => { cleanup(); vi.useRealTimers(); });

/** A textarea host in miniature: Enter submits, the hook only ever edits the draft. */
function Host({ source, onSubmit = vi.fn(), initial = "Before old after", enabled = true }: {
  source: ChatDictationSource; onSubmit?: (text: string) => void; initial?: string; enabled?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [port] = useState(() => createTextareaDictationPort({ textarea: () => textarea.current, write: (text) => setDraft(text) }));
  const dictation = useChatDictation({ enabled, source, draft: port });
  return <form onSubmit={(event) => { event.preventDefault(); onSubmit(draft); }}>
    <ChatDictationEditorSlot dictation={dictation}>
      <textarea ref={textarea} aria-label="Message chat" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
    </ChatDictationEditorSlot>
    {dictation?.active ? null : dictation ? <ChatDictationMicButton dictation={dictation} /> : <button type="button">Today's mic</button>}
  </form>;
}

const box = () => screen.getByRole("textbox", { name: "Message chat", hidden: true }) as HTMLTextAreaElement;
const select = (start: number, end = start) => { box().focus(); box().setSelectionRange(start, end); };
const ctrlE = { key: "e", code: "KeyE", ctrlKey: true };

describe("insertDictatedText", () => {
  // Fault: the transcript overwrites the draft or lands at the end instead of the caret.
  it("inserts at the caret and replaces only the selection", () => {
    expect(insertDictatedText("Hello world", { start: 6, end: 6 }, "big ")).toEqual({ text: "Hello big world", selection: { start: 10, end: 10 } });
    expect(insertDictatedText("Before old after", { start: 7, end: 10 }, "new")).toEqual({ text: "Before new after", selection: { start: 10, end: 10 } });
    expect(insertDictatedText("abc", { start: 9, end: 2 }, "X")).toEqual({ text: "abX", selection: { start: 3, end: 3 } });
  });
});

describe("useChatDictation", () => {
  // Fault: releasing ⌘E sends the message or loses the words around the selection.
  it("hold Mod+E then release replaces only the selection and never submits", () => {
    const onSubmit = vi.fn();
    render(<Host source={createChatDictationFixture()} onSubmit={onSubmit} />);
    select(7, 10);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.getByText("Listening · 0:00")).toBeTruthy();
    expect(box().closest("[hidden]")).toBeTruthy();
    fireEvent.keyUp(document.activeElement!, ctrlE);
    expect(box().value).toBe("Before Add a retry helper after");
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe("Before Add a retry helper".length);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: on macOS the E keyup never arrives while ⌘ is held, so releasing ⌘ must finish too.
  it("finishes when the modifier is released first", () => {
    render(<Host source={createChatDictationFixture()} initial="" />);
    select(0);
    fireEvent.keyDown(box(), ctrlE);
    fireEvent.keyUp(document.activeElement!, { key: "Control", code: "ControlLeft" });
    expect(box().value).toBe("Add a retry helper");
  });

  // Fault: Escape or Cancel discards the owner's draft or drops the caret.
  it.each(["Escape", "Cancel"])("%s restores the exact draft and caret", (how) => {
    render(<Host source={createChatDictationFixture()} />);
    select(7, 10);
    fireEvent.keyDown(box(), ctrlE);
    if (how === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "Cancel dictation" }));
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
    expect(box().value).toBe("Before old after");
    expect(document.activeElement).toBe(box());
    expect([box().selectionStart, box().selectionEnd]).toEqual([7, 10]);
    fireEvent.keyUp(box(), ctrlE);
    expect(box().value).toBe("Before old after");
  });

  // Fault: press-and-hold on the mic does nothing, or a tap finishes before the owner speaks.
  it("press-and-hold on the mic listens until release; a tap keeps listening until Finish", () => {
    vi.useFakeTimers();
    const onSubmit = vi.fn();
    render(<Host source={createChatDictationFixture()} initial="" onSubmit={onSubmit} />);
    select(0);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("Listening · 0:03")).toBeTruthy();
    fireEvent.pointerUp(document);
    expect(box().value).toBe("Add a retry helper to the reconnect test");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
    fireEvent.pointerUp(document);
    expect(screen.getByText("Listening · 0:00")).toBeTruthy();
    act(() => vi.advanceTimersByTime(7000));
    fireEvent.click(screen.getByRole("button", { name: "Finish dictation" }));
    expect(box().value).toBe("Add a retry helper to the reconnect testAdd a retry helper to the reconnect test and run it twenty times");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: a failed microphone shows nothing, or its message wipes the draft.
  it.each(["denied", "unavailable", "error"] as const)("shows the %s state without touching the draft", (script) => {
    render(<Host source={createChatDictationFixture(script)} />);
    select(3);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(box().closest("[hidden]")).toBeNull();
    if (script === "denied") expect(screen.queryByRole("button", { name: "Microphone settings" })).toBeNull();
    else fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.keyUp(document.activeElement!, ctrlE);
    expect(box().value).toBe("Before old after");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box().value).toBe("Before old after");
  });

  // Fault: with the feature off the shortcut still listens or the pill shows.
  it("does nothing when disabled", () => {
    render(<Host source={createChatDictationFixture()} enabled={false} />);
    select(0);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
    expect(screen.getByRole("button", { name: "Today's mic" })).toBeTruthy();
  });

  // Fault: the fixture keeps ticking after the composer unmounts.
  it("disposes the source on unmount", () => {
    const source = createChatDictationFixture();
    const dispose = vi.spyOn(source, "dispose");
    const view = render(<Host source={source} />);
    select(0);
    fireEvent.keyDown(box(), ctrlE);
    view.unmount();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(source.view().state).toBe("idle");
  });
});
