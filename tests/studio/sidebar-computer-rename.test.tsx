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
  buildSessionTree, RegistryRowMenu, requestSidebarComputerRename, sidebarComputerNameChips, sidebarRowMenus, SidebarTree, type TreeComputer,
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

// Hamed 16:2x (orchestrator answer 1): the device you are on always shows the quiet "This computer" badge after its
// display name (its device default included), and the badge is part of the row's accessible name.
// Faults detected: the badge hidden while the local computer shows its device default; the badge on a Matrix computer;
// a screen reader not hearing which computer is this one.
describe("the This computer badge", () => {
  it("always follows the local computer's display name, and is in its accessible name", () => {
    const { row } = setup([computer("local", "Hamed-MacBook-Pro", "local"), computer("computer:main", "Main computer", "matrix")]);
    const local = row("Hamed-MacBook-Pro");
    expect(within(local).getByText("This computer")).toHaveClass("st-row-badge");
    expect(local.getAttribute("aria-label")).toMatch(/^Hamed-MacBook-Pro, This computer\b/);
  });

  it("is not on a Matrix computer", () => {
    const { row } = setup([computer("computer:main", "Main computer", "matrix")]);
    expect(row("Main computer").querySelector(".st-row-badge")).toBeNull();
    expect(row("Main computer").getAttribute("aria-label")).not.toContain("This computer");
  });
});

// Hamed 16:2x (orchestrator answer 2): the computer rename shows one compact chip row under the field (3 Places + 3
// theme words, skipping taken names); a chip fills the field and editing continues; Tab enters the chips and ←/→ move
// between them; moving focus between the field and the chips never cancels, leaving the whole area does.
// Faults detected: a chip that commits instead of filling; Tab escaping to the row's hover buttons; arrows reaching the
// tree; focus on a chip cancelling the rename; the chip row overlapping the next row; chips on terminal rows.
describe("rename suggestion chips", () => {
  const COMPUTERS = [computer("local", "Hamed-MacBook-Pro", "local"), computer("computer:main", "Main computer", "matrix")];

  function setupChips(computers: TreeComputer[] = COMPUTERS, onRenameSession?: (row: unknown, name: string) => void) {
    const onRenameComputer = vi.fn();
    const rows = buildSessionTree({ computers, selection: "all" });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} onRenameComputer={onRenameComputer} onRenameSession={onRenameSession} initialHeight={900}
      computerNameChips={(id) => sidebarComputerNameChips(computers, id)} />);
    const row = (label: string) => screen.getAllByRole("treeitem").find((el) => el.getAttribute("aria-label")?.startsWith(label))!;
    return { row, onRenameComputer };
  }
  const chips = () => within(screen.getByRole("toolbar", { name: "Suggested names" })).getAllByRole("button");

  it("shows 3 places and 3 theme words, skipping the other computers' names", () => {
    const { row } = setupChips([computer("local", "Hamed-MacBook-Pro", "local"), computer("node:a", "Work", "matrix")]);
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    const names = chips().map((chip) => chip.textContent);
    expect(names).toHaveLength(6);
    expect(names.slice(0, 3)).toEqual(["Home", "Studio", "Office"]);
    expect(names).toEqual(sidebarComputerNameChips([computer("local", "Hamed-MacBook-Pro", "local"), computer("node:a", "Work", "matrix")], "local"));
  });

  it("the chip row takes a second row under the computer row while editing, then goes away", () => {
    const { row } = setupChips();
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    const slot = screen.getByRole("toolbar", { name: "Suggested names" }).closest<HTMLElement>("[role='none']")!;
    expect(slot.style.height).toBe("58px");
    expect(row("Main computer").parentElement!.closest<HTMLElement>("[role='none']")!.style.top).toBe("58px");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(row("Main computer").parentElement!.closest<HTMLElement>("[role='none']")!.style.top).toBe("29px");
  });

  it("a chip fills the field and keeps editing; Enter in the field saves it", () => {
    const { row, onRenameComputer } = setupChips();
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    fireEvent.click(chips()[1]!);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Rename Hamed-MacBook-Pro" });
    expect(field.value).toBe("Work");
    expect(onRenameComputer).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRenameComputer).toHaveBeenCalledWith("local", "Work");
  });

  it("Tab from the field enters the chips; ←/→ move between them (wrapping) and never reach the tree", () => {
    const { row } = setupChips();
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    const field = screen.getByRole("textbox");
    fireEvent.keyDown(field, { key: "Tab" });
    const all = chips();
    expect(all[0]).toHaveFocus();
    expect(all.map((chip) => chip.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    fireEvent.keyDown(all[0]!, { key: "ArrowRight" });
    expect(all[1]).toHaveFocus();
    expect(all[1]!.tabIndex).toBe(0);
    fireEvent.keyDown(all[1]!, { key: "ArrowLeft" });
    fireEvent.keyDown(all[0]!, { key: "ArrowLeft" });
    expect(all[5]).toHaveFocus();
    // Still editing after focus moved between the field and the chips.
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(all[5]!, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  it("Enter on a chip fills the field and returns focus to it", () => {
    const { row, onRenameComputer } = setupChips();
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Tab" });
    fireEvent.keyDown(chips()[0]!, { key: "ArrowRight" });
    fireEvent.click(chips()[1]!);
    const field = screen.getByRole<HTMLInputElement>("textbox");
    expect(field.value).toBe("Work");
    expect(field).toHaveFocus();
    expect(onRenameComputer).not.toHaveBeenCalled();
  });

  it("focus moving to a chip does not cancel; focus leaving the rename area does", () => {
    const { row, onRenameComputer } = setupChips();
    fireEvent.doubleClick(row("Hamed-MacBook-Pro"));
    const field = screen.getByRole("textbox");
    fireEvent.blur(field, { relatedTarget: chips()[2] });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.blur(chips()[2]!, { relatedTarget: field });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.blur(chips()[2]!, { relatedTarget: document.body });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(onRenameComputer).not.toHaveBeenCalled();
  });

  it("a terminal row's rename has no chips", () => {
    const withTerminal = [{ ...computer("local", "Hamed-MacBook-Pro", "local"), projects: [{ id: "home", name: "Home", sessions: [{ id: "t1", title: "shell", kind: "terminal" as const, status: "idle" as const }] }] }];
    const { row } = setupChips(withTerminal, vi.fn());
    fireEvent.doubleClick(row("shell"));
    expect(screen.getByRole("textbox", { name: "Rename shell" })).toBeInTheDocument();
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});
