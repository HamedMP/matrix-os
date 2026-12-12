// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMasterScope } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma 5.1 `3060:17209` on Web Studio: a master chat tab's subheader says "Matrix", what it sees, and offers the
// Global | <computer> | <project> switch; a scope without a master is ensured on the gateway, then opened.
const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatSurface } = await import("../../shell/src/components/studio/WebChatSurface");
const { MasterChatsChromeProvider, useMasterChatsChrome } = await import("../../packages/ui/src/chat/MasterChatChrome");

/** The gateway's master chats: global exists; another scope's master appears once ensured. */
function fakeClient() {
  const masters = new Map<ChatMasterScope, string>([["global", "chat_global"]]);
  const master = (scope: ChatMasterScope) => ({ scope, record: { chat: { id: masters.get(scope)!, title: "Master chat" } } });
  return {
    ensureMaster: vi.fn(async (scope: ChatMasterScope) => {
      if (!masters.has(scope)) masters.set(scope, scope === "computer:primary" ? "chat_main" : `chat_${masters.size}`);
      return master(scope) as never;
    }),
    listMasters: vi.fn(async () => [...masters.keys()].map(master) as never),
  };
}

function chatState(sessionId: string, switchConversation = vi.fn()): ChatState {
  return {
    messages: [], conversations: [], busy: false, connected: true, sessionId, activeConversationTitle: "Plan my week",
    newChat: vi.fn(), switchConversation, submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

/** WebStudio in miniature: the master chats it reads and the Chat tab it renders. */
function Studio({ client, chat }: { client: ReturnType<typeof fakeClient>; chat: ChatState }) {
  const masters = useMasterChatsChrome({ client, enabled: flag.value === true, computer: { id: "computer:primary", label: "Main computer" },
    openChat: (chatId) => chat.switchConversation(chatId) });
  return <MasterChatsChromeProvider value={masters.chrome}><WebChatSurface chat={chat} active visible computerLabel="Main computer" windowId="chat-window" /></MasterChatsChromeProvider>;
}

const subheader = (container: HTMLElement) => container.querySelector<HTMLElement>(".st-surface-subheader")!;

beforeEach(() => {
  flag.value = true;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

describe("Web Studio master chat chrome (Figma 5.1)", () => {
  // Fault (WS-3 handoff): the pinned master chat opened as an ordinary chat, titled "Master chat" with no scope switch.
  it("titles the master chat Matrix, says what it sees, and switches scope through the gateway", async () => {
    const client = fakeClient();
    const switchConversation = vi.fn();
    const view = render(<Studio client={client} chat={chatState("chat_global", switchConversation)} />);
    const header = subheader(view.container);
    await waitFor(() => expect(within(header).getByText("Matrix")).toBeInTheDocument());
    expect(within(header).getByText("Master chat · sees every computer and project")).toBeInTheDocument();
    const scopes = within(header).getByRole("radiogroup", { name: "Master chat scope" });
    expect(within(scopes).getAllByRole("radio").map((radio) => [radio.textContent, radio.getAttribute("aria-checked")]))
      .toEqual([["Global", "true"], ["Main computer", "false"]]);
    fireEvent.click(within(scopes).getByRole("radio", { name: "Main computer" }));
    await waitFor(() => expect(switchConversation).toHaveBeenCalledWith("chat_main"));
    expect(client.ensureMaster).toHaveBeenCalledWith("computer:primary");
    // The ensured master is listed again, so the tab that opens it gets its own chrome.
    view.rerender(<Studio client={client} chat={chatState("chat_main", switchConversation)} />);
    await waitFor(() => expect(within(subheader(view.container)).getByText("Master chat · sees Main computer")).toBeInTheDocument());
    expect(within(subheader(view.container)).getByRole("radio", { name: "Main computer" })).toHaveAttribute("aria-checked", "true");
  });

  it("leaves an ordinary chat's title and has no scope switch", async () => {
    const client = fakeClient();
    const view = render(<Studio client={client} chat={chatState("chat_plain")} />);
    await waitFor(() => expect(client.listMasters).toHaveBeenCalled());
    expect(within(subheader(view.container)).queryByRole("radiogroup", { name: "Master chat scope" })).toBeNull();
    expect(within(subheader(view.container)).queryByText("Matrix")).toBeNull();
    expect(screen.queryByText("Master chat · sees every computer and project")).toBeNull();
  });
});
