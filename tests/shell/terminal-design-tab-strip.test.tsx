// @vitest-environment jsdom

import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => {
  // Standalone UI fixture: no credentials or routine approval authority.
  const getToken = async () => null;
  return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) };
});

const paneGridSpy = vi.fn();
const { terminalSettingsState } = vi.hoisted(() => ({
  terminalSettingsState: {
    appThemeId: "matrix-dark",
    themeId: "system",
    account: null,
    setAccount: () => undefined,
    fontSize: 13,
    fontFamily: "JetBrains Mono",
    ligatures: true,
    cursorStyle: "block",
    smoothScroll: true,
    cursorBlink: true,
    setAppThemeId: vi.fn(),
    setThemeId: vi.fn(),
    setFontSize: vi.fn(),
    setFontFamily: vi.fn(),
    setLigatures: vi.fn(),
    setCursorStyle: vi.fn(),
    setSmoothScroll: vi.fn(),
    setCursorBlink: vi.fn(),
  },
}));

vi.mock("../../shell/src/components/terminal/PaneGrid.js", () => ({
  PaneGrid: (props: unknown) => {
    paneGridSpy(props);
    return <div data-testid="terminal-pane-grid" />;
  },
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    name: "matrix-dark",
    mode: "dark",
    colors: { background: "#1C2019", foreground: "#F0EFE5", primary: "#9CB77A" },
    fonts: { mono: "JetBrains Mono, monospace", sans: "Inter, system-ui, sans-serif" },
    radius: "0.75rem",
  }),
  saveTheme: vi.fn(async () => {}),
}));

vi.mock("@/stores/terminal-settings", () => {
  const useTerminalSettings = (selector: (value: typeof terminalSettingsState) => unknown) => selector(terminalSettingsState);
  useTerminalSettings.getState = () => terminalSettingsState;

  return {
    TERMINAL_FONT_FAMILIES: ["MesloLGS NF", "Berkeley Mono", "JetBrains Mono", "Fira Code"],
    DEFAULT_TERMINAL_THEME_ID: "dark",
    DEFAULT_TERMINAL_APP_THEME_ID: "matrix-dark",
    useTerminalSettings,
  };
});

import { TerminalApp } from "../../shell/src/components/terminal/TerminalApp.js";

const WORKSPACE_ID = `tws_${"1".repeat(32)}`;
const TAB_ID = `tt_${"2".repeat(32)}`;
const TERMINAL_REF = `${WORKSPACE_ID}:${TAB_ID}`;

class ResizeObserverMock {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function setThemeStyle(style: string) {
  document.documentElement.setAttribute("data-theme-style", style);
}

function mockJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    clone: () => mockJsonResponse(body, status),
  } as Response;
}

async function flushAsync(times = 3) {
  await act(async () => {
    for (let index = 0; index < times; index += 1) {
      await Promise.resolve();
    }
  });
}

function createdTabNameFromRequest(): string {
  const createCall = vi.mocked(fetch).mock.calls.find(([input, init]) => (
    String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST"
  ));
  expect(createCall).toBeDefined();
  const body = JSON.parse(String(createCall?.[1]?.body)) as { name?: unknown };
  expect(typeof body.name).toBe("string");
  return body.name as string;
}

describe("TerminalApp per-design interior chrome", () => {
  beforeEach(() => {
    paneGridSpy.mockReset();
    terminalSettingsState.appThemeId = "matrix-dark";
    terminalSettingsState.themeId = "system";
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", ResizeObserverMock as unknown as typeof ResizeObserver);
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/files/tree")) {
        return Promise.resolve(mockJsonResponse([]));
      }
      if (url.endsWith("/api/terminal/workspaces/ensure") && init?.method === "POST") {
        return Promise.resolve(mockJsonResponse({
          workspace: {
            id: WORKSPACE_ID,
            scope: "main",
            projectId: null,
            canonicalSize: { cols: 120, rows: 32 },
            status: "running",
            tabs: [],
          },
        }));
      }
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return Promise.resolve(mockJsonResponse({ tab: { id: TAB_ID } }));
      }
      return Promise.resolve(mockJsonResponse({}));
    }));
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-theme-style");
    vi.useRealTimers();
  });

  it("keeps the default interior when no OS design is active", async () => {
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const root = screen.getByRole("application", { name: "Terminal" });
    expect(root.getAttribute("data-terminal-design")).toBe("default");
    expect(screen.queryByRole("tablist", { name: "Terminal tabs" })).toBeNull();
    expect(screen.queryByTestId("terminal-design-tabstrip")).toBeNull();
  });

  it("keeps the default interior under the neumorphic design", async () => {
    setThemeStyle("neumorphic");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const root = screen.getByRole("application", { name: "Terminal" });
    expect(root.getAttribute("data-terminal-design")).toBe("default");
    expect(screen.queryByRole("tablist", { name: "Terminal tabs" })).toBeNull();
  });

  it("renders the XP raised tab strip and cmd.exe content colors under winxp", async () => {
    setThemeStyle("winxp");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const root = screen.getByRole("application", { name: "Terminal" });
    expect(root.getAttribute("data-terminal-design")).toBe("winxp");

    const strip = screen.getByTestId("terminal-design-tabstrip");
    expect(strip.getAttribute("data-design")).toBe("winxp");
    expect(screen.getByRole("tablist", { name: "Terminal tabs" })).toBeTruthy();

    const contentSurface = screen.getByTestId("terminal-content-surface");
    expect(contentSurface.style.background).toBe("rgb(12, 12, 12)");

    const gridProps = paneGridSpy.mock.lastCall?.[0] as {
      theme: { colors: Record<string, string>; fonts: Record<string, string> };
    };
    expect(gridProps.theme.colors.background).toBe("#0C0C0C");
    expect(gridProps.theme.colors.foreground).toBe("#CCCCCC");
    expect(gridProps.theme.fonts.mono).toBe('"Lucida Console", monospace');
  });

  it("does not render the design tab strip on mobile even under winxp", async () => {
    setThemeStyle("winxp");
    render(<TerminalApp mobile initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    expect(screen.queryByTestId("terminal-design-tabstrip")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Terminal tabs" })).toBeNull();
  });

  it("renders the Windows Terminal acrylic strip under win11 without recoloring content", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const root = screen.getByRole("application", { name: "Terminal" });
    expect(root.getAttribute("data-terminal-design")).toBe("win11");

    const strip = screen.getByTestId("terminal-design-tabstrip");
    expect(strip.getAttribute("data-design")).toBe("win11");
    expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open tab list" })).toBeTruthy();

    // Terminal content keeps the existing system-theme rendering.
    const contentSurface = screen.getByTestId("terminal-content-surface");
    expect(contentSurface.style.background).toBe("rgb(28, 32, 25)");
    const gridProps = paneGridSpy.mock.lastCall?.[0] as {
      theme: { colors: Record<string, string> };
    };
    expect(gridProps.theme.colors.background).toBe("#1C2019");
  });

  it("keeps the agent icon and agent title on web terminal tabs", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialCommand="claude" initialLabel="Claude Code" initialClaudeMode />);
    await flushAsync();

    expect(screen.getByRole("tab", { name: /Claude Code/ })).toBeTruthy();
    expect(screen.getByTestId("terminal-design-tab-agent-logo-claude")).toBeTruthy();
  });

  it("renders the minimal glass strip under macos-glass with a light translucent content surface", async () => {
    setThemeStyle("macos-glass");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const root = screen.getByRole("application", { name: "Terminal" });
    expect(root.getAttribute("data-terminal-design")).toBe("macos-glass");

    const strip = screen.getByTestId("terminal-design-tabstrip");
    expect(strip.getAttribute("data-design")).toBe("macos-glass");
    expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
    // The chevron tab-list menu is a Windows Terminal affordance only.
    expect(screen.queryByRole("button", { name: "Open tab list" })).toBeNull();

    const contentSurface = screen.getByTestId("terminal-content-surface");
    expect(contentSurface.style.background).toContain("rgba(245, 245, 247");
  });

  it("activates, creates, and closes tabs from the design tab strip", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const tablist = screen.getByRole("tablist", { name: "Terminal tabs" });
    const canvasTab = within(tablist).getByRole("tab", { name: "Canvas Terminal" });
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New tab" }));
      await Promise.resolve();
    });
    await flushAsync();

    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST"
    ))).toBe(true);

    const createdTabName = createdTabNameFromRequest();
    const shellTab = within(tablist).getByRole("tab", { name: createdTabName });
    expect(shellTab.getAttribute("aria-selected")).toBe("true");
    expect(canvasTab.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(canvasTab);
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(tablist).getByRole("button", { name: "Close Canvas Terminal" }));
    expect(within(tablist).queryByRole("tab", { name: "Canvas Terminal" })).toBeNull();
    expect(within(tablist).getByRole("tab", { name: createdTabName }).getAttribute("aria-selected")).toBe("true");
  });

  it("requests xterm focus for changed, repeated, and replacement tab activation", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialSessionId="canvas-session-123" />);
    await flushAsync();

    const readGridProps = () => paneGridSpy.mock.lastCall?.[0] as {
      focusRequestId: number;
      focusedPaneId: string | null;
      paneTree: { type: "pane"; id: string };
    };
    const tablist = screen.getByRole("tablist", { name: "Terminal tabs" });
    const canvasTab = within(tablist).getByRole("tab", { name: "Canvas Terminal" });
    const initialRequest = readGridProps().focusRequestId;

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New tab" }));
      await Promise.resolve();
    });
    await flushAsync();

    const afterCreate = readGridProps();
    const createdTabName = createdTabNameFromRequest();
    expect(afterCreate.focusRequestId).toBeGreaterThan(initialRequest);
    expect(afterCreate.focusedPaneId).toBe(afterCreate.paneTree.id);

    fireEvent.click(canvasTab);
    const afterSwitch = readGridProps();
    expect(afterSwitch.focusRequestId).toBeGreaterThan(afterCreate.focusRequestId);
    expect(afterSwitch.focusedPaneId).toBe(afterSwitch.paneTree.id);

    fireEvent.click(canvasTab);
    const afterRepeatedActivation = readGridProps();
    expect(afterRepeatedActivation.focusRequestId).toBeGreaterThan(afterSwitch.focusRequestId);
    expect(afterRepeatedActivation.focusedPaneId).toBe(afterRepeatedActivation.paneTree.id);

    fireEvent.click(within(tablist).getByRole("button", { name: "Close Canvas Terminal" }));
    const afterClose = readGridProps();
    expect(within(tablist).getByRole("tab", { name: createdTabName }).getAttribute("aria-selected")).toBe("true");
    expect(afterClose.focusRequestId).toBeGreaterThan(afterRepeatedActivation.focusRequestId);
    expect(afterClose.focusedPaneId).toBe(afterClose.paneTree.id);
  });

  it("links design tabs to the terminal panel with ARIA containment and controls", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    const tablist = screen.getByRole("tablist", { name: "Terminal tabs" });
    const tab = within(tablist).getByRole("tab", { name: "Canvas Terminal" });
    expect(tab.id).toMatch(/^terminal-tab-.+-/);
    const panel = screen.getByRole("tabpanel");
    // aria-controls points at this instance's panel, and the panel labels back.
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.id).toMatch(/^terminal-tabpanel-/);
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
  });

  it("omits the tabpanel role when no design tab strip renders (flat design)", async () => {
    setThemeStyle("flat");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("lists and activates open tabs from the win11 chevron menu", async () => {
    setThemeStyle("win11");
    render(<TerminalApp initialSessionId={TERMINAL_REF} />);
    await flushAsync();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New tab" }));
      await Promise.resolve();
    });
    await flushAsync();
    const createdTabName = createdTabNameFromRequest();

    const chevron = screen.getByRole("button", { name: "Open tab list" });
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(chevron);
    expect(chevron.getAttribute("aria-expanded")).toBe("true");

    const menu = screen.getByRole("menu", { name: "Open tabs" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Canvas Terminal", createdTabName]);
    expect(items[1].getAttribute("aria-checked")).toBe("true");

    fireEvent.click(items[0]);
    expect(screen.queryByRole("menu", { name: "Open tabs" })).toBeNull();
    const tablist = screen.getByRole("tablist", { name: "Terminal tabs" });
    expect(within(tablist).getByRole("tab", { name: "Canvas Terminal" }).getAttribute("aria-selected")).toBe("true");
  });
});
