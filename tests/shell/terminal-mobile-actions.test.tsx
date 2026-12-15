// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneNode } from "../../shell/src/stores/terminal-store.js";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "../../shell/src/components/terminal/terminal-input-event.js";

vi.mock("@clerk/nextjs", () => {
  // Standalone UI fixture: no credentials or routine approval authority.
  const getToken = async () => null;
  return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) };
});

vi.mock("../../shell/src/components/terminal/PaneGrid.js", () => ({
  PaneGrid: ({ paneTree }: { paneTree: PaneNode }) => {
    const paneId = paneTree.type === "pane" ? paneTree.id : "pane-1";
    return <div data-testid="pane-grid" data-pane-id={paneId} />;
  },
}));

vi.mock("../../shell/src/components/terminal/TerminalKeyBar.js", () => ({
  TerminalKeyBar: () => <div data-testid="terminal-key-bar" />,
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    mode: "dark",
    colors: { background: "#101010", foreground: "#eeeeee", primary: "#d88944" },
    fonts: {},
  }),
}));

vi.mock("@/stores/terminal-settings", () => {
  const state = {
    appThemeId: "matrix-dark",
    themeId: "system",
    fontSize: 13,
    fontFamily: "JetBrains Mono",
    ligatures: true,
    cursorStyle: "block",
    smoothScroll: true,
    cursorBlink: true,
    setAppThemeId: () => {},
    setThemeId: () => {},
    setFontSize: () => {},
    setFontFamily: () => {},
    setLigatures: () => {},
    setCursorStyle: () => {},
    setSmoothScroll: () => {},
    setCursorBlink: () => {},
  };

  return {
    TERMINAL_FONT_FAMILIES: ["MesloLGS NF", "Berkeley Mono", "JetBrains Mono", "Fira Code"],
    DEFAULT_TERMINAL_THEME_ID: "dark",
    DEFAULT_TERMINAL_APP_THEME_ID: "matrix-dark",
    useTerminalSettings: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

import { TerminalApp } from "../../shell/src/components/terminal/TerminalApp.js";

const WORKSPACE_ID = `tws_${"3".repeat(32)}`;
const TAB_ID = `tt_${"4".repeat(32)}`;
const CREATED_TAB_ID = `tt_${"5".repeat(32)}`;

function terminalWorkspaceResponse() {
  return {
    id: WORKSPACE_ID,
    scope: "main",
    projectId: null,
    canonicalSize: { cols: 120, rows: 32 },
    status: "running",
    tabs: [{
      id: TAB_ID,
      workspaceId: WORKSPACE_ID,
      zellijTabId: 1,
      zellijPaneId: 2,
      name: "Terminal",
      cwd: "",
      status: "running",
      revision: 1,
      createdAt: "2026-08-11T00:00:00.000Z",
      updatedAt: "2026-08-11T00:00:00.000Z",
    }],
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
  };
}

function terminalRouteResponse(url: string, init?: RequestInit): Response | null {
  if (url.endsWith("/api/terminal/layout") && init?.method !== "PUT") {
    return new Response(JSON.stringify({ tabs: [] }));
  }
  if (url.endsWith("/api/terminal/workspaces") && init?.method !== "POST") {
    return new Response(JSON.stringify({ workspaces: [terminalWorkspaceResponse()] }));
  }
  if (url.endsWith("/api/terminal/workspaces/ensure") && init?.method === "POST") {
    return new Response(JSON.stringify({ workspace: terminalWorkspaceResponse() }));
  }
  if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
    return new Response(JSON.stringify({ tab: { id: CREATED_TAB_ID } }), { status: 201 });
  }
  return null;
}

describe("TerminalApp mobile actions", () => {
  beforeEach(() => {
    class ResizeObserverMock {
      observe = vi.fn();
      disconnect = vi.fn();
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/api/agents")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            agents: (["claude", "codex", "hermes", "opencode", "pi", "antigravity"] as const).map((id) => ({
              id,
              installState: "unknown",
              installed: null,
            })),
          }),
        });
      }
      const terminalResponse = terminalRouteResponse(url, init);
      if (terminalResponse) return Promise.resolve(terminalResponse);
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }));
  });

  it("shows the simplified mobile terminal actions above the accessory keybar", async () => {
    render(<TerminalApp mobile />);

    await waitFor(() => expect(screen.getByTestId("terminal-mobile-actions")).toBeTruthy());

    expect(screen.getByText("+ Session")).toBeTruthy();
    for (const name of ["New session", "Paste", "Search"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of ["Shell", "Pane", "Tab", "Cmd"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("opens the shared new-session menu and creates a canonical shell session from mobile", async () => {
    const fetchMock = vi.mocked(fetch);

    render(<TerminalApp mobile />);

    const newSession = await screen.findByRole("button", { name: "New session" });
    expect(newSession.getAttribute("aria-haspopup")).toBe("menu");
    expect(newSession.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(newSession);

    const menu = await screen.findByRole("menu", { name: "New session menu" });
    expect(newSession.getAttribute("aria-expanded")).toBe("true");
    expect(menu.textContent).toContain("NEW TAB");
    expect(screen.getByRole("menuitem", { name: /^Shell(?:\s+⌘T)?$/i })).toBeTruthy();

    fireEvent.click(newSession);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "New session menu" })).toBeNull());
    expect(newSession.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(newSession);
    await screen.findByRole("menu", { name: "New session menu" });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Shell(?:\s+⌘T)?$/i }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input, init]) => (
        String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ))).toBe(true);
    });

    expect(screen.queryByText("Mobile Shell")).toBeNull();
  });

  it("dispatches paste and search actions to the focused pane", async () => {
    const events: TerminalInputEventDetail[] = [];
    const listener = ((event: CustomEvent<TerminalInputEventDetail>) => {
      events.push(event.detail);
    }) as EventListener;
    window.addEventListener(TERMINAL_INPUT_EVENT, listener);

    render(<TerminalApp mobile />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Paste" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(events).toEqual([
      expect.objectContaining({ action: "paste" }),
      expect.objectContaining({ action: "search" }),
    ]);
    window.removeEventListener(TERMINAL_INPUT_EVENT, listener);
  });

  it("loads mobile new-session agent status once under React Strict Mode", async () => {
    const fetchMock = vi.mocked(fetch);

    render(
      <React.StrictMode>
        <TerminalApp mobile />
      </React.StrictMode>,
    );

    const newSession = await screen.findByRole("button", { name: "New session" });
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => (
        String(input).endsWith("/api/agents")
      )).length).toBeGreaterThanOrEqual(2);
    });
    fetchMock.mockClear();

    fireEvent.click(newSession);
    await screen.findByRole("menu", { name: "New session menu" });

    await waitFor(() => {
      const agentStatusCalls = fetchMock.mock.calls.filter(([input]) => (
        String(input).endsWith("/api/agents")
      ));
      expect(agentStatusCalls).toHaveLength(1);
    });
  });

  it("shows checking on mobile and launches directly while the status request is pending", async () => {
    const pendingAgentStatus = new Promise<Response>(() => {});
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/agents")) return pendingAgentStatus;
      const terminalResponse = terminalRouteResponse(url, init);
      if (terminalResponse) return Promise.resolve(terminalResponse);
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TerminalApp mobile />);
    fireEvent.click(await screen.findByRole("button", { name: "New session" }));

    const menu = await screen.findByRole("menu", { name: "New session menu" });
    expect(within(menu).getAllByText("Checking…")).toHaveLength(6);
    for (const label of ["Claude Code", "Codex", "Hermes", "OpenCode", "Pi"]) {
      expect(within(menu).getByRole("menuitem", { name: new RegExp(`${label}.*Checking`) })).toBeTruthy();
    }
    expect(within(menu).queryByText("Install")).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Claude Code.*Checking/ }));

    await waitFor(() => {
      const payloads = fetchMock.mock.calls
        .filter(([input, init]) => String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init?.body ?? "{}")) as { command?: string[] });
      expect(payloads).toEqual([{
        name: "Claude Code",
        cwd: "projects",
        managedLaunch: { harness: "claude" },
      }]);
      expect(payloads.some((payload) => payload.command?.some((part) => part.includes("npm install")))).toBe(false);
    });
  });

  it("shows Install on mobile only for an explicitly missing executable", async () => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/agents")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            agents: [
              { id: "claude", installState: "missing", installed: false },
              { id: "codex", installState: "unknown", installed: null },
              { id: "hermes", installState: "missing", installed: false },
              { id: "opencode", installState: "installed", installed: true },
              { id: "pi", installState: "unknown", installed: null },
            ],
          }),
        });
      }
      const terminalResponse = terminalRouteResponse(url, init);
      if (terminalResponse) return Promise.resolve(terminalResponse);
      return Promise.resolve({ ok: true, status: 201, json: async () => ({}) });
    }));

    render(<TerminalApp mobile />);
    fireEvent.click(await screen.findByRole("button", { name: "New session" }));

    const menu = await screen.findByRole("menu", { name: "New session menu" });
    await waitFor(() => {
      expect(within(menu).getByRole("menuitem", { name: /Claude Code.*Install/ })).toBeTruthy();
    });
    expect(within(menu).getAllByText("Install")).toHaveLength(1);
    const hermes = within(menu).getByRole("menuitem", { name: /Hermes.*Not installed/ });
    expect(hermes.hasAttribute("disabled")).toBe(true);
    expect(within(menu).queryByRole("menuitem", { name: /Hermes.*Install/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: /^OpenCode$/ })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: /Codex.*Install/ })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: /Pi.*Install/ })).toBeNull();
    // A gateway that predates an agent reports only its own; that agent alone is unknown.
    expect(within(menu).getByRole("menuitem", { name: /Antigravity.*Status unavailable/ })).toBeTruthy();
  });

  it("keeps mobile command input keyboard-safe and uses green primary actions", async () => {
    render(<TerminalApp mobile />);

    await waitFor(() => expect(screen.getByRole("textbox", { name: "Command composer" })).toBeTruthy());

    const newSession = screen.getByRole("button", { name: "New session" });
    const composer = screen.getByRole("textbox", { name: "Command composer" });
    const send = screen.getByRole("button", { name: "Send command" });

    expect(newSession.style.background).toBe("var(--terminal-mobile-primary-bg)");
    expect(send.style.background).toBe("var(--terminal-mobile-primary-bg)");
    expect(composer.style.fontSize).toBe("16px");
    expect(composer.getAttribute("autocomplete")).toBe("off");
    expect(composer.getAttribute("enterkeyhint")).toBe("send");
  });
});
