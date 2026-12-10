// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));

import { useDesktopChatBranching } from "../../desktop/src/renderer/src/features/chat/use-desktop-chat-branching";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import type { ConversationMessagePresentation } from "../../desktop/src/renderer/src/components/conversation/presentation";

// Figma 5.12 turn menu on Electron Desktop, from the same shared component as Web: Revert to this turn reaches the
// rewind route, Fork side chat opens the side chat at this turn, Copy copies the turn. Side chat left the hover bar.

afterEach(cleanup);

function setup(role: "user" | "assistant") {
  const pending = () => new Promise<never>(() => {});
  // Rewind reads the chat's revision first; everything else stays in flight.
  const get = vi.fn((path: string) => path.endsWith("?limit=1") ? Promise.resolve({ record: { chat: { revision: 3 } } }) : pending());
  const api = { get, post: vi.fn(pending), patch: vi.fn(pending), put: vi.fn(pending), delete: vi.fn(pending) } as unknown as ApiClient;
  const copyText = vi.fn(async () => {});
  const { result } = renderHook(() => useDesktopChatBranching(api, "chat_1"));
  const message = { id: "msg_turn", role, copyText: "Find why the reconnect test flakes" } as ConversationMessagePresentation;
  render(<>{result.current(() => {}, copyText).renderMessageActions?.(message)}</>);
  return { api, copyText };
}

const openMenu = () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "Turn actions" }), { key: "Enter" });
  return screen.getByRole("menu", { name: "Turn actions" });
};

it("offers Revert, Fork side chat and Copy on a user turn through the existing actions", async () => {
  const { api, copyText } = setup("user");
  const select = async (name: RegExp) => {
    const item = within(openMenu()).getByRole("menuitem", { name });
    await act(async () => { fireEvent.click(item); });
  };
  await select(/Revert to this turn/);
  await waitFor(() => expect(vi.mocked(api.post).mock.calls.find(([path]) => String(path).endsWith("/rewind"))?.[1])
    .toMatchObject({ throughMessageId: "msg_turn", baseRevision: 3 }));
  await select(/Fork side chat/);
  expect(vi.mocked(api.post).mock.calls.find(([path]) => String(path).endsWith("/side-chat"))?.[1]).toMatchObject({ forkedFromMessageId: "msg_turn" });
  await select(/Copy/);
  expect(copyText).toHaveBeenCalledWith("Find why the reconnect test flakes");
});

it("keeps the hover bar to Fork · Rewind · Reply · Copy and the turn menu on user turns only", () => {
  setup("assistant");
  const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
  expect([...toolbar.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["Fork", "Rewind", "Reply", "Copy"]);
  expect(screen.queryByRole("button", { name: "Turn actions" })).toBeNull();
});
