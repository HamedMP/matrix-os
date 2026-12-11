// Outcome (5.1 `3060:17209`, t1jb call): on Electron the master chat is the first tab, added without taking focus;
// a chat reference opened through the Studio host (WS-5's "Open Matrix chat" commands) opens that conversation.
// Faults detected: no first-reach path to the master chat once Pinned is dropped, the master chat stealing focus
// or duplicating on every start, chat refs landing on "This page isn't available" (a generic studio tab).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { studioHost, type SidebarRow } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { ensureMasterChatTabFirst, openStudioRow } from "@desktop/renderer/src/features/studio/studio-actions";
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

  // WS-9 84.4 (Take control → full browser tab): the builtin __browser__ ref opened a generic studio tab
  // ("This page isn't available") instead of the native Browser.
  it("the builtin Browser ref opens the native Browser tab, and focus:false keeps the current tab", () => {
    const unbind = bindDesktopStudioHost();
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    const before = useTabs.getState().activeTabId;
    studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__browser__" }, { title: "Browser", focus: false });
    expect(useTabs.getState().tabs.some((entry) => entry.kind === "browser")).toBe(true);
    expect(useTabs.getState().activeTabId).toBe(before);
    studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__browser__" });
    expect(useTabs.getState().tabs.find((entry) => entry.id === useTabs.getState().activeTabId)?.kind).toBe("browser");
    unbind();
  });
});

it("reopens a canonical Studio Chat row with its original computer when another computer is selected", () => {
  const ref = { kind: "chat", computerId: "computer:remote", chatId: "chat_fixture" } as const;
  const row: SidebarRow = {
    type: "chat", key: "chat:chat_fixture", depth: 0, pinned: false,
    chat: { id: ref.chatId, title: "Work log", status: "idle", ref },
  };
  const unbind = bindDesktopStudioHost();
  try {
    openStudioRow(row, "computer:primary");
    const id = useTabs.getState().activeTabId;
    expect(useTabs.getState().tabs.find((tab) => tab.id === id)).toMatchObject({
      kind: "chat", chatId: ref.chatId, chatView: "conversation", studioRef: ref,
    });
    openStudioRow(row, "computer:primary");
    expect(useTabs.getState().activeTabId).toBe(id);
    expect(useTabs.getState().tabs.filter((tab) => tab.chatId === ref.chatId)).toHaveLength(1);
    const primaryRef = { ...ref, computerId: "computer:primary" };
    openStudioRow({ ...row, chat: { ...row.chat, ref: primaryRef } }, "computer:primary");
    expect(useTabs.getState().activeTabId).not.toBe(id);
    expect(useTabs.getState().tabs.map((tab) => tab.studioRef)).toEqual([ref, primaryRef]);
  } finally { unbind(); }
});
