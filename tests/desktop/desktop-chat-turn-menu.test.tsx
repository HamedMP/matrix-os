// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
// Electron's shared toast host is Sonner's <Toaster/>; the test reads what reaches it.
vi.mock("sonner", async (original) => ({ ...await original<typeof import("sonner")>(), toast: vi.fn() }));

import { toast } from "sonner";
import { useDesktopChatBranching } from "../../desktop/src/renderer/src/features/chat/use-desktop-chat-branching";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import type { ConversationMessagePresentation } from "../../desktop/src/renderer/src/components/conversation/presentation";

// Figma 5.12 turn menu on Electron Desktop, from the same shared component as Web: Revert to this turn reaches the
// rewind route, Fork side chat opens the side chat at this turn, Copy copies the turn. Side chat left the hover bar.

afterEach(() => { cleanup(); vi.mocked(toast).mockReset(); });

const { snapshot } = createCanonicalChatFixture("completed");
const { project: _project, providerBinding: _binding, activeRun: _run, ...fixtureChat } = snapshot.chat;
const applied = {
  id: "rwd_keyboard01", chatId: "chat_1", throughMessageId: "msg_turn", throughSeq: 3, hiddenMessages: 2, revisionAfter: 9,
  status: "applied", filesRestored: false, createdAt: "2026-12-10T10:00:00.000Z",
};

function setup(role: "user" | "assistant", { rewindAnswers = false } = {}) {
  const pending = () => new Promise<never>(() => {});
  // Rewind reads the chat's revision first; everything else stays in flight unless the rewind routes answer.
  const get = vi.fn((path: string) => path.endsWith("?limit=1") ? Promise.resolve({ record: { chat: { revision: 3 } } }) : pending());
  const post = vi.fn((path: string) => {
    if (rewindAnswers && path.endsWith("/rewind")) return Promise.resolve({ rewind: applied, record: { chat: { ...fixtureChat, id: "chat_1", revision: 9 } } });
    if (rewindAnswers && path.endsWith("/undo")) return Promise.resolve({ rewind: { ...applied, status: "undone" }, record: { chat: { ...fixtureChat, id: "chat_1", revision: 10 } } });
    return pending();
  });
  const api = { get, post, patch: vi.fn(pending), put: vi.fn(pending), delete: vi.fn(pending) } as unknown as ApiClient;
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

// Fault (UI review): a keyboard ⌘⌫ revert gave no feedback and no quick way back.
it("toasts a keyboard revert through Sonner, and Undo undoes that rewind on the server", async () => {
  const { api } = setup("user", { rewindAnswers: true });
  const fork = screen.getByRole("button", { name: "Fork" });
  fork.focus();
  await act(async () => { fireEvent.keyDown(fork, { key: "Backspace", ctrlKey: true }); });
  await waitFor(() => expect(toast).toHaveBeenCalledWith("Rewound 2 messages",
    expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
  const options = vi.mocked(toast).mock.calls[0]![1] as { action: { onClick: () => void } };
  await act(async () => { options.action.onClick(); });
  await waitFor(() => expect(vi.mocked(api.post).mock.calls.find(([path]) => String(path).endsWith("/rewinds/rwd_keyboard01/undo"))?.[1])
    .toMatchObject({ baseRevision: 9 }));
});

// Fault: the toast also fired for a menu pick, which already shows the inline "Rewound N messages · Undo" marker.
it("keeps a menu-picked revert without a toast", async () => {
  const { api } = setup("user", { rewindAnswers: true });
  const revert = within(openMenu()).getByRole("menuitem", { name: /Revert to this turn/ });
  await act(async () => { fireEvent.click(revert); });
  await waitFor(() => expect(vi.mocked(api.post).mock.calls.some(([path]) => String(path).endsWith("/rewind"))).toBe(true));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(toast).not.toHaveBeenCalled();
});
