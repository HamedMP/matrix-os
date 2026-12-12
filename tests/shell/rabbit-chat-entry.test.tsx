// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatAgentsContent, ChatAgentsWorkspace } from "@matrix-os/ui";
import type { ChatApp } from "../../shell/src/components/ChatApp";
import { CanvasWindow } from "../../shell/src/components/canvas/CanvasWindow";
import { DesktopWindow } from "../../shell/src/components/desktop/DesktopWindow";
import { WebTabSurface } from "../../shell/src/components/studio/WebTabSurfaces";
import { openWebRabbitCreation, useWebRabbitCreationRequest } from "../../shell/src/components/rabbits/new-rabbit-chat";
import { WebRabbitCreationHost } from "../../shell/src/components/rabbits/WebRabbitCreationHost";
import { HostedChatDefaultsSession } from "../../shell/src/components/settings/sections/chat-defaults-session";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { useCanvasTransform } from "../../shell/src/hooks/useCanvasTransform";
import { ChatProvider } from "../../shell/src/stores/chat-context";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager, type AppWindow } from "../../shell/src/hooks/useWindowManager";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { useWebStudioShell } from "../../shell/src/stores/studio/studio-shell";
import { clientFixture } from "../desktop/chat-agents-fixture";

const { clerk, unavailable } = vi.hoisted(() => ({
  clerk: { user: { id: "owner" }, session: { id: "session" } },
  unavailable: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));
vi.mock("sonner", () => ({ toast: { error: unavailable } }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ send: vi.fn(), subscribe: vi.fn(() => () => undefined) }) }));
vi.mock("../../shell/src/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("../../shell/src/components/file-browser/FileResourceSharing", () => ({ FileResourceSharing: () => null }));
vi.mock("../../shell/src/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("../../shell/src/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("../../shell/src/components/ChatApp", () => ({ ChatApp: MountedChatIngress }));

function MountedChatIngress({ agentClient, authorityKey, agentCreationWindowId, active, visible }: Partial<React.ComponentProps<typeof ChatApp>>) {
  const agentCreation = useWebRabbitCreationRequest(agentCreationWindowId, agentClient, authorityKey, Boolean(active && visible), { onOpened: () => undefined });
  return <ChatAgentsWorkspace>
    <ChatAgentsContent client={agentClient} scopeKey={authorityKey ?? ""} agentCreation={agentCreation}><p>Chat fixture</p></ChatAgentsContent>
  </ChatAgentsWorkspace>;
}
function chatFixture() {
  const setupChat = { create: vi.fn(), detail: vi.fn(), admitTurn: vi.fn(), cancelRun: vi.fn() };
  const chat = { authorityKey: "owner:slot", gatewayUrl: getGatewayUrl(), agentClient: { ...clientFixture({ matrix: true }), setupChat }, isCurrentAuthority: () => true } as Partial<ChatState> as ChatState;
  return { chat, setupChat };
}
function OwnerHost({ chat }: { chat: ChatState }) {
  return <HostedChatDefaultsSession userId="owner" sessionId="session">
    <WebRabbitCreationHost chat={chat} />
  </HostedChatDefaultsSession>;
}

function OwnerWindow({ mode, win, chat }: { mode: "canvas" | "desktop" | "studio"; win: AppWindow; chat: ChatState }) {
  const noop = () => undefined;
  if (mode === "studio") return <WebTabSurface win={win} chat={chat} active />;
  if (mode === "canvas") return <ChatProvider value={chat}><CanvasWindow win={win} /></ChatProvider>;
  return <DesktopWindow win={win} chat={chat} dockPosition="bottom" fullscreenWindowId={null} interacting={false}
    minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop} onDragEnd={noop} onDragMove={noop}
    onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop} onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} />;
}

beforeEach(() => {
  clerk.user.id = "owner";
  clerk.session.id = "session";
  unavailable.mockClear();
  resetWindowManagerLayoutPersistenceForTests();
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  useWebStudioShell.setState({ active: false, available: false });
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.matrixSelfHosted;
  resetWindowManagerLayoutPersistenceForTests();
  vi.restoreAllMocks();
});

it.each(["canvas", "desktop", "studio"] as const)("opens owner Chat on Web %s before it sends any setup turn", async mode => {
  useDesktopMode.setState({ mode: mode === "desktop" ? "desktop" : "canvas" });
  if (mode !== "desktop") useWebStudioShell.setState({ active: true, available: mode === "studio" });
  const focusOnWindow = vi.spyOn(useCanvasTransform.getState(), "focusOnWindow").mockImplementation(() => undefined);
  const { chat, setupChat } = chatFixture();
  render(<OwnerHost chat={chat} />);
  expect(useWindowManager.getState().windows).toHaveLength(0);
  act(openWebRabbitCreation);
  const win = useWindowManager.getState().windows.find(window => window.path === "__chat__")!;
  expect(win.id).toBe(useWindowManager.getState().focusedWindowId);
  render(<MountedChatIngress agentClient={chat.agentClient} authorityKey={chat.authorityKey} agentCreationWindowId="other-window" active visible />);
  expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
  render(<OwnerWindow mode={mode} win={win} chat={chat} />);
  const start = await screen.findByRole("button", { name: "Start from scratch" });
  if (mode === "canvas") await waitFor(() => expect(focusOnWindow).toHaveBeenCalledWith(expect.objectContaining({ id: win.id }), expect.any(Number), expect.any(Number)));
  if (mode === "studio") expect(focusOnWindow).not.toHaveBeenCalled();
  expect(setupChat.create).not.toHaveBeenCalled();
  expect(setupChat.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(start);
  expect(await screen.findByRole("region", { name: "Agent setup conversation" })).toBeTruthy();
  expect(setupChat.create).toHaveBeenCalledOnce();
  expect(setupChat.admitTurn).not.toHaveBeenCalled();
});

it("drops a queued Web intent upon a Clerk session switch before the target mounts", () => {
  const { chat, setupChat } = chatFixture();
  render(<OwnerHost chat={chat} />);
  act(openWebRabbitCreation);
  const id = useWindowManager.getState().focusedWindowId!;
  clerk.session.id = "replacement";
  const mount = () => <MountedChatIngress agentClient={chat.agentClient} authorityKey={chat.authorityKey} agentCreationWindowId={id} active visible />;
  const view = render(mount());
  expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
  clerk.session.id = "session";
  view.rerender(mount());
  expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
  expect(setupChat.create).not.toHaveBeenCalled();
});

it("reports unavailable when there is no verified owner shell", () => {
  act(openWebRabbitCreation);
  expect(unavailable).toHaveBeenCalledWith("Agent creation is unavailable on this computer.");
  expect(useWindowManager.getState().windows).toHaveLength(0);
});

it("offers explicit legacy recovery on self-hosted Web without starting Chat or Hatch", () => {
  document.documentElement.dataset.matrixSelfHosted = "1";
  const { chat, setupChat } = chatFixture();
  render(<WebRabbitCreationHost chat={chat} />);
  act(openWebRabbitCreation);
  expect(useWindowManager.getState().windows).toHaveLength(0);
  expect(unavailable).toHaveBeenCalledWith("Agent creation is unavailable on this computer.", {
    action: { label: "Open Rabbits", onClick: expect.any(Function) },
  });
  act(() => unavailable.mock.calls[0]![1].action.onClick());
  expect(useWindowManager.getState().windows.map(win => win.path)).toEqual(["__rabbits__"]);
  expect(setupChat.create).not.toHaveBeenCalled();
});
