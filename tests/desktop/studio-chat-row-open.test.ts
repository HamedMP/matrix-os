// Outcome: clicking a chat row in Electron's Studio sidebar (a pinned master chat, 5.1) opens that chat as a tab.
// Fault detected: Electron's openStudioRow ignored chat rows, so pinned master chats did nothing when clicked.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { openStudioRow } from "@desktop/renderer/src/features/studio/studio-actions";

beforeEach(() => { useTabs.setState({ tabs: [], activeTabId: null }); });

describe("Electron Studio chat rows", () => {
  it("open the chat in a conversation tab and focus it", () => {
    openStudioRow({ type: "chat", key: "pin:chat_global", depth: 1, pinned: true, chat: { id: "chat_global", title: "Matrix · global", status: "idle" } }, "computer:primary");
    const active = useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId);
    // The tabs store keeps Chat in its work surface (kind "work"); the tab shows the chat's own title once loaded.
    expect(active).toMatchObject({ kind: "work", chatId: "chat_global", chatView: "conversation" });
  });
});
