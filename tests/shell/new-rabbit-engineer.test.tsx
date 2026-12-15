// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatAgentsContent, ChatAgentsWorkspace } from "@matrix-os/ui";
import type { ChatApp } from "../../shell/src/components/ChatApp";
import { CommandPalette } from "../../shell/src/components/CommandPalette";
import { CanvasWindow } from "../../shell/src/components/canvas/CanvasWindow";
import { DesktopWindow } from "../../shell/src/components/desktop/DesktopWindow";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { NewRabbitOwnerSessionContext, useWebNewRabbitRequest } from "../../shell/src/components/studio/new-rabbit";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager, type AppWindow } from "../../shell/src/hooks/useWindowManager";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { ChatProvider } from "../../shell/src/stores/chat-context";
import { useCommandStore } from "../../shell/src/stores/commands";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { useWebStudioView } from "../../shell/src/stores/studio/studio-shell";
import { clientFixture } from "../desktop/chat-agents-fixture";

const controls = vi.hoisted(() => ({ gate: true as boolean | null, rabbit: true, toast: vi.fn() }));
vi.mock("@/components/studio/use-shell-studio-flags", () => ({
  useShellStudioFlags: () => ({ shell: controls.gate }),
  useShellFlagLookup: () => (flag: string) => flag === "studio_v2_rabbits" && controls.rabbit,
}));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ send: vi.fn(), subscribe: vi.fn(() => () => undefined) }) }));
vi.mock("@/components/file-browser/FileResourceSharing", () => ({ FileResourceSharing: () => null }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("sonner", () => ({ toast: { error: controls.toast } }));
vi.mock("@/components/Desktop", () => ({ Desktop: DesktopFixture }));
vi.mock("@/components/ChatApp", () => ({ ChatApp: ChatIngress }));

type BoundChatProps = React.ComponentProps<typeof ChatApp> & { agentCreationWindowId?: string };
function ChatIngress({ agentClient, authorityKey, agentCreationWindowId, active, visible }: BoundChatProps) {
  const agentCreation = useWebNewRabbitRequest(agentCreationWindowId, agentClient, authorityKey, Boolean(active && visible), { onOpened: () => undefined });
  return <section aria-label={agentCreationWindowId ?? "Other Chat"}><ChatAgentsWorkspace>
    <ChatAgentsContent client={agentClient} scopeKey={authorityKey ?? ""} agentCreation={agentCreation}><p>Chat fixture</p></ChatAgentsContent>
  </ChatAgentsWorkspace></section>;
}
function DesktopFixture({ chat }: { chat: ChatState }) {
  const windows = useWindowManager(state => state.windows);
  const mode = useDesktopMode(state => state.mode);
  return <ChatProvider value={chat}>{windows.map(win => (
    mode === "canvas" ? <CanvasWindow key={win.id} win={win} /> : <DesktopWindowFixture key={win.id} win={win} chat={chat} />
  ))}</ChatProvider>;
}
function DesktopWindowFixture({ win, chat }: { win: AppWindow; chat: ChatState }) {
  const noop = () => undefined;
  return <DesktopWindow win={win} chat={chat} dockPosition="bottom" fullscreenWindowId={null} interacting={false}
    minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop} onDragEnd={noop} onDragMove={noop}
    onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop} onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} />;
}
function chatFixture() {
  const setupChat = { create: vi.fn(async () => { throw new Error("Setup is temporarily unavailable"); }),
    detail: vi.fn(), admitTurn: vi.fn(), cancelRun: vi.fn() };
  const agentClient = { ...clientFixture({ matrix: true }), setupChat };
  return { setupChat, chat: { gatewayUrl: getGatewayUrl(), authorityKey: "owner:slot", isCurrentAuthority: () => true,
    agentClient, messages: [], conversations: [] } as unknown as ChatState };
}
function App({ chat, isCurrentOwnerSession }: { chat: ChatState; isCurrentOwnerSession?: () => boolean }) {
  const [query] = React.useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const [paletteOpen, setPaletteOpen] = React.useState(true);
  return <QueryClientProvider client={query}><NewRabbitOwnerSessionContext.Provider value={isCurrentOwnerSession ?? null}>
    <WebViewHost chat={chat} /><button type="button" onClick={() => setPaletteOpen(true)}>Show palette</button>
    <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
  </NewRabbitOwnerSessionContext.Provider></QueryClientProvider>;
}
beforeEach(() => {
  resetWindowManagerLayoutPersistenceForTests();
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  useWebStudioView.getState().setScope(null);
  controls.gate = true;
  controls.rabbit = true;
  controls.toast.mockClear();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
});
afterEach(() => { cleanup(); resetWindowManagerLayoutPersistenceForTests(); vi.unstubAllGlobals(); });

it.each(["desktop", "canvas", "studio"] as const)("opens the exact owner chooser from the Web %s palette without a setup write", async mode => {
  useDesktopMode.setState({ mode: mode === "canvas" ? "canvas" : "desktop" });
  const { chat, setupChat } = chatFixture();
  render(<App chat={chat} isCurrentOwnerSession={() => true} />);
  if (mode === "studio") {
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    expect(screen.getByTestId("web-studio")).toBeTruthy();
  }
  const rows = screen.getAllByRole("option", { name: /New rabbit/ });
  expect(rows).toHaveLength(1);
  fireEvent.click(rows[0]!);
  const id = useWindowManager.getState().focusedWindowId!;
  expect(useWindowManager.getState().getWindow(id)?.path).toBe("__chat__");
  expect(await within(screen.getByRole("region", { name: id })).findByRole("button", { name: "Start from scratch" })).toBeTruthy();
  expect(setupChat.create).not.toHaveBeenCalled();
  expect(setupChat.admitTurn).not.toHaveBeenCalled();
});

it("keeps the Web launcher cold and off and refuses a host without an owner session", () => {
  controls.gate = null;
  const { chat } = chatFixture();
  const view = render(<App chat={chat} />);
  expect(screen.queryByRole("option", { name: /New rabbit/ })).toBeNull();
  controls.gate = true; controls.rabbit = false;
  view.rerender(<App chat={chat} />);
  expect(screen.queryByRole("option", { name: /New rabbit/ })).toBeNull();
  controls.rabbit = true;
  view.rerender(<App chat={chat} />);
  fireEvent.click(screen.getByRole("option", { name: /New rabbit/ }));
  expect(controls.toast).toHaveBeenCalled();
  expect(useWindowManager.getState().windows).toHaveLength(0);
});

it("drops a queued Web request if the Clerk session is replaced before the window mounts", () => {
  const { chat, setupChat } = chatFixture();
  let liveSession = true;
  render(<App chat={chat} isCurrentOwnerSession={() => liveSession} />);
  act(() => {
    [...useCommandStore.getState().commands.values()].find(command => command.label === "New rabbit")!.execute();
    liveSession = false;
  });
  expect(document.querySelector('[data-agent-surface="recipes"]')).toBeNull();
  expect(setupChat.create).not.toHaveBeenCalled();
});

it("keeps the existing Web setup composer and its unsent text when New rabbit is repeated", async () => {
  useDesktopMode.setState({ mode: "desktop" });
  const { chat, setupChat } = chatFixture();
  render(<App chat={chat} isCurrentOwnerSession={() => true} />);
  fireEvent.click(screen.getByRole("option", { name: /New rabbit/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message about this agent" });
  await waitFor(() => expect(composer.disabled).toBe(false));
  fireEvent.change(composer, { target: { value: "Prepare my private weekly report." } });
  expect(composer.value).toBe("Prepare my private weekly report.");
  fireEvent.click(screen.getByRole("button", { name: "Show palette" }));
  fireEvent.click(screen.getByRole("option", { name: /New rabbit/ }));
  expect(screen.getByRole("textbox", { name: "Message about this agent" })).toBe(composer);
  expect(composer.value).toBe("Prepare my private weekly report.");
  expect(setupChat.create).toHaveBeenCalledOnce();
  expect(setupChat.admitTurn).not.toHaveBeenCalled();
});
