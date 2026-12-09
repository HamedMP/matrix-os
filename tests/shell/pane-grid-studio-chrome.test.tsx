// @vitest-environment jsdom
// Figma 3b.1 `3035:1000`: inside Studio, every Web Terminal pane has the shared pane header (terminal name,
// directory, computer) and its controls render in that header, not as the floating "Pane controls" bar.
// Fault detected: the Studio Terminal tab showing the legacy floating bar with no title, path or computer.
import React, { useContext } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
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
  it("gives each pane the Studio header and portals its controls into that header", () => {
    render(<StudioPaneChromeContext.Provider value={chrome}><PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    const first = screen.getByRole("group", { name: "warm-tide pane" });
    expect(first).toHaveTextContent("~/projects");
    expect(within(first).getByText("Main computer")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Terminal pane" })).toHaveTextContent("/srv/app");
    expect(screen.getAllByTestId("pane").map((el) => el.textContent)).toEqual(["slot:warm-tide pane", "slot:Terminal pane"]);
  });

  it("keeps the floating controls and no header outside Studio", () => {
    render(<PaneGrid paneTree={tree} theme={{ mode: "light", colors: {} } as never} focusedPaneId="p1" />);
    expect(screen.queryByRole("group", { name: /pane$/ })).toBeNull();
    expect(screen.getAllByTestId("pane").map((el) => el.textContent)).toEqual(["floating", "floating"]);
  });
});
