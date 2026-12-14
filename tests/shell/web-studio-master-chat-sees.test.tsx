// @vitest-environment jsdom
// Outcome (Figma 5.1 `3060:17209`, Web Studio): the global master chat shows "Sees" with real counts from Web
// Studio's own sources (computers, projects; agents only when the agents source is on) and the signed-in owner's
// connectors by name (WS-2 source, read only after sign-in, cleared on owner change), and the master chats are
// reachable from the palette ("Open Matrix chat" plus one per scope) and from New… ("Matrix chat"), with no shortcut.
// Faults detected: a made-up or missing count, a chip for a source this host does not have, chips on an ordinary
// chat, palette or New… entries that open nothing or the wrong scope's chat, a keyboard shortcut on them.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMasterScope } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
// The Chat surface itself is heavy; the window renders the real shared Sees row for its chat, as the transcript does.
vi.mock("@/components/studio/WebTabSurfaces", async () => {
  const { MasterChatSeesRow } = await import("@matrix-os/ui");
  return { WebTabSurface: ({ win, chat }: { win: { path: string }; chat?: { sessionId?: string } }) => (
    <div data-testid="surface">{win.path}{win.path === "__chat__" ? <MasterChatSeesRow chatId={chat?.sessionId} /> : null}</div>
  ) };
});
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => true }));
vi.mock("@/components/studio/use-web-studio-terminals", () => ({
  useWebStudioTerminals: () => ({ sessions: [], failed: false, refresh: () => undefined, projects: [
    { id: "proj_home", slug: "home", name: "home" }, { id: "proj_matrix", slug: "matrix-os", name: "matrix-os" }, { id: "proj_site", slug: "site", name: "site" },
  ] }),
  openWebTerminalRef: vi.fn(),
  openNewWebTerminal: vi.fn(),
}));
vi.mock("@/hooks/useWebRuntimeComputerId", () => ({ useWebRuntimeComputerId: () => "computer:primary" }));
vi.mock("@clerk/nextjs", async (importOriginal) => ({ ...(await importOriginal<object>()), useAuth: () => ({ userId: "user_web", sessionId: "sess_web" }) }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));
const masters = new Map<ChatMasterScope, string>([["global", "chat_global"], ["computer:primary", "chat_main"]]);
const master = (scope: ChatMasterScope) => ({ scope, record: { chat: { id: masters.get(scope)!, title: "Master chat" } } });
// A stable client: a new one per render would loop the master list effect.
const sdkClient = {
  fork: vi.fn(),
  ensureMaster: vi.fn(async (scope: ChatMasterScope) => {
    if (!masters.has(scope)) masters.set(scope, `chat_${scope.replace(/[^a-z]/g, "")}`);
    return master(scope);
  }),
  listMasters: vi.fn(async () => [...masters.keys()].map(master)),
};
vi.mock("@/components/chat/web-ws5-chat-client", () => ({ webWs5ChatClient: () => sdkClient }));
vi.mock("@/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
// WS-2's connector source, as the Web root builds it (session client + gateway transport); each case answers its reads.
type ConnectorsAnswer = Awaited<ReturnType<import("@matrix-os/ui/mcp-settings").StudioConnectorsSource["list"]>>;
const connectorReads: Array<{ resolve(answer: ConnectorsAnswer): void; signal: AbortSignal }> = [];
const connectorsSource = { list: vi.fn((signal: AbortSignal) => new Promise<ConnectorsAnswer>((resolve) => { connectorReads.push({ resolve, signal }); })) };
vi.mock("@/components/studio/web-studio-connectors", () => ({ webStudioConnectorsSource: () => connectorsSource }));
const answer = (index: number, value: ConnectorsAnswer) => act(() => { connectorReads[index]!.resolve(value); });
const linear = { id: "integration:linear", name: "Linear · ENG", scope: "global" as const, kind: "integration" as const };
const github = { id: "mcp:github", name: "GitHub", scope: "global" as const, kind: "mcp" as const };
const owner = (userId: string) => ({ userId, runtimeScope: "runtime", storageKey: `shell:${userId}` });

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = rtlRender(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  enterStudio();
  return view;
}

const enterStudio = () => fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });

let WebViewHost: typeof import("../../shell/src/components/studio/WebViewHost").WebViewHost;
let useWebStudioShell: typeof import("../../shell/src/stores/studio/studio-shell").useWebStudioShell;
let useWindowManager: typeof import("../../shell/src/hooks/useWindowManager").useWindowManager;
let studioCommands: typeof import("@matrix-os/ui/studio").studioCommands;
let createActions: typeof import("@matrix-os/ui/studio").createActions;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  ({ WebViewHost } = await import("../../shell/src/components/studio/WebViewHost"));
  ({ useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell"));
  ({ useWindowManager } = await import("../../shell/src/hooks/useWindowManager"));
  ({ studioCommands, createActions } = await import("@matrix-os/ui/studio"));
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("HTTP disabled in synthetic fixture"); }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  localStorage.clear();
  useWebStudioShell.setState({ lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
  sdkClient.ensureMaster.mockClear();
  connectorsSource.list.mockClear();
  connectorReads.length = 0;
});
afterEach(() => { cleanup(); });

function chatState() {
  const state = {
    conversations: [] as unknown[], messages: [], sessionId: undefined as string | undefined, busy: false, currentTool: null, connected: true, queue: [],
    navigationFresh: true, composerDraftRequest: null, requestComposerDraft: vi.fn(), consumeComposerDraft: vi.fn(), submitMessage: vi.fn(), newChat: vi.fn(async () => undefined),
    switchConversation: vi.fn((id: string): void => { state.sessionId = id; }), abortCurrent: vi.fn(),
  };
  return state as unknown as ChatState & typeof state;
}

const command = (title: string) => studioCommands.list().find((entry) => entry.title === title);
const chatWindowOpen = () => useWindowManager.getState().windows.some((win) => win.path === "__chat__");

describe("Web Studio master chat (Figma 5.1)", () => {
  it("the global master chat shows Sees with this Studio's computers and projects, and no chip for an unavailable source", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    // With no Chat window, Studio opens Chat first on the global master (5.1).
    await waitFor(() => expect(chat.switchConversation).toHaveBeenCalledWith("chat_global"));
    const sees = await screen.findByRole("group", { name: "Master chat sees" });
    // Web Studio serves one computer; its project list has three projects.
    expect(within(sees).getAllByText(/\d/).map((chip) => chip.textContent)).toEqual(["1 computer", "3 projects"]);
    // The agents source is off on this host (studio_v2_agents): no chip for it.
    expect(within(sees).queryByText(/agents?$/)).toBeNull();
    // No signed-in owner yet: the connector source is not read and no connector chip shows.
    expect(connectorsSource.list).not.toHaveBeenCalled();
    expect(within(sees).getAllByText(/./).map((chip) => chip.textContent)).toEqual(["Sees", "1 computer", "3 projects"]);
  });

  it("names the owner's connectors after the counts once loaded, nothing while loading or with none, and generic copy on failure", async () => {
    const chat = chatState();
    const view = render(<WebViewHost chat={chat} cacheScope={owner("user_web")} />);
    // Chat opens on the global master by itself once per app start; open it here so this case stands alone.
    await waitFor(() => expect(command("Open Matrix chat")).toBeDefined());
    act(() => command("Open Matrix chat")!.run());
    const sees = await screen.findByRole("group", { name: "Master chat sees" });
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(1));
    // Loading: the counts only.
    expect(within(sees).getAllByText(/./).map((chip) => chip.textContent)).toEqual(["Sees", "1 computer", "3 projects"]);
    answer(0, { status: "ready", error: null, connectors: [linear, github] });
    await waitFor(() => expect(within(sees).getAllByText(/./).map((chip) => chip.textContent))
      .toEqual(["Sees", "1 computer", "3 projects", "Linear · ENG", "GitHub"]));
    // A different owner: the prior owner's names go at once and the read starts over.
    view.rerender(<WebViewHost chat={chat} cacheScope={owner("user_other")} />);
    await waitFor(() => expect(screen.queryByText("Linear · ENG")).toBeNull());
    enterStudio();
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(2));
    expect(connectorReads[0]!.signal.aborted).toBe(true);
    answer(1, { status: "ready", error: null, connectors: [] });
    await waitFor(() => expect(screen.queryByText("GitHub")).toBeNull());
    expect(within(screen.getByRole("group", { name: "Master chat sees" })).getAllByText(/./).map((chip) => chip.textContent))
      .toEqual(["Sees", "1 computer", "3 projects"]);
    // A third owner whose inventories both fail: fixed copy, never the error text.
    view.rerender(<WebViewHost chat={chat} cacheScope={owner("user_third")} />);
    enterStudio();
    await waitFor(() => expect(connectorsSource.list).toHaveBeenCalledTimes(3));
    answer(2, { status: "error", error: "Could not load all connections.", connectors: [] });
    expect(await screen.findByText("Connectors unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Could not load all connections.")).toBeNull();
  });

  it("an ordinary chat shows no Sees row", async () => {
    const chat = chatState();
    const view = render(<WebViewHost chat={chat} />);
    await waitFor(() => expect(command("Open Matrix chat")).toBeDefined());
    act(() => command("Open Matrix chat")!.run());
    await screen.findByRole("group", { name: "Master chat sees" });
    chat.sessionId = "chat_week";
    view.rerender(<WebViewHost chat={{ ...chat }} />);
    await waitFor(() => expect(screen.queryByRole("group", { name: "Master chat sees" })).toBeNull());
  });

  it("the palette offers Open Matrix chat and one entry per scope, without shortcuts, each opening that scope's master", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    await waitFor(() => expect(command("Open Matrix chat")).toBeDefined());
    const entries = studioCommands.list().filter((entry) => entry.id.startsWith("chat.master."));
    expect(entries.map((entry) => entry.title)).toEqual(["Open Matrix chat", "Matrix chat · Global", "Matrix chat · Main computer"]);
    expect(entries.every((entry) => entry.shortcut === undefined)).toBe(true);
    act(() => command("Matrix chat · Main computer")!.run());
    expect(chat.switchConversation).toHaveBeenLastCalledWith("chat_main");
    expect(chatWindowOpen()).toBe(true);
    act(() => command("Open Matrix chat")!.run());
    expect(chat.switchConversation).toHaveBeenLastCalledWith("chat_global");
  });

  it("New… has Matrix chat, which opens the global master chat", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    await waitFor(() => expect(createActions.list().some((action) => action.id === "chat.master.new")).toBe(true));
    const action = createActions.list().find((entry) => entry.id === "chat.master.new")!;
    expect(action).toMatchObject({ label: "Matrix chat", group: "start" });
    expect(action.shortcut).toBeUndefined();
    chat.switchConversation.mockClear();
    act(() => action.run());
    expect(chat.switchConversation).toHaveBeenCalledWith("chat_global");
  });
});
