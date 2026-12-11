// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeChatBadge } from "../../desktop/src/renderer/src/features/chat/NativeChatBadge";
import { useDesktopStudioChats } from "../../desktop/src/renderer/src/features/studio/desktop-studio-chats";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { canonicalChatRecord } from "./canonical-chat-workspace-test-utils";

const mocks = vi.hoisted(() => ({ list: vi.fn(), subscribe: vi.fn(), start: vi.fn(), dispose: vi.fn(), navigation: vi.fn() }));
vi.mock("../../desktop/src/renderer/src/features/work/use-work-navigation", () => ({
  useWorkNavigation: (...args: unknown[]) => { mocks.navigation(...args); return { items: [], store: null }; },
}));
vi.mock("../../desktop/src/renderer/src/lib/canonical-chat-client", () => ({
  createCanonicalChatClient: () => ({ list: mocks.list }),
  createCanonicalChatEventSource: () => ({ subscribe: mocks.subscribe, start: mocks.start, dispose: mocks.dispose }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("wires the native Dock to Chat history and refreshes after read-state events", async () => {
  const invoke = vi.fn(async () => undefined);
  window.operator = { invoke, on: vi.fn(() => () => undefined) };
  const session = { runtimeSlot: "my-computer", authGeneration: 2 };
  useConnection.setState({ status: "signed-in", ...session, api: { baseUrl: "https://example.test" } as never });
  let refresh!: () => void;
  mocks.subscribe.mockImplementation((listener) => {
    refresh = () => listener({ type: "chat.full_refresh" });
    return { dispose: vi.fn() };
  });
  mocks.list.mockResolvedValue({ items: [{ ...canonicalChatRecord,
    readState: { unread: true, markedUnread: true, latestIncomingSeq: 0, readThroughSeq: 0, version: 1 },
  }] });
  const view = render(<NativeChatBadge />);
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("badge:set", { count: 1, session }));
  mocks.list.mockResolvedValue({ items: [] });
  act(() => refresh());
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("badge:set", { count: 0, session }));
  view.unmount();
});

it("reuses the existing native Chat stream for the sidebar and excludes another binding", async () => {
  window.operator = { invoke: vi.fn(async () => undefined), on: vi.fn(() => () => undefined) };
  const session = { runtimeSlot: "my-computer", authGeneration: 7 };
  const api = { baseUrl: "https://example.test" } as NonNullable<ReturnType<typeof useConnection.getState>["api"]>;
  useConnection.setState({ status: "signed-in", ...session, api });
  mocks.list.mockResolvedValue({ items: [] });
  mocks.subscribe.mockReturnValue({ dispose: vi.fn() });
  const badge = render(<NativeChatBadge />);
  const sidebar = renderHook(({ authGeneration }) => useDesktopStudioChats({
    api, computerId: "computer:test", runtimeSlot: session.runtimeSlot, authGeneration, projects: [],
    openChat: () => undefined, closeChatTabs: () => undefined,
  }), { initialProps: { authGeneration: session.authGeneration } });
  expect(mocks.navigation.mock.lastCall?.[1]).toMatchObject({ subscribe: mocks.subscribe, dispose: mocks.dispose });
  expect(mocks.start).toHaveBeenCalledTimes(1);
  sidebar.rerender({ authGeneration: session.authGeneration + 1 });
  expect(mocks.navigation.mock.lastCall?.[1]).toBeUndefined();
  badge.unmount();
});
