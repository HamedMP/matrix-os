// @vitest-environment jsdom
// Hamed 15:3x (t14m): computer names are easy to rename; "This computer" is only the default name of the local one and
// stays as a quiet badge once it is renamed. The sidebar's computer rows rename inline like terminal rows (double-click,
// F2, the row menu's Rename…); the host saves the name in the computer identity store (fid-harness).
// Faults detected: no inline rename on computer rows; Enter not saving or an empty/unchanged name saved; the row menu's
// Rename… not starting the edit (or offered when the host can't save); the local computer losing its "This computer"
// badge after a rename, or showing it twice before.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildSessionTree, RegistryRowMenu, requestSidebarComputerRename, sidebarRowMenus, SidebarTree, type TreeComputer,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(() => { cleanup(); });

const computer = (id: string, label: string, kind: TreeComputer["kind"]): TreeComputer => ({ id, label, kind, connection: "connected", projects: [] });

function setup(computers: TreeComputer[], rename: ((computerId: string, name: string) => void) | null = vi.fn()) {
  const onRenameComputer = rename ?? undefined;
  const rows = buildSessionTree({ computers, selection: "all" });
  render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} onRenameComputer={onRenameComputer} initialHeight={900}
    wrapRow={(row, element) => <RegistryRowMenu row={row} isFlagOn={() => true}>{element}</RegistryRowMenu>} />);
  const row = (label: string) => screen.getAllByRole("treeitem").find((el) => el.getAttribute("aria-label")?.startsWith(label))!;
  return { row, onRenameComputer };
}

describe("computer rename in the sidebar", () => {
  it("double-click edits the computer name in place; Enter saves the trimmed name", () => {
    const { row, onRenameComputer } = setup([computer("computer:main", "Main computer", "matrix")]);
    fireEvent.doubleClick(row("Main computer"));
    const field = screen.getByRole("textbox", { name: "Rename Main computer" });
    fireEvent.change(field, { target: { value: "  Build box  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRenameComputer).toHaveBeenCalledWith("computer:main", "Build box");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("F2 on a computer row edits it; Escape or an empty name saves nothing", () => {
    const { row, onRenameComputer } = setup([computer("computer:main", "Main computer", "matrix")]);
    fireEvent.keyDown(row("Main computer"), { key: "F2" });
    fireEvent.change(screen.getByRole("textbox", { name: "Rename Main computer" }), { target: { value: "x" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.keyDown(row("Main computer"), { key: "F2" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onRenameComputer).not.toHaveBeenCalled();
  });

  it("the row menu's Rename… starts the edit, and is offered only when the host can save", async () => {
    setup([computer("computer:main", "Main computer", "matrix")]);
    expect(sidebarRowMenus.get("computer.rename")).toBeTruthy();
    fireEvent.contextMenu(screen.getAllByRole("treeitem")[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(screen.getByRole("textbox", { name: "Rename Main computer" })).toBeInTheDocument();
    cleanup();
    expect(sidebarRowMenus.get("computer.rename")).toBeUndefined();
    setup([computer("computer:main", "Main computer", "matrix")], null);
    fireEvent.contextMenu(screen.getAllByRole("treeitem")[0]!);
    expect(screen.queryByRole("menuitem", { name: "Rename…" })).toBeNull();
  });

  it("requestSidebarComputerRename starts editing that computer's row", async () => {
    setup([computer("computer:main", "Main computer", "matrix"), computer("local", "This computer", "local")]);
    requestSidebarComputerRename("local");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(screen.getByRole("textbox", { name: "Rename This computer" })).toBeInTheDocument();
  });

  it("the local computer keeps a quiet 'This computer' badge once renamed, and none while it still has the default name", () => {
    setup([computer("local", "Hamed's laptop", "local"), computer("computer:main", "Main computer", "matrix")]);
    expect(within(screen.getAllByRole("treeitem")[0]!).getByText("This computer")).toHaveClass("st-row-badge");
    cleanup();
    setup([computer("local", "This computer", "local")]);
    expect(screen.getAllByText("This computer")).toHaveLength(1);
  });
});
