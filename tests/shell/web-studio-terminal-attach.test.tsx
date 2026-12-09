// @vitest-environment jsdom
// Outcome: a Web Studio Terminal tab that is not the active tab opens no /ws/terminal/tab socket; it
// attaches when the user shows it and lets go when the user leaves it.
// Faults detected: Studio keeping inactive Terminal tabs' panes mounted, so each restored tab attached
// (and, when refused, re-attached) in the background of a Chat-only page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => { const getToken = async () => null; return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) }; });
vi.mock("@/components/AppViewer", () => ({ AppViewer: () => <div>appviewer</div> }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => <div>files</div> }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => <div>preview</div> }));
vi.mock("@/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => <div>activity</div> }));
vi.mock("@/components/studio/WebChatSurface", () => ({ WebChatSurface: () => <div>chat</div> }));
vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    name: "matrix-dark",
    mode: "dark",
    colors: { background: "#1C2019", foreground: "#F0EFE5", primary: "#9CB77A" },
    fonts: { mono: "JetBrains Mono, monospace", sans: "Inter, system-ui, sans-serif" },
    radius: "0.75rem",
  }),
  saveTheme: vi.fn(async () => undefined),
}));

// The pane's own socket lifecycle (attach on mount, close on unmount) is covered by the TerminalPane
// suites; here a mounted pane stands for an attach so the Studio tab -> TerminalApp -> PaneGrid wiring is real.
vi.mock("../../shell/src/components/terminal/TerminalPane", () => ({
  TerminalPane: ({ sessionId }: { sessionId?: string }) => {
    React.useEffect(() => {
      const ws = new WebSocket(`ws://localhost/ws/terminal/tab?session=${sessionId ?? ""}`);
      return () => ws.close();
    }, [sessionId]);
    return <div data-testid="terminal-pane" />;
  },
}));

import { WebTabSurface } from "../../shell/src/components/studio/WebTabSurfaces";

const WORKSPACE_ID = "tws_00000000000000000000000000000001";
const TAB_ID = "tt_00000000000000000000000000000001";

class WebSocketCounter {
  static opened = 0;
  static open = 0;
  readyState = 1;
  constructor(public url: string) { WebSocketCounter.opened += 1; WebSocketCounter.open += 1; }
  close() { if (this.readyState !== 3) { this.readyState = 3; WebSocketCounter.open -= 1; } }
  send() {}
}

class ResizeObserverMock { observe() {} disconnect() {} unobserve() {} }

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

const workspace = {
  id: WORKSPACE_ID, scope: "main", internalName: "zw_00000000000000000000000000000001",
  canonicalSize: { cols: 120, rows: 40 }, status: "running", revision: 1,
  createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z",
  tabs: [{ id: TAB_ID, internalName: "mt_00000000000000000000000000000001", zellijTabId: 1, zellijPaneId: 11, name: "Shell",
    cwd: "projects", status: "running", revision: 1, createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z" }],
};

const terminalWindow = { id: "w-term", title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 };

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

describe("Web Studio Terminal tab attach", () => {
  beforeEach(() => {
    WebSocketCounter.opened = 0;
    WebSocketCounter.open = 0;
    window.sessionStorage.clear();
    vi.stubGlobal("WebSocket", WebSocketCounter as unknown as typeof WebSocket);
    vi.stubGlobal("ResizeObserver", ResizeObserverMock as unknown as typeof ResizeObserver);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace] });
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      return json({});
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("an inactive Terminal tab opens no socket until it is shown, and closes it when left", async () => {
    const view = render(<WebTabSurface win={terminalWindow} active={false} />);
    await settle();
    expect(view.queryByTestId("terminal-pane")).toBeNull();
    expect(WebSocketCounter.opened).toBe(0);

    view.rerender(<WebTabSurface win={terminalWindow} active />);
    await settle();
    expect(view.getByTestId("terminal-pane")).toBeInTheDocument();
    expect(WebSocketCounter.opened).toBe(1);
    expect(WebSocketCounter.open).toBe(1);

    view.rerender(<WebTabSurface win={terminalWindow} active={false} />);
    await settle();
    expect(WebSocketCounter.open).toBe(0);
  });

  // 6.5 (Hamed via t14m): a recent ("warm") Terminal tab stays attached while inactive, so switching back is instant.
  it("a warm inactive Terminal tab keeps its socket; it lets go once it is no longer warm", async () => {
    const view = render(<WebTabSurface win={terminalWindow} active />);
    await settle();
    expect(WebSocketCounter.open).toBe(1);
    view.rerender(<WebTabSurface win={terminalWindow} active={false} warm />);
    await settle();
    expect(WebSocketCounter.opened).toBe(1);
    expect(WebSocketCounter.open).toBe(1);
    view.rerender(<WebTabSurface win={terminalWindow} active={false} warm={false} />);
    await settle();
    expect(WebSocketCounter.open).toBe(0);
  });
});
