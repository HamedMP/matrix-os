// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// fid-shell's Inbox Reply (Figma 97.9) on Web Studio Chat: studioHost.host.openTab(chatRef, { composerFocus: true })
// focuses the composer once that chat is the active tab and its transcript is mounted; a plain open never takes focus.
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { createStudioHost } = await import("../../packages/ui/src/studio/registry/studio-host");
const { pendingChatComposerFocus, scopeChatComposerFocus, takeChatComposerFocus } = await import("../../packages/ui/src/chat/chat-composer-focus");

/** `loaded: false` is the moment after selecting the chat, while the previous chat's transcript is still shown. */
function chatState(loaded: boolean): ChatState {
  return {
    messages: loaded ? [{ id: "msg_reply", role: "user", content: "Plan the sprint", timestamp: 1000 }]
      : [{ id: "msg_previous", role: "user", content: "Earlier chat", timestamp: 900 }],
    conversations: [], busy: false, connected: true, sessionId: "chat_reply", loadedChatId: loaded ? "chat_reply" : "chat_previous",
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

/** The Inbox's Reply through a bound shared host, as fid-shell calls it. */
function replyOpen(composerFocus: boolean, authorityKey?: string, isCurrent?: () => boolean) {
  const handle = createStudioHost();
  handle.bind({ openTab: (ref) => {
    if (ref.kind === "chat" && authorityKey) scopeChatComposerFocus(ref.computerId, ref.chatId, authorityKey, isCurrent);
  }, openSettings: vi.fn() });
  handle.host.openTab({ kind: "chat", computerId: "computer:primary", chatId: "chat_reply" },
    { title: "Plan sprint", focus: true, ...(composerFocus ? { composerFocus: true } : {}) });
}

const composer = () => screen.getByRole("textbox", { name: "Message chat" });

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); takeChatComposerFocus(pendingChatComposerFocus()?.chatId ?? ""); });

describe("Web Studio Chat composer focus on Reply (Figma 97.9)", () => {
  // Fault: Reply brought the chat forward but left focus where it was, or focused before the transcript existed.
  it("focuses the composer for a Reply-style open, only once the chat's transcript is mounted", async () => {
    replyOpen(true);
    const view = render(<WebChatTabSurface chat={chatState(false)} active visible />);
    await act(async () => { await Promise.resolve(); });
    expect(composer()).not.toHaveFocus();
    expect(pendingChatComposerFocus()).not.toBeNull();

    view.rerender(<WebChatTabSurface chat={chatState(true)} active visible />);
    await screen.findByText("Plan the sprint");
    await waitFor(() => expect(composer()).toHaveFocus());
    expect(pendingChatComposerFocus()).toBeNull();
  });

  it("only focuses a same-ID composer from a fresh Answer under its current authority", async () => {
    const first = { ...chatState(false), authorityKey: "account-a:runtime-a" };
    const replacement = { ...chatState(true), authorityKey: "account-b:runtime-b" };
    let firstCurrent = true;
    replyOpen(true, first.authorityKey, () => firstCurrent);
    const view = render(<WebChatTabSurface chat={first} active visible />);
    await act(async () => { await Promise.resolve(); });
    expect(composer()).not.toHaveFocus();
    expect(pendingChatComposerFocus()).not.toBeNull();

    firstCurrent = false;
    view.rerender(<WebChatTabSurface chat={replacement} active visible />);
    await screen.findByText("Plan the sprint");
    await act(async () => { await Promise.resolve(); });
    expect(composer()).not.toHaveFocus();

    act(() => replyOpen(true, replacement.authorityKey, () => true));
    await waitFor(() => expect(composer()).toHaveFocus());
  });

  // Fault: opening a chat from anywhere else stole keyboard focus into its composer.
  it("leaves focus alone for a plain open", async () => {
    replyOpen(false);
    render(<WebChatTabSurface chat={chatState(true)} active visible />);
    await screen.findByText("Plan the sprint");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(composer()).not.toHaveFocus();
  });

  // Fault: a tab in the background consumed the request (or focused) before the owner switched to it.
  it("waits while the chat tab is not active", async () => {
    replyOpen(true);
    const view = render(<WebChatTabSurface chat={chatState(true)} active={false} visible={false} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(pendingChatComposerFocus()).not.toBeNull();
    view.rerender(<WebChatTabSurface chat={chatState(true)} active visible />);
    await waitFor(() => expect(composer()).toHaveFocus());
  });
});
