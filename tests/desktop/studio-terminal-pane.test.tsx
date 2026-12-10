// @vitest-environment jsdom
// D42 / integration row 11 (Figma 3b.1 `3035:1000`): a Studio terminal pane has a header with the session
// title, its directory, the computer, the terminal's own pane controls (split right, split below, maximize)
// and one close action, instead of the legacy floating "Pane controls" bar.
import React, { useContext } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ controlsHost, findRequest }: { controlsHost?: HTMLElement | null; findRequest?: number }) => (
    <div data-testid="terminal" data-controls={controlsHost === undefined ? "floating" : controlsHost ? "header" : "none"} data-find={String(findRequest)} />
  ),
}));

import { StudioTerminalPane } from "@desktop/renderer/src/features/studio/StudioTerminalPane";
import { InStudioPaneContext, StudioPaneControlsHostContext } from "@desktop/renderer/src/features/studio/studio-pane-context";
import { TabPane } from "@desktop/renderer/src/features/mission-control/TabContent";
import type { Tab } from "@desktop/renderer/src/stores/tabs";
import { studioHost } from "@matrix-os/ui/studio";

afterEach(cleanup);

const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };

describe("Studio terminal pane header (D42)", () => {
  it("shows the session title, directory and computer, and closes once", () => {
    const onClose = vi.fn();
    render(<StudioTerminalPane title="fix-ci" cwd="~/matrix-os" computer={computer} onClose={onClose}><div /></StudioTerminalPane>);
    const header = screen.getByRole("group", { name: "fix-ci pane" });
    expect(header).toHaveTextContent("fix-ci");
    expect(header).toHaveTextContent("~/matrix-os");
    expect(header).toHaveTextContent("Main computer");
    fireEvent.click(within(screen.getByRole("group", { name: "fix-ci pane" })).getByRole("button", { name: "Close pane" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Launch item: an agent at a usage limit offers "Choose another account", which opens its harness's pool.
  it("offers Choose another account for an agent at a usage limit, and nothing for other states", () => {
    const opened: unknown[] = [];
    const unbind = studioHost.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    const { rerender } = render(<StudioTerminalPane title="fix-ci" computer={computer} onClose={vi.fn()} presence={{ agent: "claude", status: "needs-you", kind: "limit", activity: null }}><div /></StudioTerminalPane>);
    fireEvent.click(within(screen.getByRole("group", { name: "fix-ci pane" })).getByRole("button", { name: "Choose another account" }));
    unbind();
    expect(opened).toEqual([["agents-providers", { pool: "claude" }]]);
    rerender(<StudioTerminalPane title="fix-ci" computer={computer} onClose={vi.fn()} presence={{ agent: "claude", status: "needs-you", kind: "permission", activity: null }}><div /></StudioTerminalPane>);
    expect(screen.queryByRole("button", { name: "Choose another account" })).toBeNull();
  });

  it("hands its controls slot to the pane, so the terminal's controls render in the header", () => {
    function Probe() {
      const host = useContext(StudioPaneControlsHostContext);
      return <span data-testid="probe">{host?.closest("[role='group']")?.getAttribute("aria-label") ?? "none"}</span>;
    }
    render(<StudioTerminalPane title="tests" computer={computer} onClose={vi.fn()}><Probe /></StudioTerminalPane>);
    expect(screen.getByTestId("probe")).toHaveTextContent("tests pane");
  });

  it("a Studio terminal tab portals its controls into the header; Desktop and Canvas keep the floating bar", () => {
    const tab = { id: "t1", kind: "terminal", title: "main", sessionName: "main:t1" } as Tab;
    const slot = document.createElement("span");
    render(
      <InStudioPaneContext.Provider value>
        <StudioPaneControlsHostContext.Provider value={slot}><TabPane tab={tab} active /></StudioPaneControlsHostContext.Provider>
      </InStudioPaneContext.Provider>,
    );
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-controls", "header");
    cleanup();
    render(<TabPane tab={tab} active />);
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-controls", "floating");
  });

  // Herdr Cmd+F: the Studio pane's find request reaches the terminal, which opens its find bar.
  it("hands the Cmd+F request to the terminal in a Studio pane only", () => {
    const tab = { id: "t1", kind: "terminal", title: "main", sessionName: "main:t1" } as Tab;
    render(
      <InStudioPaneContext.Provider value>
        <StudioTerminalPane title="main" computer={computer} onClose={vi.fn()} findRequest={2}><TabPane tab={tab} active /></StudioTerminalPane>
      </InStudioPaneContext.Provider>,
    );
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-find", "2");
    cleanup();
    render(<TabPane tab={tab} active />);
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-find", "undefined");
  });
});
