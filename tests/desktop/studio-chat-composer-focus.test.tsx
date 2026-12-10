// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockSharedComposerPopoverLayout } from "./shared-chat-composer-test-utils";

// fid-shell's Inbox Reply (Figma 97.9) on Electron Desktop: studioHost.host.openTab(chatRef, { composerFocus: true })
// focuses the composer once that conversation is open and its transcript is mounted; a plain open never takes focus.
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { CanonicalChatWorkspace } = await import("../../desktop/src/renderer/src/features/chat/CanonicalChatWorkspace");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { createStudioHost } = await import("../../packages/ui/src/studio/registry/studio-host");
const { pendingChatComposerFocus, takeChatComposerFocus } = await import("../../packages/ui/src/chat/chat-composer-focus");
const { canonicalChatRecord, createCanonicalChatWorkspaceClient, providerCatalog, snapshot } = await import("./canonical-chat-workspace-test-utils");

function replyOpen(composerFocus: boolean) {
  const handle = createStudioHost();
  handle.bind({ openTab: vi.fn(), openSettings: vi.fn() });
  handle.host.openTab({ kind: "chat", computerId: "computer:primary", chatId: canonicalChatRecord.chat.id },
    { title: "Chat", focus: true, ...(composerFocus ? { composerFocus: true } : {}) });
}

function workspace(detail?: Promise<never>) {
  const client = createCanonicalChatWorkspaceClient();
  if (detail) vi.mocked(client.getDetail).mockReturnValue(detail);
  return render(<CanonicalChatWorkspace client={client} projectId="matrix-os" projectLabel="Matrix OS"
    initialChatId={canonicalChatRecord.chat.id} initialView="conversation" active catalog={providerCatalog} />);
}

const composer = () => screen.getByRole("textbox", { name: "Reply to chat", hidden: true });
const firstMessage = () => snapshot.messages.flatMap((message) => message.parts.flatMap((part) => part.type === "text" ? [part.text] : []))[0]!;

let restoreLayout: () => void = () => {};
beforeEach(() => {
  restoreLayout = mockSharedComposerPopoverLayout();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId } as never);
  window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as never;
});
afterEach(() => { cleanup(); restoreLayout(); vi.unstubAllGlobals(); takeChatComposerFocus(pendingChatComposerFocus()?.chatId ?? ""); });

describe("Electron Studio Chat composer focus on Reply (Figma 97.9)", () => {
  // Fault: Reply brought the conversation forward but left focus where it was.
  it("focuses the composer for a Reply-style open once the conversation is loaded", async () => {
    replyOpen(true);
    workspace();
    await screen.findAllByText(firstMessage());
    await waitFor(() => expect(composer().contains(document.activeElement) || composer() === document.activeElement).toBe(true));
    expect(pendingChatComposerFocus()).toBeNull();
  });

  // Fault: the composer took focus while the conversation was still loading (no transcript yet).
  it("keeps the request while the conversation has not loaded", async () => {
    replyOpen(true);
    workspace(new Promise<never>(() => {}));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(pendingChatComposerFocus()).not.toBeNull();
  });

  // Fault: opening a conversation from anywhere else stole keyboard focus into its composer.
  it("leaves focus alone for a plain open", async () => {
    replyOpen(false);
    workspace();
    await screen.findAllByText(firstMessage());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(composer().contains(document.activeElement) || composer() === document.activeElement).toBe(false);
  });
});
