// @vitest-environment jsdom

import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ chat: true, voice: true, script: "happy" as "happy" | "denied" | "unavailable" | "error", disposed: 0 }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_voice" && flags.voice,
}));
vi.mock("../../packages/ui/src/speech/chat-dictation-fixture", async (original) => {
  const actual = await original<typeof import("../../packages/ui/src/speech/chat-dictation-fixture")>();
  return { ...actual, createChatDictationFixture: () => {
    const fixture = actual.createChatDictationFixture(flags.script);
    return { ...fixture, dispose: () => { flags.disposed += 1; fixture.dispose(); } };
  } };
});

const { SharedChatComposer } = await import("../../desktop/src/renderer/src/features/chat/SharedChatComposer");

const seen: string[] = [];
function StudioDraft({ initial, onSubmit }: { initial: string; onSubmit: () => void }) {
  const [value, setValue] = useState(initial);
  return <SharedChatComposer value={value} onChange={(next) => { seen.push(next); setValue(next); }} onSubmit={onSubmit} busy={false}
    catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()}
    instanceLocked={false} canSubmit={Boolean(value.trim())} />;
}

const editor = () => screen.getByRole("textbox", { name: "Message chat", hidden: true });
const ctrlE = { key: "e", code: "KeyE", ctrlKey: true };

beforeEach(() => { Object.assign(flags, { chat: true, voice: true, script: "happy", disposed: 0 }); seen.length = 0; });
afterEach(cleanup);

describe("Electron Desktop Studio Chat dictation (Figma 18.2)", () => {
  // Fault: releasing ⌘E sends the draft instead of leaving the words to edit.
  it("releasing Mod+E inserts the transcript into the draft and does not send", () => {
    const onSubmit = vi.fn();
    render(<StudioDraft initial="Keep this. " onSubmit={onSubmit} />);
    fireEvent.keyDown(editor(), ctrlE);
    expect(screen.getByText("Listening · 0:00")).toBeTruthy();
    expect(editor().closest("[hidden]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Choose model and provider" })).toBeNull();
    fireEvent.keyUp(document.activeElement!, ctrlE);
    expect(seen.at(-1)).toBe("Keep this. Add a retry helper");
    expect(editor().closest("[hidden]")).toBeNull();
    expect(editor().contains(document.activeElement)).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: the transcript replaces the whole draft or lands at the end instead of the owner's selection.
  it("replaces only the selected words", async () => {
    render(<StudioDraft initial="Before old after" onSubmit={vi.fn()} />);
    const text = editor().querySelector("p")?.firstChild?.firstChild ?? editor().querySelector("p")?.firstChild;
    expect(text?.nodeType).toBe(Node.TEXT_NODE);
    editor().focus();
    const range = document.createRange();
    range.setStart(text!, 7);
    range.setEnd(text!, 10);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    // jsdom never fires the selectionchange that follows Lexical's own DOM selection writes, so Lexical's
    // module-wide "skip the next one" flag can still be set from an earlier test: send it twice.
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      document.dispatchEvent(new Event("selectionchange"));
      await Promise.resolve();
    });
    fireEvent.keyDown(editor(), ctrlE);
    fireEvent.keyUp(document.activeElement!, ctrlE);
    expect(seen.at(-1)).toBe("Before Add a retry helper after");
  });

  // Fault: Cancel clears the unsent draft.
  it.each(["Escape", "Cancel"])("%s leaves the draft exactly as it was", (how) => {
    render(<StudioDraft initial="My unsent draft" onSubmit={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
    expect(screen.getByLabelText("Dictation preview")).toBeTruthy();
    if (how === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "Cancel dictation" }));
    fireEvent.pointerUp(document);
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
    expect(seen).toEqual([]);
    expect(editor().textContent).toBe("My unsent draft");
    expect(editor().contains(document.activeElement)).toBe(true);
  });

  // Fault: the 18.2 mic replaces today's Studio mic while a flag is off.
  it.each([["voice", { voice: false }], ["Studio Chat", { chat: false }]])("keeps today's mic when the %s flag is off", (_flag, off) => {
    Object.assign(flags, off);
    render(<StudioDraft initial="abc" onSubmit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Start dictation" })).toBeNull();
    if (flags.chat) expect(screen.getByRole("button", { name: "Dictation unavailable" })).toBeTruthy();
    fireEvent.keyDown(editor(), ctrlE);
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
  });

  // Fault: a refused or broken microphone edits the draft.
  it.each(["denied", "unavailable", "error"] as const)("shows the %s state and keeps the draft", (script) => {
    flags.script = script;
    render(<StudioDraft initial="Draft stays" onSubmit={vi.fn()} />);
    fireEvent.keyDown(editor(), ctrlE);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(Boolean(screen.queryByRole("button", { name: "Try again" }))).toBe(script !== "denied");
    fireEvent.keyUp(editor(), ctrlE);
    expect(seen).toEqual([]);
    expect(editor().closest("[hidden]")).toBeNull();
  });

  // Fault: the fixture keeps ticking after the composer closes.
  it("disposes the dictation source on unmount", () => {
    vi.useFakeTimers();
    const view = render(<StudioDraft initial="" onSubmit={vi.fn()} />);
    fireEvent.keyDown(editor(), ctrlE);
    act(() => vi.advanceTimersByTime(1000));
    view.unmount();
    expect(flags.disposed).toBe(1);
    vi.useRealTimers();
  });
});
