// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ChatAgentsContent,
  ChatAgentsWorkspace,
  useChatAgentsNavigation,
} from "@matrix-os/ui";
import {
  NativeAppChatNavigationHost,
  useNativeAppChatNavigation,
} from "../../desktop/src/renderer/src/features/chat/native-app-chat-navigation";
import type { ChatAgentClient } from "../../packages/ui/src/chat-agents/client";
import { openDesktopRabbitCreation, useDesktopRabbitCreationRequest } from "../../desktop/src/renderer/src/features/rabbits/new-rabbit-chat";
import { invoke } from "../../desktop/src/renderer/src/lib/operator";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useDesktopSurfaces } from "../../desktop/src/renderer/src/stores/desktop-surfaces";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { clientFixture } from "./chat-agents-fixture";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ ok: true })),
}));

const { unavailable } = vi.hoisted(() => ({ unavailable: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: unavailable } }));

HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close() { this.removeAttribute("open"); };

function OpenAgentDraft({ client }: { client: ChatAgentClient }) {
  const navigation = useChatAgentsNavigation();
  return <button type="button" onClick={() => navigation?.open({ client, view: "library" })}>
    Open other window Agents
  </button>;
}

function ChatWindow({ tabId, client, withDraftControl = false, acceptLocalCreation = false }: {
  tabId: string;
  client: ChatAgentClient;
  withDraftControl?: boolean;
  acceptLocalCreation?: boolean;
}) {
  const agentCreation = useDesktopRabbitCreationRequest(tabId, client, acceptLocalCreation, { onOpened: () => undefined });
  return <section data-testid={`chat-window-${tabId}`}>
    <ChatAgentsWorkspace>
      <NativeAppChatNavigationHost
        active
        tabId={tabId}
        client={{ agents: client } as never}
        onStartChat={vi.fn()}
        runtimeSlot="primary"
        authGeneration={7}
      />
      {withDraftControl ? <OpenAgentDraft client={client} /> : null}
      <ChatAgentsContent client={client} scopeKey={`chat:${tabId}`} agentCreation={agentCreation}>
        <p>{tabId} Chat</p>
      </ChatAgentsContent>
    </ChatAgentsWorkspace>
  </section>;
}

afterEach(() => {
  cleanup();
  useNativeAppChatNavigation.setState(useNativeAppChatNavigation.getInitialState(), true);
  useConnection.setState(useConnection.getInitialState(), true);
  useDesktopSurfaces.setState(useDesktopSurfaces.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  vi.clearAllMocks();
});

function connectOwner() {
  useConnection.setState({ status: "signed-in", api: {} as ApiClient, userId: "owner", runtimeSlot: "recipient-slot", authGeneration: 7 });
  const setupChat = { create: vi.fn(), detail: vi.fn(), admitTurn: vi.fn(), cancelRun: vi.fn() };
  return { client: { ...clientFixture({ matrix: true }), setupChat }, setupChat };
}

it("opens the chosen owner’s Electron Desktop Chat before admitting any setup turn", async () => {
  const { client, setupChat } = connectOwner();
  act(() => openDesktopRabbitCreation());
  const tabId = useTabs.getState().activeTabId!;
  expect(useTabs.getState().tabs.find(tab => tab.id === tabId)).toMatchObject({ workRoute: "chat", chatView: "index" });
  render(<>
    <ChatWindow tabId="unrelated" client={client} acceptLocalCreation />
    <ChatWindow tabId={tabId} client={client} acceptLocalCreation />
  </>);
  const selected = within(screen.getByTestId(`chat-window-${tabId}`));
  expect(await selected.findByRole("button", { name: "Start from scratch" })).toBeTruthy();
  expect(within(screen.getByTestId("chat-window-unrelated")).queryByRole("region", { name: "Agent recipes" })).toBeNull();
  expect(setupChat.create).not.toHaveBeenCalled();
  expect(setupChat.admitTurn).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([{ userId: "other-owner" }, { runtimeSlot: "other-slot" }, { authGeneration: 8 }])(
  "drops the local intent when its Electron Desktop connection changes before the target mounts (%j)", changes => {
    const { client, setupChat } = connectOwner();
    act(() => openDesktopRabbitCreation());
    const tabId = useTabs.getState().activeTabId!;
    const original = useConnection.getState();
    useConnection.setState(changes);
    const view = render(<ChatWindow tabId={tabId} client={client} acceptLocalCreation />);
    expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
    act(() => useConnection.setState(original));
    view.rerender(<ChatWindow tabId={tabId} client={client} acceptLocalCreation />);
    expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
    expect(setupChat.admitTurn).not.toHaveBeenCalled();
  },
);

it("reports unavailable when there is no exact native owner connection", () => {
  const initialTab = useTabs.getState().activeTabId;
  openDesktopRabbitCreation();
  expect(unavailable).toHaveBeenCalledWith("Agent creation is unavailable on this computer.");
  expect(useTabs.getState().activeTabId).toBe(initialTab);
});

it("opens a native recipe only in the selected Chat workspace and preserves another window's unsaved Agent draft", async () => {
  const targetClient = clientFixture({ matrix: true });
  const otherClient = clientFixture({ matrix: true });
  render(<>
    <ChatWindow tabId="other-chat" client={otherClient} withDraftControl />
    <ChatWindow tabId="target-chat" client={targetClient} />
  </>);

  const otherWindow = within(screen.getByTestId("chat-window-other-chat"));
  fireEvent.click(otherWindow.getByRole("button", { name: "Open other window Agents" }));
  fireEvent.click(await otherWindow.findByRole("button", { name: "New Agent" }));
  fireEvent.click(await otherWindow.findByRole("button", { name: "Start from scratch" }));
  fireEvent.change(otherWindow.getByRole("textbox", { name: "Name" }), {
    target: { value: "Keep this unsaved draft" },
  });
  fireEvent.change(otherWindow.getByRole("textbox", { name: "Instructions" }), {
    target: { value: "Do not discard these unsaved instructions." },
  });

  act(() => useNativeAppChatNavigation.getState().queue({
    requestId: "request-target-window",
    view: "recipes",
    runtimeSlot: "primary",
    authGeneration: 7,
  }, "target-chat"));

  const targetWindow = within(screen.getByTestId("chat-window-target-chat"));
  expect(await targetWindow.findByRole("region", { name: "Agent recipes" })).toBeTruthy();
  await waitFor(() => expect(useNativeAppChatNavigation.getState().pending).toBeNull());
  expect((otherWindow.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value)
    .toBe("Keep this unsaved draft");
  expect((otherWindow.getByRole("textbox", { name: "Instructions" }) as HTMLTextAreaElement).value)
    .toBe("Do not discard these unsaved instructions.");
});
