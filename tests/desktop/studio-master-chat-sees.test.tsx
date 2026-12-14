// @vitest-environment jsdom
// Outcome (Figma 5.1 `3060:17209`, Electron Studio): the global master chat shows "Sees" with real counts from the
// Studio's own sources (computers, projects; agents only when the agents source is on) and the signed-in owner's
// connectors by name (WS-2 source, read only after sign-in, cleared on owner change), and the master chats are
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
// WS-2's connector source, as the Electron root builds it from the signed-in ApiClient; each case answers its reads.
type ConnectorsAnswer = Awaited<ReturnType<import("@matrix-os/ui/mcp-settings").StudioConnectorsSource["list"]>>;
const connectorReads: Array<{ resolve(answer: ConnectorsAnswer): void; signal: AbortSignal }> = [];
const connectorsSource = { list: vi.fn((signal: AbortSignal) => new Promise<ConnectorsAnswer>((resolve) => { connectorReads.push({ resolve, signal }); })) };
const desktopStudioConnectorsSource = vi.fn((_api: unknown) => connectorsSource);
vi.mock("@desktop/renderer/src/features/studio/desktop-studio-connectors", () => ({ desktopStudioConnectorsSource: (api: unknown) => desktopStudioConnectorsSource(api) }));
const answer = (index: number, value: ConnectorsAnswer) => act(() => { connectorReads[index]!.resolve(value); });
const linear = { id: "integration:linear", name: "Linear · ENG", scope: "global" as const, kind: "integration" as const };
const github = { id: "mcp:github", name: "GitHub", scope: "global" as const, kind: "mcp" as const };
const projects = [
  { id: "proj_home", slug: "home", name: "home", kind: "scratch" as const },
  { id: "proj_matrix", slug: "matrix-os", name: "matrix-os", kind: "scratch" as const },
];
const apiFixture = {
  baseUrl: "https://fixture.invalid",
  forRuntime: () => apiFixture,
  forSession: () => apiFixture,
  get: async (path: string) => path === "/api/workspace/projects" ? { projects } : { items: [] },
};
const sessionApi = apiFixture as never;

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
  useBoard.setState({ projects });
  useConnection.setState({ status: "signed-in", userId: "user_studio", platformHost: "https://platform.test", runtimeSlot: "primary", authGeneration: 1, api: sessionApi });
  masterClient.ensureMaster.mockClear();
  connectorsSource.list.mockClear();
  desktopStudioConnectorsSource.mockClear();
  connectorReads.length = 0;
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
    // The agents source is off on this host (studio_v2_agents): no chip for it.
    expect(within(sees).queryByText(/agents?$/)).toBeNull();
  });

  it("reads connectors through the signed-in session and names them after the counts, nothing while loading or with none", async () => {
    renderWithGlobalMaster();
    const sees = await screen.findByRole("group", { name: "Master chat sees" });
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(1));
    expect(desktopStudioConnectorsSource).toHaveBeenCalledWith(sessionApi);
    // Loading: the counts only.
    expect(within(sees).getAllByText(/./).map((chip) => chip.textContent)).toEqual(["Sees", "2 computers", "2 projects"]);
    answer(0, { status: "ready", error: null, connectors: [linear, github] });
    await waitFor(() => expect(within(sees).getAllByText(/./).map((chip) => chip.textContent))
      .toEqual(["Sees", "2 computers", "2 projects", "Linear · ENG", "GitHub"]));
    // A different owner on the same session: the prior names go at once and the read starts over.
    act(() => { useConnection.setState({ userId: "user_other" }); });
    await waitFor(() => expect(screen.queryByText("Linear · ENG")).toBeNull());
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(2));
    expect(connectorReads[0]!.signal.aborted).toBe(true);
    answer(1, { status: "ready", error: null, connectors: [] });
    await waitFor(() => expect(screen.queryByText("GitHub")).toBeNull());
    expect(within(screen.getByRole("group", { name: "Master chat sees" })).getAllByText(/./).map((chip) => chip.textContent))
      .toEqual(["Sees", "2 computers", "2 projects"]);
  });

  it("partial results keep the names that loaded; a full failure shows fixed copy, never the error text", async () => {
    renderWithGlobalMaster();
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(1));
    answer(0, { status: "error", error: "Could not load all connections.", connectors: [linear] });
    expect(await screen.findByText("Linear · ENG")).toBeInTheDocument();
    expect(screen.queryByText("Connectors unavailable")).toBeNull();
    act(() => { useConnection.setState({ userId: "user_other" }); });
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(2));
    answer(1, { status: "error", error: "Could not load all connections.", connectors: [] });
    expect(await screen.findByText("Connectors unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Could not load all connections.")).toBeNull();
  });

  it("before sign-in is known the connector source is not read", async () => {
    useConnection.setState({ userId: null });
    renderWithGlobalMaster();
    const sees = await screen.findByRole("group", { name: "Master chat sees" });
    expect(connectorsSource.list).not.toHaveBeenCalled();
    expect(within(sees).getAllByText(/./).map((chip) => chip.textContent)).toEqual(["Sees", "2 computers", "2 projects"]);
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
