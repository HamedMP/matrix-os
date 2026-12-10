// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma 5.12 `3067:22235` on Web Studio Chat: "Fork side chat" (turn menu) and /btw open the side chat as a docked,
// full-height right panel beside the transcript, never a card floating over it. × and Escape close it.
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");

/** The side-chat routes the panel reads; everything else this surface asks for stays in flight. */
let forkedFrom: { seq: number; turn: number } | undefined;
beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.endsWith("/rewinds/latest")) return Response.json({ latest: null });
    if (path === "/api/chats/chat_dock/side-chat") {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { forkedFromMessageId?: string | null };
        forkedFrom = body.forkedFromMessageId ? { seq: 1, turn: 1 } : undefined;
      }
      return Response.json({ threadId: `side_${"a".repeat(32)}`, messages: [], ...(forkedFrom ? { forkedFrom } : {}) });
    }
    return new Promise<Response>(() => {});
  }));
});
beforeEach(() => {
  forkedFrom = undefined;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); window.localStorage.clear(); });

function chatState(): ChatState {
  return {
    messages: [{ id: "msg_turn_one", role: "user", content: "Plan the sprint", timestamp: 1000 }],
    conversations: [], busy: false, connected: true, sessionId: "chat_dock", loadedChatId: "chat_dock",
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

async function forkSideChat() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "Turn actions" }), { key: "Enter" });
  fireEvent.click(within(screen.getByRole("menu", { name: "Turn actions" })).getByRole("menuitem", { name: /Fork side chat/ }));
  return screen.findByRole("complementary", { name: "Side chat" });
}

describe("Web Studio Chat side chat dock (Figma 5.12)", () => {
  // Fault (QA): the side chat floated over the transcript as a "/btw side chat" card with the fork turn said three times.
  it("docks Fork side chat as a right panel beside the transcript, headed with the fork turn once", async () => {
    render(<WebChatTabSurface chat={chatState()} active visible />);
    const panel = await forkSideChat();
    const dock = panel.closest('[data-slot="side-chat-dock"]');
    expect(dock).not.toBeNull();
    expect(panel).toHaveAttribute("data-placement", "docked-right");
    // Fault (QA 512c): the dock shrank to ~160 px, so the header wrapped and the composer read "Ask on". Figma's side
    // chat is a 360 px panel; the transcript column shrinks instead, and the header stays on one line.
    expect(panel.style.width).toBe("360px");
    expect(panel.style.minWidth).toBe("320px");
    expect(panel.className).not.toMatch(/max-w-\[/);
    expect(within(panel).getByTestId("side-chat-head").className).toContain("whitespace-nowrap");
    // A sibling of the transcript column, not inside it (so it never overlays the conversation).
    expect(dock!.contains(screen.getByText("Plan the sprint"))).toBe(false);
    expect(screen.getByRole("log").contains(panel)).toBe(false);
    const header = within(panel).getByTestId("side-chat-head");
    await waitFor(() => expect(within(header).getByText("forked from turn 1")).toBeInTheDocument());
    expect(within(header).getByText("Side chat")).toBeInTheDocument();
    expect(within(panel).getByText("Reads the main run; never interrupts it.")).toBeInTheDocument();
    expect(within(panel).getByPlaceholderText("Ask on the side…")).toBeInTheDocument();
    expect(screen.queryByText("/btw side chat")).toBeNull();
    expect(screen.queryByText(/Ask about this chat/)).toBeNull();
    expect(within(panel).getAllByText(/forked from turn/i)).toHaveLength(1);
  });

  it("closes with × and with Escape from inside the panel", async () => {
    render(<WebChatTabSurface chat={chatState()} active visible />);
    let panel = await forkSideChat();
    fireEvent.click(within(panel).getByRole("button", { name: "Close side chat" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Side chat" })).toBeNull());

    panel = await forkSideChat();
    fireEvent.keyDown(within(panel).getByRole("textbox", { name: "Ask side chat" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Side chat" })).toBeNull());
  });
});
