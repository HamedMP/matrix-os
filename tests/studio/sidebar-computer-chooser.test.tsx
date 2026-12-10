// @vitest-environment jsdom
// Inbox per-row actions, item 7 (fid-harness 852a2833ac, t1jb): a computer row whose host has a terminal chooser source
// opens Figma 25.1's chooser straight from its "+", with the source taken when it opens. The rest of that place's New…
// menu (New chat, New folder, From a Git URL) stays reachable under the chooser. Other rows keep the New… menu.
// Faults detected: the chooser on a row the host can't launch on; the source read at render (a stale binding); New
// folder / From a Git URL unreachable from a bound row; the chooser's launch or Manage not reaching the host; the "+"
// opening or toggling the row.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, scopeNewMenu, SidebarTree, type MenuSection, type TerminalChooserSource, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const computers: TreeComputer[] = [
  { id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", projects: [] },
  { id: "computer:build", label: "build-server", kind: "owned", connection: "connected", projects: [] },
];

function openPlus(label: string) {
  const plus = screen.getByRole("button", { name: `New in ${label}` });
  fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(plus);
  return screen.getByRole("menu");
}

describe("computer row + terminal chooser", () => {
  it("opens the chooser on a row with a source, keeps New folder and Git URL under it, and leaves other rows on New…", async () => {
    const calls: string[] = [];
    const base: MenuSection[] = [
      { id: "start", items: [{ id: "new-chat", label: "New chat", onSelect: () => calls.push("chat") }, { id: "new-terminal", label: "New terminal", onSelect: () => calls.push("terminal") }] },
      { id: "create", items: [
        { id: "new-folder", label: "New folder", onSelect: () => calls.push("folder") },
        { id: "open-folder", label: "Open folder…", onSelect: () => undefined, children: [{ id: "open-folder-git-url", label: "From a Git URL", onSelect: () => calls.push("git") }] },
      ] },
    ];
    const newMenuFor = (computerId: string) => scopeNewMenu(base, { "new-folder": () => calls.push(`folder ${computerId}`), "open-folder-git-url": () => calls.push(`git ${computerId}`) });
    const create = vi.fn(async () => undefined);
    const source = vi.fn((): TerminalChooserSource => ({
      computer: { id: "computer:main", name: "Main computer", kind: "matrix", connection: "connected" },
      offered: ["claude"], inventory: async () => ({ claude: "installed" }), create,
    }));
    const onManage = vi.fn();
    const onError = vi.fn();
    const terminalChooserFor = (computerId: string) => (computerId === "computer:main" ? { source, onManage, onError } : null);
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    render(<SidebarTree rows={buildSessionTree({ computers, selection: "all" })} onOpen={onOpen} onToggle={onToggle} newMenuFor={newMenuFor} terminalChooserFor={terminalChooserFor} initialHeight={900} />);
    // The source is taken when the menu opens, not at render.
    expect(source).not.toHaveBeenCalled();

    const menu = openPlus("Main computer");
    expect(source).toHaveBeenCalledTimes(1);
    expect(within(menu).getByText("New terminal on")).toBeInTheDocument();
    const items = within(menu).getAllByRole("menuitem").map((item) => item.textContent ?? "");
    expect(items.some((text) => text.startsWith("Shell"))).toBe(true);
    expect(items).toEqual(expect.arrayContaining(["New chat", "New folder", "From a Git URL"]));
    expect(items).not.toContain("New terminal");
    await act(async () => { fireEvent.click(within(menu).getByRole("menuitem", { name: /^Shell/ })); });
    await waitFor(() => expect(create).toHaveBeenCalledWith("shell"));

    fireEvent.click(within(openPlus("Main computer")).getByRole("menuitem", { name: "New folder" }));
    expect(calls).toContain("folder computer:main");
    fireEvent.click(within(openPlus("Main computer")).getByRole("menuitem", { name: "From a Git URL" }));
    expect(calls).toContain("git computer:main");
    expect(onOpen).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();

    // A row without a source keeps the New… menu.
    const other = openPlus("build-server");
    expect(within(other).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["New chat", "New terminal", "New folder", "Open folder…"]);
  });

  it("a source that is gone when the menu opens reports onError and stays closed", () => {
    const onError = vi.fn();
    render(<SidebarTree rows={buildSessionTree({ computers, selection: "all" })} onOpen={vi.fn()} onToggle={vi.fn()} newMenuFor={() => []}
      terminalChooserFor={(id) => (id === "computer:main" ? { source: () => null, onManage: vi.fn(), onError } : null)} initialHeight={900} />);
    const plus = screen.getByRole("button", { name: "New in Main computer" });
    fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(plus);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
