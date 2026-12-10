// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
const { bindBrowserRunsClient, createBrowserRunsFixtureClient } = await import("../../packages/ui/src/browser-runs/index.js");
let unbindRuns = () => {};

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
  // The slot renders only with a gateway client bound (the host binds one); the fixture stands in for it here.
  unbindRuns = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") }));
});
afterEach(() => { cleanup(); unbindRuns(); vi.unstubAllGlobals(); window.localStorage.clear(); });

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

  // #28f 84.7 (t1jb): the failed card had no Retry on Web; it re-runs the run's Chat turn through the chat's retry.
  it("offers Retry on a failed run and re-runs its Chat turn", async () => {
    const start = vi.fn(async () => true);
    const browserRetry = { target: { chatId: "chat-expenses", turnId: "cturn_expenses", runId: "turn-6", busy: false }, start };
    render(<WebChatTabSurface chat={{ ...chatState("chat-expenses"), browserRetry }} active visible />);
    const cards = await screen.findAllByTestId("browser-run-card");
    fireEvent.click(within(cards[0]!).getByRole("button", { name: "Retry" }));
    expect(start).toHaveBeenCalledWith("cturn_expenses");
  });
});
