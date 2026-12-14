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
  it("offers Open folder view only when the host can open the pane's live folder", () => {
    const open = vi.fn();
    const { rerender } = render(<StudioPaneHeader title="shell" path="~/old" />);
    expect(screen.queryByRole("button", { name: "Open folder view" })).toBeNull();
    rerender(<StudioPaneHeader title="shell" path="~/current" onOpenFolder={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Open folder view" }));
    expect(open).toHaveBeenCalledOnce();
  });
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

  // Herdr/Figma 3b.1: a pane running an agent shows its status, the agent's mark and what it is doing.
  it("shows the agent's mark and activity next to the status, and nothing extra for a plain shell", () => {
    const { rerender } = render(<StudioPaneHeader title="fix-ci" path="~/matrix-os" status="working" agent="claude" activity="Running tests again" />);
    const header = screen.getByRole("group", { name: "fix-ci pane" });
    expect(within(header).getByRole("img", { name: "Claude Code" })).toBeInTheDocument();
    expect(header).toHaveTextContent("Running tests again");
    rerender(<StudioPaneHeader title="shell" />);
    expect(screen.queryByRole("img", { name: "Claude Code" })).toBeNull();
  });

  // Launch item: an agent at a usage limit offers "Choose another account" in its header; nothing otherwise.
  it("renders the host's action as a button after the activity, and only when given one", () => {
    const onClick = vi.fn();
    const { rerender } = render(<StudioPaneHeader title="fix-ci" status="needs-you" agent="claude" activity="Usage limit" action={{ label: "Choose another account", onClick }} />);
    const header = screen.getByRole("group", { name: "fix-ci pane" });
    fireEvent.click(within(header).getByRole("button", { name: "Choose another account" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<StudioPaneHeader title="fix-ci" status="working" agent="claude" />);
    expect(screen.queryByRole("button", { name: "Choose another account" })).toBeNull();
  });

  // Herdr F2 rename: the host bumps renameRequest; the title becomes a field; Enter saves, Escape keeps the name.
  it("renames on request or double-click: Enter saves a trimmed name, Escape cancels", () => {
    const onRename = vi.fn();
    const props = { title: "warm-tide", onRename };
    const { rerender } = render(<StudioPaneHeader {...props} renameRequest={0} />);
    expect(screen.queryByRole("textbox", { name: "Terminal name" })).toBeNull();
    rerender(<StudioPaneHeader {...props} renameRequest={1} />);
    const field = screen.getByRole("textbox", { name: "Terminal name" });
    expect(field).toHaveValue("warm-tide");
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "  api server  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("api server");
    expect(screen.queryByRole("textbox", { name: "Terminal name" })).toBeNull();
    fireEvent.doubleClick(screen.getByText("warm-tide"));
    fireEvent.change(screen.getByRole("textbox", { name: "Terminal name" }), { target: { value: "nope" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal name" }), { key: "Escape" });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(screen.getByText("warm-tide")).toBeInTheDocument();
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
      { keys: "Ctrl+Alt+Shift+D", label: "split down" },
      { keys: "Ctrl+Shift+←→", label: "move focus" },
      { keys: "Ctrl+Alt+Shift+Enter", label: "zoom pane" },
    ]);
  });

  it("renders the hint row with its summary on the right", () => {
    render(<StudioPaneHints mac summary="2 panes · fix-ci" />);
    const row = screen.getByRole("note", { name: "Pane keys" });
    expect(row).toHaveTextContent("⌘D split right");
    expect(row).toHaveTextContent("2 panes · fix-ci");
  });
});
