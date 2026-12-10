// Outcome (5.1 `3060:17209`, t1jb call): on Electron the master chat is the first tab, added without taking focus;
// a chat reference opened through the Studio host (WS-5's "Open Matrix chat" commands) opens that conversation.
// Faults detected: no first-reach path to the master chat once Pinned is dropped, the master chat stealing focus
// or duplicating on every start, chat refs landing on "This page isn't available" (a generic studio tab).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { studioHost } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { ensureMasterChatTabFirst } from "@desktop/renderer/src/features/studio/studio-actions";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";

beforeEach(() => { useTabs.setState({ tabs: [], activeTabId: null }); });

const master = { chatId: "chat_global", title: "Matrix · global" };

describe("Electron master chat tab", () => {
  it("is added first, in the background, once", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    const active = useTabs.getState().activeTabId;
    ensureMasterChatTabFirst(master);
    ensureMasterChatTabFirst(master);
    const { tabs, activeTabId } = useTabs.getState();
    expect(tabs.filter((tab) => tab.chatId === "chat_global")).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "work", chatId: "chat_global", chatView: "conversation" });
    expect(activeTabId).toBe(active);
  });

  it("a chat ref opened through the Studio host opens that conversation", () => {
    const unbind = bindDesktopStudioHost();
    studioHost.host.openTab({ kind: "chat", computerId: "computer:primary", chatId: "chat_main" }, { title: "Matrix · Main computer" });
    const tab = useTabs.getState().tabs.find((entry) => entry.id === useTabs.getState().activeTabId);
    expect(tab).toMatchObject({ kind: "work", chatId: "chat_main", chatView: "conversation" });
    unbind();
  });
});
