// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));

import { useDesktopChatBranching } from "../../desktop/src/renderer/src/features/chat/use-desktop-chat-branching";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import type { ConversationMessagePresentation } from "../../desktop/src/renderer/src/components/conversation/presentation";

afterEach(cleanup);

// Fault: Electron's 34.12 hover bar has no Copy, so the reply can't be copied from the toolbar Figma shows.
it("ends Electron's message toolbar with a Copy that copies the message text", async () => {
  const pending = () => new Promise<never>(() => {});
  const api = { get: vi.fn(pending), post: vi.fn(pending), patch: vi.fn(pending), put: vi.fn(pending), delete: vi.fn(pending) } as unknown as ApiClient;
  const copyText = vi.fn(async () => {});
  const { result } = renderHook(() => useDesktopChatBranching(api, "chat_1"));
  const message = { id: "msg_1", copyText: "14 entries." } as ConversationMessagePresentation;
  render(<>{result.current(() => {}, copyText).renderMessageActions?.(message)}</>);
  const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
  expect([...toolbar.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")).at(-1)).toBe("Copy");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
  expect(copyText).toHaveBeenCalledWith("14 entries.");
});
