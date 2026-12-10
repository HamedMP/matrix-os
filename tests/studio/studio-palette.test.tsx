// @vitest-environment jsdom
// Outcome (Figma 3b.9 `3037:3696`, 3b.10 `3038:3303`, 3b.11 `3038:3492`): Studio's ⌘K palette searches recent
// terminals and chats plus actions, ranks by the typed words, runs the highlighted row with Enter (⌘↵ in a split),
// and when nothing matches offers to run the text in a terminal, search all output, or ask Matrix.
// Faults detected: the legacy Desktop palette shape, Enter running the wrong row, a dead end on no results,
// Escape not closing, the split modifier ignored.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MessageSquare, Settings, Terminal } from "lucide-react";
import { StudioPalette, type StudioPaletteItem } from "@matrix-os/ui/studio";

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

function item(id: string, label: string, extra: Partial<StudioPaletteItem> = {}): StudioPaletteItem {
  return { id, label, run: vi.fn(), ...extra };
}

function setup(overrides: { recent?: StudioPaletteItem[]; actions?: StudioPaletteItem[] } = {}) {
  const recent = overrides.recent ?? [
    item("t1", "fix-ci · claude", { icon: Terminal, context: "matrix-os · Main computer" }),
    item("c1", "Flaky reconnect test", { icon: MessageSquare, context: "matrix-os · chat" }),
  ];
  const actions = overrides.actions ?? [
    item("new-terminal", "New terminal", { icon: Terminal, context: "in matrix-os", shortcut: "Mod+T" }),
    item("settings", "Open settings", { icon: Settings, shortcut: "Mod+," }),
  ];
  const onOpenChange = vi.fn();
  const fallback = { runInTerminal: vi.fn(), searchOutput: vi.fn(), askMatrix: vi.fn() };
  render(<StudioPalette open onOpenChange={onOpenChange} recent={recent} actions={actions} computerLabel="Main computer" fallback={fallback} />);
  return { recent, actions, onOpenChange, fallback, input: screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" }) };
}

describe("StudioPalette", () => {
  it("shows Recent then Actions, the computer in the footer, and the first row highlighted", () => {
    setup();
    const list = screen.getByRole("listbox");
    expect(within(list).getByText("Recent")).toBeInTheDocument();
    expect(within(list).getByText("Actions")).toBeInTheDocument();
    expect(within(list).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Main computer", { selector: ".st-palette-footer *" })).toBeInTheDocument();
  });

  it("filters by the typed words, moves with the arrows and runs the highlighted row with Enter", () => {
    const { actions, input } = setup();
    fireEvent.change(input, { target: { value: "settings" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Open settings")]);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(actions[0]!.run).toHaveBeenCalledWith({ split: false });
  });

  it("⌘↵ opens the row in a split", () => {
    const { recent, input } = setup();
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(recent[0]!.run).toHaveBeenCalledWith({ split: true });
  });

  it("with no matches offers to run it in a terminal, search all output, or ask Matrix", () => {
    const { fallback, input } = setup();
    fireEvent.change(input, { target: { value: "kubectl rollout" } });
    expect(screen.getByText("No matches for “kubectl rollout”")).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("Run “kubectl rollout” in a new terminal"),
      expect.stringContaining("Search terminal output on all machines"),
      expect.stringContaining("Ask Matrix in a new chat"),
    ]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fallback.runInTerminal).toHaveBeenCalledWith("kubectl rollout", { split: false });
  });

  it("Escape closes", () => {
    const { onOpenChange, input } = setup();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
