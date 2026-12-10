import { afterEach, expect, it, vi } from "vitest";
import { createStudioHost } from "../../../packages/ui/src/studio/registry/studio-host";
import {
  CHAT_COMPOSER_FOCUS_TTL_MS, pendingChatComposerFocus, requestChatComposerFocus, takeChatComposerFocus,
} from "../../../packages/ui/src/chat/chat-composer-focus";

// Inbox Reply (Figma 97.9): openTab(chat, { composerFocus: true }) records one composer-focus request that the chat
// surface takes once that chat is open. Requests are one bounded slot: newest wins, stale ones are dropped.

const chat = { kind: "chat" as const, computerId: "computer:primary", chatId: "chat_reply" };

afterEach(() => { takeChatComposerFocus(pendingChatComposerFocus()?.chatId ?? ""); });

// Fault: Reply only brought the tab forward, so the owner still had to click into the composer.
it("records a composer-focus request for a Reply-style chat open and still opens the tab", () => {
  const handle = createStudioHost();
  const openTab = vi.fn();
  handle.bind({ openTab, openSettings: vi.fn() });
  handle.host.openTab(chat, { title: "Plan sprint", focus: true, composerFocus: true });
  expect(openTab).toHaveBeenCalledWith(chat, { title: "Plan sprint", focus: true, composerFocus: true });
  expect(pendingChatComposerFocus()).toMatchObject({ computerId: "computer:primary", chatId: "chat_reply" });
  expect(takeChatComposerFocus("chat_other")).toBe(false);
  expect(takeChatComposerFocus("chat_reply")).toBe(true);
  expect(takeChatComposerFocus("chat_reply")).toBe(false);
});

// Fault: a plain open (or a background one) stole focus into the composer.
it("records nothing for a plain or background open", () => {
  const handle = createStudioHost();
  handle.bind({ openTab: vi.fn(), openSettings: vi.fn() });
  handle.host.openTab(chat, { title: "Plan sprint" });
  handle.host.openTab(chat, { composerFocus: true, focus: false });
  handle.host.openTab({ kind: "computer", computerId: "computer:primary" }, { composerFocus: true });
  expect(pendingChatComposerFocus()).toBeNull();
});

// Fault: a request for a chat that never opened lingered and focused the composer much later.
it("drops a request nobody took within the TTL, and keeps only the newest", () => {
  requestChatComposerFocus("computer:primary", "chat_first", 1_000);
  requestChatComposerFocus("computer:primary", "chat_second", 2_000);
  expect(takeChatComposerFocus("chat_first", 2_001)).toBe(false);
  expect(takeChatComposerFocus("chat_second", 2_000 + CHAT_COMPOSER_FOCUS_TTL_MS + 1)).toBe(false);
  expect(pendingChatComposerFocus()).toBeNull();
});
