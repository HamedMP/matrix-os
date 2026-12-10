// @vitest-environment jsdom
// Outcome (requests/ws12-to-ws3-simple-mode-slot.md, Figma section 52): an owner can switch Studio to Simple mode,
// where the Studio rail's sidebar shows the registered Simple pane with a "Simple mode · Switch to Studio" footer,
// and get back; the choice survives a reload; other rails keep their panes; Studio offers the way into Simple
// mode only when a Simple pane is registered.
// Faults detected: Simple pane leaking into Studio mode or other rails, no way back to Studio, the mode lost on
// reload, a "Switch to Simple mode" command with nothing behind it.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  RailPaneHost, readStoredStudioMode, registerSidebarPane, setStudioMode, sidebarPanes, studioCommands, useRailPane, useStudioMode,
} from "@matrix-os/ui/studio";

beforeEach(() => {
  window.localStorage.clear();
  act(() => setStudioMode("studio"));
});
afterEach(() => {
  cleanup();
  sidebarPanes.clear();
  studioCommands.clear();
});

function Shell() {
  const rail = useRailPane(() => true);
  const { mode } = useStudioMode();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <button type="button" onClick={() => rail.select("team")}>team rail</button>
      <button type="button" onClick={() => rail.select("studio")}>studio rail</button>
      {rail.pane ? <RailPaneHost pane={rail.pane} /> : <div>Computers sidebar</div>}
    </div>
  );
}

function registerPanes() {
  registerSidebarPane({ id: "simple", railId: "studio", mode: "simple", title: "Simple", component: () => <nav>Home Tasks Automations</nav> });
  registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team people</div> });
}

describe("Simple mode slot", () => {
  it("Studio mode shows Computers; Simple mode shows the Simple pane with a footer that switches back", () => {
    registerPanes();
    render(<Shell />);
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    act(() => setStudioMode("simple"));
    expect(screen.getByText("Home Tasks Automations")).toBeInTheDocument();
    expect(screen.getByText("Simple mode")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Studio" }));
    expect(screen.getByTestId("mode")).toHaveTextContent("studio");
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
  });

  it("other rails keep their own panes in Simple mode", () => {
    registerPanes();
    render(<Shell />);
    act(() => setStudioMode("simple"));
    fireEvent.click(screen.getByRole("button", { name: "team rail" }));
    expect(screen.getByText("Team people")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "studio rail" }));
    expect(screen.getByText("Home Tasks Automations")).toBeInTheDocument();
  });

  it("persists the mode for the next launch", () => {
    act(() => setStudioMode("simple"));
    expect(readStoredStudioMode()).toBe("simple");
    act(() => setStudioMode("studio"));
    expect(readStoredStudioMode()).toBe("studio");
  });

  it("offers 'Switch to Simple mode' only while a Simple pane is registered", () => {
    expect(studioCommands.list().some((command) => command.title === "Switch to Simple mode")).toBe(false);
    const undo = registerSidebarPane({ id: "simple", railId: "studio", mode: "simple", title: "Simple", component: () => null });
    const command = studioCommands.list().find((entry) => entry.title === "Switch to Simple mode");
    expect(command).toBeDefined();
    act(() => command!.run());
    expect(readStoredStudioMode()).toBe("simple");
    undo();
    expect(studioCommands.list().some((entry) => entry.title === "Switch to Simple mode")).toBe(false);
  });
});
