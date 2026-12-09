// @vitest-environment jsdom
// Figma 3b.1 `3035:1000`: every Studio terminal pane has one header (status, title, path, computer, controls,
// close) and the pane area ends in a hint row with the Herdr pane keys (spec 2706 "Shortcuts (macOS)").
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPaneHeader, StudioPaneHints, studioPaneHints } from "../../packages/ui/src/studio/shell/StudioPaneHeader";

afterEach(cleanup);

describe("Studio pane header and hints", () => {
  it("names the pane, shows its path and computer, hands out its controls slot and closes once", () => {
    const onClose = vi.fn();
    let slot: HTMLElement | null = null;
    render(<StudioPaneHeader title="fix-ci" path="~/matrix-os" status="working" computer={{ name: "Main computer", kind: "matrix", connection: "connected" }} controlsRef={(el) => { slot = el; }} onClose={onClose} />);
    const header = screen.getByRole("group", { name: "fix-ci pane" });
    expect(header).toHaveTextContent("fix-ci");
    expect(header).toHaveTextContent("~/matrix-os");
    expect(header).toHaveTextContent("Main computer");
    expect(within(header).getByRole("img", { name: "Working" })).toBeInTheDocument();
    expect(slot).not.toBeNull();
    expect(header.contains(slot)).toBe(true);
    fireEvent.click(within(header).getByRole("button", { name: "Close pane" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lists the Herdr pane keys, not Figma's older ⌘[ ⌘] focus keys", () => {
    expect(studioPaneHints(true)).toEqual([
      { keys: "⌘D", label: "split right" },
      { keys: "⌘⇧D", label: "split down" },
      { keys: "⌘⌥←→", label: "move focus" },
      { keys: "⌘⇧↵", label: "zoom pane" },
    ]);
    expect(studioPaneHints(false)).toEqual([
      { keys: "Ctrl+Shift+D", label: "split right" },
      { keys: "Ctrl+Shift+E", label: "split down" },
      { keys: "Ctrl+Shift+←→", label: "move focus" },
      { keys: "Ctrl+Shift+Enter", label: "zoom pane" },
    ]);
  });

  it("renders the hint row with its summary on the right", () => {
    render(<StudioPaneHints mac summary="2 panes · fix-ci" />);
    const row = screen.getByRole("note", { name: "Pane keys" });
    expect(row).toHaveTextContent("⌘D split right");
    expect(row).toHaveTextContent("2 panes · fix-ci");
  });
});
