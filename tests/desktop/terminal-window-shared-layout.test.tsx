// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TerminalPaneTree } from "@desktop/renderer/src/features/terminal-window/TerminalPaneTree";
import { TerminalTabBar } from "@desktop/renderer/src/features/terminal-window/TerminalTabBar";
import { SpaceList, TerminalTabBar as SharedTerminalTabBar } from "@matrix-os/ui/terminal-pane-layout";
import { leaves, movePane, resizeSplit, singlePaneTab, splitPane, toggleZoom, type PaneLeaf } from "@matrix-os/ui/terminal-pane-tree";
import { POPOVER_LAYER } from "../../packages/ui/src/layering.js";

it("embeds the Herdr tree with host shortcuts and stable terminal instances across layout changes", () => {
  let next = 0;
  const id = () => `pane-${++next}`;
  const single = singlePaneTab("ssh:vps|vps/t1", id);
  const buttons = vi.fn();
  const focus = vi.fn();
  const resize = vi.fn();
  const props = {
    embedded: true,
    shortcutHints: { "split-right": "Ctrl+Shift+D" },
    paneInfo: (leaf: PaneLeaf) => ({ title: leaf.terminal, extra: <button type="button">Find</button> }),
    renderPane: (leaf: PaneLeaf) => <textarea aria-label={`Input ${leaf.terminal}`} />,
    onFocus: focus, onResize: resize, onPaneButton: buttons, onMove: vi.fn(),
  };
  const { rerender } = render(<TerminalPaneTree {...props} tab={single} />);

  const layout = screen.getByRole("region", { name: "Terminal" });
  const terminal = within(layout).getByRole<HTMLTextAreaElement>("textbox", { name: "Input ssh:vps|vps/t1" });
  fireEvent.change(terminal, { target: { value: "retained scrollback fixture" } });
  expect(within(layout).getByRole("button", { name: "Find" })).toBeTruthy();
  const split = within(layout).getByRole("button", { name: "Split right pane ssh:vps|vps/t1" });
  expect(split.getAttribute("title")).toBe("Split right (Ctrl+Shift+D)");
  fireEvent.click(split);
  expect(buttons).toHaveBeenCalledWith(single.focus, "split-right");

  const two = splitPane(single, single.focus, "right", "ssh:vps|vps/t2", id)!;
  rerender(<TerminalPaneTree {...props} tab={two} />);
  expect(within(layout).getByRole("textbox", { name: "Input ssh:vps|vps/t1" })).toBe(terminal);
  expect(terminal.value).toBe("retained scrollback fixture");
  fireEvent.focus(terminal);
  const [first, second] = leaves(two.root);
  expect(focus).toHaveBeenCalledWith(first!.id);
  fireEvent.keyDown(within(layout).getByRole("separator", { name: "Resize panes" }), { key: "ArrowRight" });
  expect(resize).toHaveBeenCalledWith(two.root.id, 0.55);

  const resized = resizeSplit(two, two.root.id, 0.65);
  const moved = movePane(resized, first!.id, second!.id, "down", id);
  rerender(<TerminalPaneTree {...props} tab={toggleZoom(moved)} />);
  expect(within(layout).queryByRole("separator", { name: "Resize panes" })).toBeNull();
  expect(terminal.isConnected).toBe(true);
  rerender(<TerminalPaneTree {...props} tab={moved} />);
  expect(within(layout).getByRole("textbox", { name: "Input ssh:vps|vps/t1" })).toBe(terminal);
  expect(terminal.value).toBe("retained scrollback fixture");
});

it("lists and selects exact tab identities without adding standalone controls to Studio", () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const key = "ssh:vps|vps/t1";
  render(<TerminalTabBar space={{ label: "Dev", machine: "vps", color: "#6366f1" }} selectedKey={key}
    tabs={[{ id: "vps-tab", key, terminals: [key] }]} row={() => undefined} icon={() => null}
    onSelect={onSelect} onClose={onClose} />);
  expect(screen.getByRole("status", { name: "Space Dev on vps" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("tablist", { name: "Open terminals" })).getByRole("tab", { name: "Terminal" }));
  fireEvent.click(screen.getByRole("button", { name: "Close tab Terminal" }));
  expect(onSelect).toHaveBeenCalledWith(key);
  expect(onClose).toHaveBeenCalledWith("vps-tab");
  expect(screen.queryByRole("button", { name: "New terminal tab" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
});

it("keeps a pending terminal mounted when its host binds the exact session ref", () => {
  const pending = singlePaneTab("pending", vi.fn().mockReturnValueOnce("leaf-web").mockReturnValueOnce("tab-web"));
  const props = {
    embedded: true,
    paneKey: (leaf: PaneLeaf) => leaf.id,
    paneInfo: (leaf: PaneLeaf) => ({ title: leaf.terminal }),
    renderPane: () => <textarea aria-label="Web terminal" />,
    onFocus: vi.fn(), onResize: vi.fn(), onPaneButton: vi.fn(), onMove: vi.fn(),
  };
  const { rerender } = render(<TerminalPaneTree {...props} tab={pending} />);
  const terminal = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Web terminal" });
  fireEvent.change(terminal, { target: { value: "preserved terminal output" } });

  const ref = "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const bound = { ...pending, root: { type: "leaf" as const, id: pending.focus, terminal: ref } };
  rerender(<TerminalPaneTree {...props} tab={bound} />);

  expect(screen.getByRole("textbox", { name: "Web terminal" })).toBe(terminal);
  expect(terminal.value).toBe("preserved terminal output");
  expect(terminal.closest("[data-terminal]")?.getAttribute("data-terminal")).toBe(ref);
});

it("shows only the active host's tab bar shortcuts", () => {
  const props = { overview: { open: false, onToggle: vi.fn() }, space: null, tabs: [], selectedKey: null,
    row: () => undefined, icon: () => null, onSelect: vi.fn(), onClose: vi.fn(), onNew: vi.fn() };
  const { rerender } = render(<SharedTerminalTabBar {...props} shortcutHints={{ newTerminal: "Ctrl+T" }} />);
  expect(screen.getByRole("button", { name: "New terminal tab" }).getAttribute("title")).toBe("New terminal (Ctrl+T)");
  expect(screen.getByRole("button", { name: "Overview" }).getAttribute("title")).toBe("Overview of every terminal here");
  expect(screen.getByRole("status", { name: "All spaces" }).getAttribute("title")).toBe("All spaces");

  rerender(<TerminalTabBar {...props} />);
  expect(screen.getByRole("button", { name: "New terminal tab" }).getAttribute("title")).toBe("New terminal (⌘N)");
});

it("opens shared space menus above Web windows", () => {
  render(<SpaceList label="Spaces" entries={[{ id: "vps", name: "Dev", selected: false, available: true, count: 1, onSelect: vi.fn() }]}
    styles={{}} expanded={[]} onToggleExpanded={vi.fn()} onStyle={vi.fn()} onReorder={vi.fn()} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Dev options" }), { button: 0, ctrlKey: false });
  expect(screen.getByRole("menu", { name: "Dev options" }).style.zIndex).toBe(String(POPOVER_LAYER));
});
