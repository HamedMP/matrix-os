// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ chat: true as boolean | null, voice: true, script: "happy" as "happy" | "denied" | "unavailable" | "error", disposed: 0 }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flags.chat }));
vi.mock("../../shell/src/components/studio/use-shell-studio-flags", () => ({ useShellFlagLookup: () => (flag: string) => flag === "studio_v2_voice" && flags.voice }));
vi.mock("../../packages/ui/src/speech/chat-dictation-fixture", async (original) => {
  const actual = await original<typeof import("../../packages/ui/src/speech/chat-dictation-fixture")>();
  return { ...actual, createChatDictationFixture: () => {
    const fixture = actual.createChatDictationFixture(flags.script);
    return { ...fixture, dispose: () => { flags.disposed += 1; fixture.dispose(); } };
  } };
});

const { ChatInput } = await import("../../shell/src/components/chat/ChatInput");
const { useChatComposerDraft } = await import("../../shell/src/components/chat/useChatComposerDraft");

function Composer({ onSubmit, studio = true }: { onSubmit: React.ComponentProps<typeof ChatInput>["onSubmit"]; studio?: boolean }) {
  const composer = useChatComposerDraft("new", "owner-1");
  return <ChatInput composer={composer} scope="new" permissionMode="supervised" connected busy={false}
    onSubmit={onSubmit} attachmentsEnabled={false} {...(studio ? { studio: {} } : {})} />;
}

const box = () => screen.getByRole("textbox", { name: "Message chat", hidden: true }) as HTMLTextAreaElement;
const ctrlE = { key: "e", code: "KeyE", ctrlKey: true };
function draft(text: string, start: number, end = start) {
  fireEvent.change(box(), { target: { value: text } });
  box().focus();
  box().setSelectionRange(start, end);
}

beforeEach(() => { Object.assign(flags, { chat: true, voice: true, script: "happy", disposed: 0 }); });
afterEach(cleanup);

describe("Web Studio Chat dictation (Figma 18.2)", () => {
  // Fault: releasing ⌘E sends the message, or overwrites words outside the selection.
  it("releasing Mod+E puts the transcript in place of the selection and does not send", () => {
    const onSubmit = vi.fn(async () => true);
    render(<Composer onSubmit={onSubmit} />);
    draft("Before old after", 7, 10);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.getByText("Listening · 0:00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyUp(document.activeElement!, ctrlE);
    expect(box().value).toBe("Before Add a retry helper after");
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe("Before Add a retry helper".length);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: Escape loses the unsent draft or its caret.
  it("Escape keeps the exact draft and caret", () => {
    render(<Composer onSubmit={vi.fn()} />);
    draft("Keep this draft", 5, 9);
    fireEvent.keyDown(box(), ctrlE);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
    expect(box().value).toBe("Keep this draft");
    expect(document.activeElement).toBe(box());
    expect([box().selectionStart, box().selectionEnd]).toEqual([5, 9]);
  });

  // Fault: the pill or the new mic leaks into the composer while a flag is off.
  it.each([
    ["the voice flag is off", { voice: false }],
    ["the Studio Chat flag is off", { chat: false }],
    ["the Studio Chat flag is loading", { chat: null }],
  ])("keeps today's mic when %s", (_label, off) => {
    Object.assign(flags, off);
    render(<Composer onSubmit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Start dictation" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Start voice input|Dictation unavailable/ })).toBeTruthy();
    draft("abc", 3);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
    expect(box().value).toBe("abc");
  });

  it("keeps the shipped composer outside Studio", () => {
    render(<Composer onSubmit={vi.fn()} studio={false} />);
    expect(screen.queryByRole("button", { name: "Start dictation" })).toBeNull();
    draft("abc", 3);
    fireEvent.keyDown(box(), ctrlE);
    expect(screen.queryByLabelText("Dictation preview")).toBeNull();
  });

  // Fault: a refused or broken microphone wipes or edits the draft.
  it.each(["denied", "unavailable", "error"] as const)("shows the %s state with the draft untouched", (script) => {
    flags.script = script;
    render(<Composer onSubmit={vi.fn()} />);
    draft("Draft stays", 5);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
    fireEvent.pointerUp(document);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(Boolean(screen.queryByRole("button", { name: "Try again" }))).toBe(script !== "denied");
    expect(box().closest("[hidden]")).toBeNull();
    expect(box().value).toBe("Draft stays");
  });

  // Fault: the listening fixture keeps ticking after the composer closes.
  it("disposes the dictation source when the composer unmounts", () => {
    vi.useFakeTimers();
    const view = render(<Composer onSubmit={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
    act(() => vi.advanceTimersByTime(1000));
    view.unmount();
    expect(flags.disposed).toBe(1);
    vi.useRealTimers();
  });
});
