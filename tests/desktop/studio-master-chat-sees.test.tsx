// @vitest-environment jsdom
// Outcome (Figma 5.1 `3060:17209`, Electron Studio): the global master chat shows "Sees" with real counts from the
// Studio's own sources (computers, projects; agents only when the agents source is on), and the master chats are
// reachable from the palette ("Open Matrix chat" plus one per scope) and from New… ("Matrix chat"), with no shortcut.
// Faults detected: a made-up or missing count, a chip for a source this host does not have, chips on an ordinary
// chat, palette or New… entries that open nothing or the wrong scope's chat, a keyboard shortcut on them.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatNavigationResponse, ChatMasterScope } from "@matrix-os/contracts";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
// The Chat surface itself is heavy; the pane renders the real shared Sees row for its chat, as the transcript does.
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", async () => {
  const { MasterChatSeesRow } = await import("@matrix-os/ui");
  return {
    TabPane: ({ tab }: { tab: { title: string; chatId?: string } }) => <div data-testid="pane">{tab.title}<MasterChatSeesRow chatId={tab.chatId} /></div>,
    TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
  };
});

const client = {
  navigation: vi.fn(async (): Promise<CanonicalChatNavigationResponse> => ({ version: 1, truncated: false, items: [] }) as unknown as CanonicalChatNavigationResponse),
};
vi.mock("@desktop/renderer/src/lib/canonical-chat-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createCanonicalChatClient: () => client,
}));
const masters = new Map<ChatMasterScope, string>([["global", "chat_global"], ["computer:primary", "chat_main"]]);
const master = (scope: ChatMasterScope) => ({ scope, record: { chat: { id: masters.get(scope)!, title: "Master chat" } } });
const masterClient = {
  ensureMaster: vi.fn(async (scope: ChatMasterScope) => {
    if (!masters.has(scope)) masters.set(scope, `chat_${scope.replace(/[^a-z]/g, "")}`);
    return master(scope);
  }),
  listMasters: vi.fn(async () => [...masters.keys()].map(master)),
};
vi.mock("@matrix-os/ui", async (importOriginal) => ({ ...(await importOriginal<object>()), createWs5ChatClient: () => masterClient }));
vi.mock("@desktop/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));

import { clearChatNavigationScopes } from "@matrix-os/ui";
import { createActions, studioCommands } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useBoard } from "@desktop/renderer/src/stores/board";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";

// The host App.tsx binds at start (studio-registrations), so studioHost.host.openTab reaches the Electron tabs.
bindDesktopStudioHost({});

const initialConnection = useConnection.getState();
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("HTTP disabled in synthetic fixture"); }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioTabsView.setState({ paletteOpen: false });
  useBoard.setState({ projects: [{ id: "proj_home", slug: "home", name: "home", kind: "scratch" }, { id: "proj_matrix", slug: "matrix-os", name: "matrix-os", kind: "scratch" }] });
  useConnection.setState({ status: "signed-in", userId: "user_studio", platformHost: "https://platform.test", runtimeSlot: "primary", authGeneration: 1, api: {} as never });
  masterClient.ensureMaster.mockClear();
});
afterEach(() => { cleanup(); clearChatNavigationScopes(); useConnection.setState(initialConnection); });

/** The global master tab opens by itself once per app start (5.1); every case opens it so each stands alone. */
function renderWithGlobalMaster() {
  render(<DesktopStudioRoot onViewChange={vi.fn()} />);
  act(() => { useTabs.getState().openTab({ kind: "chat", title: "Matrix · global", chatId: "chat_global", chatView: "conversation", closable: false }); });
}
const chatTabWith = (chatId: string) => useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId && tab.chatId === chatId);
const command = (title: string) => studioCommands.list().find((entry) => entry.title === title);

describe("Electron Studio master chat (Figma 5.1)", () => {
  it("the global master chat shows Sees with this Studio's computers and projects, and no chip for an unavailable source", async () => {
    renderWithGlobalMaster();
    // The global master opens as the first tab (5.1); its pane shows the row.
    const sees = await screen.findByRole("group", { name: "Master chat sees" });
    // This Studio lists two computers: this Matrix computer and This computer (the local one).
    expect(within(sees).getAllByText(/\d/).map((chip) => chip.textContent)).toEqual(["2 computers", "2 projects"]);
    expect(within(sees).getByText("Sees")).toBeInTheDocument();
    // The agents source is off on this host (studio_v2_agents) and Studio has no connectors source: no chips for them.
    expect(within(sees).queryByText(/agents?$/)).toBeNull();
    expect(within(sees).queryByText(/connectors?$/)).toBeNull();
  });

  it("an ordinary chat shows no Sees row", async () => {
    renderWithGlobalMaster();
    await screen.findByRole("group", { name: "Master chat sees" });
    act(() => { useTabs.getState().openTab({ kind: "chat", title: "Plan my week", chatId: "chat_week", chatView: "conversation", closable: false }); });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Master chat sees" })).toBeNull());
  });

  it("the palette offers Open Matrix chat and one entry per scope, without shortcuts, each opening that scope's master", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    await waitFor(() => expect(command("Open Matrix chat")).toBeDefined());
    const titles = studioCommands.list().filter((entry) => entry.id.startsWith("chat.master.")).map((entry) => entry.title);
    // The computer entry names this computer as the Studio does (its label).
    expect(titles).toEqual(["Open Matrix chat", "Matrix chat · Global", "Matrix chat · This computer"]);
    expect(studioCommands.list().filter((entry) => entry.id.startsWith("chat.master.")).every((entry) => entry.shortcut === undefined)).toBe(true);
    act(() => { useTabs.setState({ tabs: [], activeTabId: null }); });
    act(() => command("Matrix chat · This computer")!.run());
    await waitFor(() => expect(chatTabWith("chat_main")).toBeDefined());
    act(() => command("Open Matrix chat")!.run());
    await waitFor(() => expect(chatTabWith("chat_global")).toBeDefined());
    // The palette lists them.
    act(() => useStudioTabsView.setState({ paletteOpen: true }));
    expect(await screen.findByText("Open Matrix chat")).toBeInTheDocument();
  });

  it("New… has Matrix chat, which opens the global master chat", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    await waitFor(() => expect(createActions.list().some((action) => action.id === "chat.master.new")).toBe(true));
    const action = createActions.list().find((entry) => entry.id === "chat.master.new")!;
    expect(action).toMatchObject({ label: "Matrix chat", group: "start" });
    expect(action.shortcut).toBeUndefined();
    act(() => { useTabs.setState({ tabs: [], activeTabId: null }); });
    act(() => action.run());
    await waitFor(() => expect(chatTabWith("chat_global")).toBeDefined());
  });

  it("a project scope without a master yet is created, then opened", async () => {
    renderWithGlobalMaster();
    await screen.findByRole("group", { name: "Master chat sees" });
    // A project tab makes that project current.
    act(() => { useTabs.getState().openTab({ kind: "project", title: "matrix-os", projectSlug: "matrix-os" }); });
    await waitFor(() => expect(command("Matrix chat · matrix-os")).toBeDefined());
    act(() => command("Matrix chat · matrix-os")!.run());
    await waitFor(() => expect(masterClient.ensureMaster).toHaveBeenCalledWith("project:proj_matrix"));
    await waitFor(() => expect(chatTabWith(masters.get("project:proj_matrix")!)).toBeDefined());
  });
});
