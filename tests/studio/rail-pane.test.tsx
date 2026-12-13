// @vitest-environment jsdom
// D37 (interfaces.md; requests/ws3-rail-sidebar-pane-ownership.md): the active rail's registered
// sidebar pane renders in Studio's shared sidebar slot, replacing the Computers pane; Studio returns it.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { registerSidebarPane, RailPaneHost, useRailPane } from "@matrix-os/ui/studio";

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanup();
  for (const undo of cleanups.splice(0)) undo();
});

function TeamNav() {
  return <div>Team people</div>;
}

function Shell({ flags = {} }: { flags?: Record<string, boolean> }) {
  const rail = useRailPane((flag) => flags[flag] ?? false);
  return (
    <div>
      <span data-testid="active-rail">{rail.activeId}</span>
      {["studio", "team", "rabbits", "apps", "files", "inbox"].map((id) => (
        <button key={id} type="button" onClick={() => rail.select(id)}>{id}</button>
      ))}
      {rail.pane ? <RailPaneHost pane={rail.pane} /> : <div>Computers sidebar</div>}
    </div>
  );
}

describe("rail sidebar panes (D37)", () => {
  // Fault: nothing rendered registered sidebar panes, so Team/Discovery/Brain/Rabbits each drew a second
  // navigation inside their tab while the stale Computers pane kept the sidebar.
  it("shows the selected rail's pane instead of the Computers pane, and Studio brings Computers back", () => {
    cleanups.push(registerSidebarPane({ id: "team", railId: "team", title: "Team", flag: "studio_v2_team", component: TeamNav }));
    render(<Shell flags={{ studio_v2_team: true }} />);
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "team" }));
    expect(screen.getByText("Team people")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Team" })).toBeInTheDocument();
    expect(screen.queryByText("Computers sidebar")).toBeNull();
    expect(screen.getByTestId("active-rail")).toHaveTextContent("team");
    fireEvent.click(screen.getByRole("button", { name: "studio" }));
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("active-rail")).toHaveTextContent("studio");
  });

  it("keeps the current sidebar for a rail with no pane or whose owner flag is off", () => {
    cleanups.push(registerSidebarPane({ id: "rabbits", railId: "rabbits", title: "Rabbits", flag: "studio_v2_rabbits", component: TeamNav }));
    render(<Shell flags={{ studio_v2_rabbits: false }} />);
    fireEvent.click(screen.getByRole("button", { name: "rabbits" }));
    fireEvent.click(screen.getByRole("button", { name: "apps" }));
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("active-rail")).toHaveTextContent("studio");
  });

  // Hamed 2026-12-13: Files and Inbox showed an empty Brain sidebar because a rail item without a pane left the
  // previous pane in place. Apps, Files and Inbox open in the main area and give the sidebar back to Computers.
  it.each(["apps", "files", "inbox"])("returns the sidebar to Computers when %s is picked from another rail's pane", (id) => {
    cleanups.push(registerSidebarPane({ id: "team", railId: "team", title: "Team", component: TeamNav }));
    render(<Shell />);
    fireEvent.click(screen.getByRole("button", { name: "team" }));
    expect(screen.getByText("Team people")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: id }));
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
  });

  it("falls back to Computers when the active pane is unregistered", () => {
    const undo = registerSidebarPane({ id: "team", railId: "team", title: "Team", component: TeamNav });
    cleanups.push(undo);
    render(<Shell />);
    fireEvent.click(screen.getByRole("button", { name: "team" }));
    expect(screen.getByText("Team people")).toBeInTheDocument();
    act(() => { undo(); });
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("active-rail")).toHaveTextContent("studio");
  });

  it("isolates a pane that throws", () => {
    function Broken(): React.ReactElement { throw new Error("boom"); }
    cleanups.push(registerSidebarPane({ id: "team", railId: "team", title: "Team", component: Broken }));
    const warn = console.warn;
    const error = console.error;
    console.warn = () => undefined;
    console.error = () => undefined;
    try {
      render(<Shell />);
      fireEvent.click(screen.getByRole("button", { name: "team" }));
      expect(screen.getByRole("alert")).toHaveTextContent("This part couldn't load.");
    } finally {
      console.warn = warn;
      console.error = error;
    }
  });
});
