// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// WS-5 owner-resolved mount for WS-9's Browser Use card (bugs/cloud-browser-use-ws5-mount.md): the active transcript
// moved from ChatApp to WebChatConversationColumn, so the card must render there for the selected chat, in both the
// Studio Chat tab and the legacy Chat, and only while the browser-runs flag is on.
const flags = vi.hoisted(() => ({ studio: true as boolean | null, browserRuns: true }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flags.studio }));
vi.mock("../../shell/src/components/studio/use-shell-studio-flags", async (original) => ({
  ...await original<typeof import("../../shell/src/components/studio/use-shell-studio-flags")>(),
  useShellFlagLookup: () => () => flags.browserRuns,
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");

function chatState(sessionId: string): ChatState {
  return {
    messages: [{ id: "msg_flights", role: "user", content: "Find me a flight to SFO", timestamp: 1000 }],
    conversations: [], busy: false, connected: true, sessionId,
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

beforeEach(() => {
  flags.studio = true;
  flags.browserRuns = true;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

describe("Browser Use card in the Web Chat transcript", () => {
  // Fault: the swap moved the transcript out of ChatApp and the card mount was lost (or rendered outside the transcript).
  it.each([true, false])("shows the selected chat's run card inside the transcript (Studio tab: %s)", async (studio) => {
    flags.studio = studio;
    const { container } = render(<WebChatTabSurface chat={chatState("chat-flights")} active visible />);
    const card = await screen.findByTestId("browser-run-card");
    expect(screen.getAllByTestId("browser-run-card")).toHaveLength(1);
    expect(card).toHaveTextContent("Browsing united.com");
    // Same scrolling transcript as the messages, after them.
    const transcript = screen.getByText("Find me a flight to SFO").closest('[role="log"]') ?? container;
    expect(transcript.contains(card)).toBe(true);
    expect(screen.getByText("Find me a flight to SFO").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Fault: the card leaks into chats with the flag off.
  it("renders no card while the browser-runs flag is off", async () => {
    flags.browserRuns = false;
    render(<WebChatTabSurface chat={chatState("chat-flights")} active visible />);
    await screen.findByText("Find me a flight to SFO");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId("browser-run-card")).toBeNull();
  });
});
