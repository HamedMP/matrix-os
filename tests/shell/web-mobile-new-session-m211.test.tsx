// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: ({ initialSessionId }: { initialSessionId?: string }) => <div data-testid="terminal-app">{initialSessionId}</div>,
}));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));
vi.mock("../../shell/src/components/mobile/MobileChatApp.js", async () => {
  const { useChatContext } = await import("../../shell/src/stores/chat-context.js");
  return { MobileChatApp: () => <div data-testid="mobile-chat-app">{useChatContext()?.sessionId}</div> };
});
const { mockNewChat } = vi.hoisted(() => ({ mockNewChat: vi.fn(async () => undefined) }));
vi.mock("../../shell/src/stores/chat-context.js", () => ({ useChatContext: () => ({ newChat: mockNewChat, sessionId: "existing-chat" }) }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const WORKSPACE = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(overrides: Record<string, (init?: RequestInit) => Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [prefix, respond] of Object.entries(overrides)) if (url.includes(prefix)) return respond(init);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderSwitch() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

async function openSheet() {
  renderSwitch();
  fireEvent.click(await screen.findByRole("button", { name: "New session" }));
  return screen.findByRole("dialog", { name: "New session" });
}

describe("Web Mobile New session sheet matches M2.11 (Figma 3216:2170)", () => {
  beforeEach(() => {
    mockNewChat.mockClear();
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("offers Agent, Terminal or Chat, where it starts, and which agent, like Native", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    await openSheet();
    const kinds = screen.getAllByRole("radio").filter((radio) => ["Agent", "Terminal", "Chat"].includes(radio.getAttribute("aria-label") ?? radio.textContent ?? ""));
    expect(kinds.map((radio) => [radio.textContent, radio.getAttribute("aria-checked")])).toEqual([["Agent", "true"], ["Terminal", "false"], ["Chat", "false"]]);
    expect(screen.getByText("Online")).toBeInTheDocument();
    const harnesses = screen.getByRole("radiogroup", { name: "Agent" });
    expect([...harnesses.querySelectorAll("[role=radio]")].map((radio) => radio.textContent)).toEqual(["Claude", "Codex", "OpenCode", "Pi"]);
    expect(screen.getByRole("button", { name: /^Start on / })).toBeEnabled();
  });

  it("names the page's own computer 'This computer' when the computer list does not include it (QA phone receipt c12cf3d727)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({
      "/api/auth/computers": () => json({ items: [{ handle: "bob", runtimeSlot: "laptop", label: "QA Laptop", availability: "available", kind: "owned", gatewayPath: "/vm/bob?runtime=laptop", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "laptop" }),
    }));
    const sheet = await openSheet();
    expect(sheet).toHaveTextContent("This computer");
    expect(sheet).not.toHaveTextContent("this computer");
  });

  it("starts an agent in a new tab with the chosen harness and task, then opens it (MB-S6)", async () => {
    const fetchMock = routes({ "/api/agents/spawn": () => json({ node: { id: "n1", workspaceId: WORKSPACE, tabId: TAB }, replayed: false }) });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    await openSheet();
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "Fix the flaky reconnect test" } });
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    expect(await screen.findByTestId("terminal-app")).toHaveTextContent(`${WORKSPACE}:${TAB}`);
    const spawn = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/agents/spawn"));
    expect(spawn?.[1]?.method).toBe("POST");
    expect(spawn?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(spawn?.[1]?.body))).toMatchObject({ target: "tab", harness: "codex", task: "Fix the flaky reconnect test", background: true });
  });

  it("says to update Matrix when the computer cannot start agents, and keeps the task", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    await openSheet();
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "Write the release notes" } });
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Update Matrix on .+ to start agents from the phone\.$/);
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Write the release notes");
  });

  it("Chat opens a new conversation in place, inside Studio (M5.1), and Back returns", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    await openSheet();
    fireEvent.click(screen.getByRole("radio", { name: "Chat" }));
    expect(screen.queryByRole("textbox", { name: "Task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    expect(await screen.findByTestId("mobile-chat-app")).toBeInTheDocument();
    expect(mockNewChat).toHaveBeenCalledTimes(1);
    expect(useMobileShellStore.getState()).toMatchObject({ classic: false });
    fireEvent.click(screen.getByRole("button", { name: "Back to Studio" }));
    expect(screen.queryByTestId("mobile-chat-app")).toBeNull();
    expect(await screen.findByRole("button", { name: "New session" })).toBeInTheDocument();
  });

  it("reopens the existing conversation from More without a new draft or an online computer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/auth/computers": () => json({ items: [], hasMore: false, limit: 20, selectedSlot: null }) }));
    renderSwitch();
    fireEvent.click(await screen.findByRole("tab", { name: "More" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Chats/ }));
    expect(await screen.findByTestId("mobile-chat-app")).toHaveTextContent("existing-chat");
    expect(mockNewChat).not.toHaveBeenCalled();
  });

  it("tells floating sheets to clear the tab bar only while the tab bar shows", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    const root = document.documentElement;
    await openSheet();
    expect(root.style.getPropertyValue("--mx-bottom-chrome")).toBe("57px");
    fireEvent.click(screen.getByRole("radio", { name: "Chat" }));
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    await screen.findByTestId("mobile-chat-app");
    expect(root.style.getPropertyValue("--mx-bottom-chrome")).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Back to Studio" }));
    await screen.findByRole("button", { name: "New session" });
    expect(root.style.getPropertyValue("--mx-bottom-chrome")).toBe("57px");
    cleanup();
    expect(root.style.getPropertyValue("--mx-bottom-chrome")).toBe("");
  });
});
