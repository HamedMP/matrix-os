// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma 93.5 "Chat · run on a computer" in the Web Studio Chat tab: the context row's computer opens the Run on menu
// with the owner's computers; a new chat opens the chosen computer, a started chat stays on its computer.
const navigation = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
vi.mock("../../shell/src/lib/web-computer-inventory", async (original) => ({
  ...await original<typeof import("../../shell/src/lib/web-computer-inventory")>(),
  openWebComputer: navigation.open,
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");

const computer = (runtimeSlot: string, label: string, availability = "available") => ({
  handle: "alice", runtimeSlot, label, availability, kind: "customer", capabilities: [],
  gatewayPath: runtimeSlot === "primary" ? "/vm/alice" : `/vm/alice?runtime=${runtimeSlot}`,
});
const inventory = { items: [computer("primary", "Main Computer"), computer("work", "Additional Computer")], hasMore: false, limit: 20, selectedSlot: "primary" };

function chatState(started: boolean): ChatState {
  return {
    messages: started ? [{ id: "msg_user", role: "user", content: "hello", timestamp: 1000 }] : [],
    conversations: [], busy: false, connected: true, sessionId: started ? "chat_started" : null,
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

async function openRunOn() {
  fireEvent.click(await screen.findByRole("button", { name: "Run on Main Computer" }));
  return screen.findByRole("listbox", { name: "Run on" });
}

beforeEach(() => {
  navigation.open.mockReset();
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) return Response.json(inventory);
    if (url.endsWith("/api/system/info")) return Response.json({ runtime: { runtimeSlot: "primary", machineId: "m_1" } });
    return new Promise<Response>(() => {});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Web Studio Chat Run on (Figma 93.5)", () => {
  // Fault: the context row only named the computer, with no way to pick where a new chat runs.
  it("opens Run on from the context row and opens the chosen computer for a new chat", async () => {
    render(<WebChatTabSurface chat={chatState(false)} active visible />);
    const list = await openRunOn();
    expect(within(screen.getByTestId("composer-context-row")).getByRole("button", { name: "Run on Main Computer" })).toBeInTheDocument();
    const options = within(list).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["Main Computer", "Additional Computer"]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(options[1]!);
    expect(navigation.open).toHaveBeenCalledWith("/vm/alice?runtime=work");
  });

  // Fault: a started chat could move to another computer, splitting its history.
  it("keeps a started chat on its computer and says how to switch", async () => {
    render(<WebChatTabSurface chat={chatState(true)} active visible />);
    const list = await openRunOn();
    const other = within(list).getByRole("option", { name: "Additional Computer, Start a new chat to switch" });
    fireEvent.click(other);
    expect(navigation.open).not.toHaveBeenCalled();
  });
});
