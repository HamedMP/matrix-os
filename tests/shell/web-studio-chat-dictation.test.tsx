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
const { Conversation, ConversationContent } = await import("../../shell/src/components/ai-elements/conversation");
const { stubTranscriptLayout } = await import("../helpers/transcript-layout");

/** WebChatConversationColumn's shape: the stick-to-bottom transcript above the Studio composer. */
function ChatColumn({ onSubmit = vi.fn(async () => true) }: { onSubmit?: React.ComponentProps<typeof ChatInput>["onSubmit"] }) {
  return <div className="relative flex flex-1 flex-col min-h-0">
    <Conversation>
      <ConversationContent>
        {["m1", "m2", "m3", "m4"].map((id) => <div key={id} data-message-id={id}>{id}</div>)}
      </ConversationContent>
    </Conversation>
    <Composer onSubmit={onSubmit} />
  </div>;
}

function Composer({ onSubmit, studio = true }: { onSubmit: React.ComponentProps<typeof ChatInput>["onSubmit"]; studio?: boolean }) {
  const composer = useChatComposerDraft("new", "owner-1");
  return <ChatInput composer={composer} scope="new" permissionMode="supervised" connected busy={false}
    onSubmit={onSubmit} attachmentsEnabled={false} {...(studio ? { studio: {} } : {})} />;
}

const box = () => screen.getByRole("textbox", { name: "Message chat", hidden: true }) as HTMLTextAreaElement;
const ctrlE = { key: "e", code: "KeyE", ctrlKey: true };
const sends = () => screen.getAllByRole("button", { name: "Send" }) as HTMLButtonElement[];
const tapMic = () => {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Start dictation" }), { button: 0 });
  fireEvent.pointerUp(document);
};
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

  // Fault: listening drops Send, shows a second one, or leaves it on a row of its own under the pill; or Finish sends.
  it("keeps the one Send at the end of the listening row with its own enabled state, and Finish does not send", () => {
    const onSubmit = vi.fn(async () => true);
    render(<Composer onSubmit={onSubmit} />);
    draft("Ready to send", 13);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.disabled).toBe(false);
    tapMic();
    expect(screen.getByLabelText("Dictation preview")).toBeTruthy();
    expect(sends()).toHaveLength(1);
    const card = sends()[0]!.closest<HTMLElement>(".prompt-card")!;
    expect(card.hasAttribute("data-send-inline")).toBe(true);
    expect([...card.querySelectorAll('[data-slot="prompt-input-toolbar"] button')]).toEqual(sends());
    expect(sends()[0]!.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Finish dictation" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(box().value).toBe("Ready to sendAdd a retry helper");
    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.disabled).toBe(false);
    expect(card.hasAttribute("data-send-inline")).toBe(false);
  });

  describe("the transcript above", () => {
    beforeEach(() => {
      vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    // Fault: the taller listening card pushes the message being read out of place, on start, Finish or Escape.
    it.each(["Finish", "Escape"])("keeps a scrolled-up reader on the same message through start and %s", (how) => {
      const { container } = render(<ChatColumn />);
      const layout = stubTranscriptLayout(container);
      layout.scroller.scrollTop = 700;
      const before = layout.place("m2");
      tapMic();
      expect(layout.place("m2")).toBe(before);
      if (how === "Finish") fireEvent.click(screen.getByRole("button", { name: "Finish dictation" }));
      else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(screen.queryByLabelText("Dictation preview")).toBeNull();
      expect(layout.place("m2")).toBe(before);
    });

    // Fault: starting dictation at the live edge hides the newest words under the taller composer.
    it.each(["Finish", "Escape"])("stays pinned to the newest message through start and %s", (how) => {
      const { container } = render(<ChatColumn />);
      const layout = stubTranscriptLayout(container);
      layout.pinToEnd();
      tapMic();
      expect(layout.gap()).toBe(0);
      if (how === "Finish") fireEvent.click(screen.getByRole("button", { name: "Finish dictation" }));
      else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(layout.gap()).toBe(0);
    });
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
