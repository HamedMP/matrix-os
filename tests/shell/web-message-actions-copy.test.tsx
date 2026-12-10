// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebMessageActions } from "../../shell/src/components/chat/WebMessageActions";
import { WebChatBranchingContext, type WebChatBranching } from "../../shell/src/components/chat/web-chat-branching-context";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Fault: Web's 34.12 hover bar has no Copy, so the reply can't be copied from the toolbar Figma shows.
it("ends Web's message toolbar with a Copy that copies the message text", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const branching = {
    chatId: "chat_1", busyMessageId: null, rewindBusy: null, rewind: null, pendingRewindConfirm: null,
    errorFor: () => null, fork: vi.fn(), rewindTo: vi.fn(), askSide: vi.fn(),
  } as unknown as WebChatBranching;
  render(
    <WebChatBranchingContext.Provider value={branching}>
      <WebMessageActions messageId="msg_1" messageText="14 entries." onOpenChat={() => {}} />
    </WebChatBranchingContext.Provider>,
  );
  const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
  const labels = [...toolbar.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
  expect(labels.at(-1)).toBe("Copy");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
  expect(writeText).toHaveBeenCalledWith("14 entries.");
});
