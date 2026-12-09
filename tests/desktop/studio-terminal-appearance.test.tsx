// @vitest-environment jsdom
// D42 terminal Appearance (requests/ws1-ws3-terminal-pane-host.md): a terminal hosted in Studio follows the
// app's Light/Dark mode (WS-1 followAppTheme) unless an account terminal look is set; Desktop and Canvas
// terminals keep today's look. The account look loads once for the signed-in window, so Studio's single
// terminal pane gets it too.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ sessionName, followAppTheme }: { sessionName: string; followAppTheme?: boolean }) => (
    <div data-testid="terminal" data-follow={followAppTheme ? "app" : "account-or-default"}>{sessionName}</div>
  ),
}));

import { TabPane } from "@desktop/renderer/src/features/mission-control/TabContent";
import { InStudioPaneContext } from "@desktop/renderer/src/features/studio/studio-pane-context";
import type { Tab } from "@desktop/renderer/src/stores/tabs";

afterEach(cleanup);

const terminal = { id: "t1", kind: "terminal", title: "main", sessionName: "main:t1" } as Tab;

describe("Studio terminal Appearance (D42)", () => {
  it("a terminal pane in Studio follows the app mode", () => {
    render(<InStudioPaneContext.Provider value><TabPane tab={terminal} active /></InStudioPaneContext.Provider>);
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-follow", "app");
  });

  it("Desktop and Canvas terminals keep today's look", () => {
    render(<TabPane tab={terminal} active />);
    expect(screen.getByTestId("terminal")).toHaveAttribute("data-follow", "account-or-default");
  });
});
