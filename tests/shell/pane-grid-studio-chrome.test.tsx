// @vitest-environment jsdom
// Figma 3b.1 `3035:1000`: inside Studio, every Web Terminal pane has the shared pane header (terminal name,
// directory, computer) and its controls render in that header, not as the floating "Pane controls" bar.
// Fault detected: the Studio Terminal tab showing the legacy floating bar with no title, path or computer.
import React, { useContext } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PaneNode } from "../../shell/src/stores/terminal-store.js";
import { PaneControlsHostContext, StudioPaneChromeContext } from "../../shell/src/components/terminal/studio-pane-chrome.js";

vi.mock("../../shell/src/components/terminal/TerminalPane.js", () => ({
  TerminalPane: () => {
    const host = useContext(PaneControlsHostContext);
    return <span data-testid="pane">{host === undefined ? "floating" : host ? `slot:${host.closest("[role='group']")?.getAttribute("aria-label")}` : "pending"}</span>;
  },
}));

import { PaneGrid } from "../../shell/src/components/terminal/PaneGrid.js";
import { gatewayTerminalPresence, studioHost } from "@matrix-os/ui/studio";
import type { TerminalTabFacts } from "@matrix-os/ui/terminal-agents";

afterEach(cleanup);

const tree: PaneNode = {
  type: "split", id: "s", direction: "horizontal", ratio: 0.5,
  children: [
    { type: "pane", id: "p1", cwd: "projects", sessionId: "tws_a:tt_1" },
    { type: "pane", id: "p2", cwd: "/srv/app", sessionId: "tws_a:tt_2" },
  ],
} as PaneNode;

const chrome = {
  computer: { name: "Main computer", kind: "matrix" as const, connection: "connected" as const },
  titleOf: (id: string | undefined) => ({ "tws_a:tt_1": "warm-tide" } as Record<string, string>)[id ?? ""] ?? null,
};

describe("PaneGrid in Studio", () => {
  // L10.2 Delete on Web asks "End X?" in the terminal's own pane: the host's overlay renders in that pane only.
  it("renders the host's pane overlay inside the pane of that terminal", () => {
    const paneOverlay = (sessionId: string) => (sessionId === "tws_a:tt_2" ? <div role="alertdialog" aria-label="End?" /> : null);
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, paneOverlay }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    const card = (name: string) => screen.getByRole("group", { name }).closest(".st-pane-card") as HTMLElement;
    expect(within(card("Terminal pane")).getByRole("alertdialog", { name: "End?" })).toBeInTheDocument();
    expect(within(card("warm-tide pane")).queryByRole("alertdialog")).toBeNull();
  });

  // Lead (QA 746e014ef4): the header path follows the terminal's real start folder, not the pane tree's default.
  it("shows the terminal's start folder from the host over the pane's own cwd", () => {
    const cwdOf = (id: string | undefined) => (id === "tws_a:tt_1" ? "projects/fid-team-wt2/repo" : null);
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, cwdOf }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    expect(screen.getByRole("group", { name: "warm-tide pane" })).toHaveTextContent("~/projects/fid-team-wt2/repo");
    expect(screen.getByRole("group", { name: "Terminal pane" })).toHaveTextContent("/srv/app");
  });

  it("gives each pane the Studio header and portals its controls into that header", () => {
    render(<StudioPaneChromeContext.Provider value={chrome}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    const first = screen.getByRole("group", { name: "warm-tide pane" });
    expect(first).toHaveTextContent("~/projects");
    expect(within(first).getByText("Main computer")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Terminal pane" })).toHaveTextContent("/srv/app");
    expect(screen.getAllByTestId("pane").map((el) => el.textContent)).toEqual(["slot:warm-tide pane", "slot:Terminal pane"]);
  });

  // Herdr presence: a pane running an agent shows its mark and status in the header.
  it("shows the running agent's mark and status in the pane header", () => {
    const presenceOf = (id: string | undefined) => (id === "tws_a:tt_1" ? { agent: "claude", status: "working" as const, activity: null } : id === "tws_a:tt_2" ? { agent: "codex", status: "needs-you" as const, kind: "permission" as const, activity: "Apply patch to src/app.ts?" } : null);
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, presenceOf }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    const first = screen.getByRole("group", { name: "warm-tide pane" });
    expect(within(first).getByRole("img", { name: "Claude Code" })).toBeInTheDocument();
    expect(within(first).getByRole("img", { name: "Working" })).toBeInTheDocument();
    // herdr-parity 7501 blocked/permission: why it needs you leads the activity line (QA-verified on :3890).
    expect(screen.getByRole("group", { name: "Terminal pane" })).toHaveTextContent("Needs approval · Apply patch to src/app.ts?");
  });

  it("shows stale status and child terminal details from gateway facts on keyboard focus", () => {
    const now = 120_000;
    const facts: Record<string, TerminalTabFacts> = {
      "tws_a:tt_1": {
        ref: { workspaceId: "tws_a", tabId: "tt_1" }, name: "warm-tide", cwd: "projects", state: "live",
        agentFacts: { observedAtMs: 1, report: { app: "claude", state: "blocked", kind: "permission", atMs: 1 } },
      },
      "tws_a:tt_2": {
        ref: { workspaceId: "tws_a", tabId: "tt_2" }, name: "Run tests", cwd: "/srv/app", state: "live",
        agentFacts: { parentKey: "tws_a:tt_1", report: { app: "codex", state: "done", atMs: now } },
      },
    };
    const presenceOf = (id: string | undefined) => id ? gatewayTerminalPresence(id, facts, now) : null;
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, presenceOf }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);

    const parent = within(screen.getByRole("group", { name: "warm-tide pane" }));
    expect(parent.getByRole("img", { name: "Needs you" })).toHaveAttribute("data-stale", "true");
    const status = parent.getByRole("button", { name: "Needs you status details" });
    act(() => status.focus());
    expect(status).toHaveAccessibleDescription(/7501 from claude: blocked/);
    expect(screen.getByRole("tooltip")).toHaveTextContent("7501 from claude: blocked");

    const children = parent.getByRole("button", { name: "1 agent started here" });
    act(() => children.focus());
    expect(children).toHaveAccessibleDescription("Run tests · Done");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Run tests · Done");
    fireEvent.keyDown(children, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(children).toHaveFocus();
    expect(within(screen.getByRole("group", { name: "Terminal pane" })).queryByRole("button", { name: /started here/ })).toBeNull();
  });

  // Launch item: a pane whose agent hit a usage limit offers "Choose another account" for that agent's pool.
  it("offers Choose another account only in the pane at a usage limit, opening that harness's pool", () => {
    const opened: unknown[] = [];
    const unbind = studioHost.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    const presenceOf = (id: string | undefined) => (id === "tws_a:tt_2" ? { agent: "codex", status: "needs-you" as const, kind: "limit" as const, activity: null } : { agent: "claude", status: "working" as const, activity: null });
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, presenceOf }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    expect(within(screen.getByRole("group", { name: "warm-tide pane" })).queryByRole("button", { name: "Choose another account" })).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "Terminal pane" })).getByRole("button", { name: "Choose another account" }));
    unbind();
    expect(opened).toEqual([["agents-providers", { pool: "codex" }]]);
  });

  // Herdr F2: only the focused pane starts renaming; Enter renames that pane's terminal.
  it("an F2 request renames the focused pane's terminal", () => {
    const rename = vi.fn();
    const view = (n: number) => <StudioPaneChromeContext.Provider value={{ ...chrome, rename, renameRequest: n }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p2" /></StudioPaneChromeContext.Provider>;
    const { rerender } = render(view(0));
    rerender(view(1));
    const field = within(screen.getByRole("group", { name: "Terminal pane" })).getByRole("textbox", { name: "Terminal name" });
    expect(screen.getAllByRole("textbox", { name: "Terminal name" })).toHaveLength(1);
    fireEvent.change(field, { target: { value: "deploy" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(rename).toHaveBeenCalledWith("tws_a:tt_2", "deploy");
  });

  // Herdr Cmd+F: a find request opens the focused pane's find bar, through that pane's own input event.
  it("a find request asks only the focused pane to open its find bar", () => {
    const events: unknown[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener("matrix-os:terminal-input", listener);
    const view = (n: number) => <StudioPaneChromeContext.Provider value={{ ...chrome, findRequest: n }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p2" /></StudioPaneChromeContext.Provider>;
    const { rerender } = render(view(0));
    expect(events).toEqual([]);
    rerender(view(1));
    window.removeEventListener("matrix-os:terminal-input", listener);
    expect(events).toEqual([{ paneId: "p2", action: "search" }]);
  });

  // Figma 19.5: right-click a pane opens its menu; Split right and Close act on that pane.
  it("right-click opens the Figma pane menu and its items act on that pane", async () => {
    const actions: unknown[] = [];
    const listener = (event: Event) => actions.push((event as CustomEvent).detail);
    window.addEventListener("matrix:terminal-pane-action", listener);
    render(<StudioPaneChromeContext.Provider value={chrome}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    fireEvent.contextMenu(screen.getAllByTestId("pane")[1]!);
    const menu = await screen.findByRole("menu", { name: "Pane" });
    // Web names the keys that work there (the browser keeps ⌘W/⌘K; Ctrl+D is the shell's EOF).
    const mac = /mac/i.test(navigator.platform);
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(mac
      ? ["Split right⌘D", "Split down⇧⌘D", "Clear scrollback", "Close pane"]
      : ["Split rightCtrl+Shift+D", "Split downCtrl+Alt+Shift+D", "Clear scrollback", "Close pane"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Split right/ }));
    window.removeEventListener("matrix:terminal-pane-action", listener);
    expect(actions).toEqual([{ paneId: "p2", action: { type: "split", direction: "right" } }]);
  });

  // Integration lead (3b.1 on QA): split pane headers had no ×, and the hint row said "Terminal" instead of
  // "2 panes · <focused name>".
  it("gives split panes a × that closes that pane, and fills the hint summary", () => {
    const actions: unknown[] = [];
    const listener = (event: Event) => actions.push((event as CustomEvent).detail);
    window.addEventListener("matrix:terminal-pane-action", listener);
    const slot = document.createElement("span");
    document.body.appendChild(slot);
    render(<StudioPaneChromeContext.Provider value={{ ...chrome, summarySlot: slot }}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    expect(slot).toHaveTextContent("2 panes · warm-tide");
    fireEvent.click(within(screen.getByRole("group", { name: "Terminal pane" })).getByRole("button", { name: "Close pane" }));
    window.removeEventListener("matrix:terminal-pane-action", listener);
    expect(actions).toEqual([{ paneId: "p2", action: { type: "close" } }]);
    slot.remove();
  });

  // Fault (4a35b1e441): a // comment inside the JSX fragment rendered as a text banner above every terminal.
  it("renders no stray source text in the pane grid, in or out of Studio", () => {
    const { container, rerender } = render(<StudioPaneChromeContext.Provider value={chrome}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    expect(container.textContent).not.toMatch(/\/\/|Figma/);
    rerender(<PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" />);
    expect(container.textContent).not.toMatch(/\/\/|Figma/);
  });

  it("keeps the floating controls and no header outside Studio", () => {
    render(<PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" />);
    expect(screen.queryByRole("group", { name: /pane$/ })).toBeNull();
    expect(screen.getAllByTestId("pane").map((el) => el.textContent)).toEqual(["floating", "floating"]);
  });
});
