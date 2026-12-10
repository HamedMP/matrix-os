// @vitest-environment jsdom
// Hamed 2026-12-09 (studio-next-gaps.md, item 1): a computer's "+" opens the Figma New… menu (L7.1 `3184:125248`:
// New chat, New terminal, New agent session | New project, …), not just a terminal. Faults detected: the "+" ran
// New terminal directly; the menu's New terminal started on the wrong computer; the "+" also opened or toggled the row.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, scopeNewMenu, SidebarTree, type MenuSection, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  // Radix menus measure and observe their content.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const computers: TreeComputer[] = [
  { id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", projects: [] },
  { id: "computer:build", label: "build-server", kind: "ssh", connection: "connected", projects: [] },
];

const base = (newTerminal: () => void, newProject: () => void): MenuSection[] => [
  { id: "start", items: [{ id: "new-chat", label: "New chat", onSelect: vi.fn() }, { id: "new-terminal", label: "New terminal", onSelect: newTerminal }] },
  { id: "create", items: [{ id: "new-project", label: "New project", onSelect: newProject }] },
];

function openPlus(label: string) {
  const plus = screen.getByRole("button", { name: `New in ${label}` });
  fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(plus);
  return screen.getByRole("menu");
}

describe("sidebar computer New… menu", () => {
  it("opens the New… menu for that computer; New terminal starts there; the row does not open", () => {
    const rows = buildSessionTree({ computers, selection: "all" });
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const started: string[] = [];
    const newProject = vi.fn();
    const newMenuFor = (computerId: string) => scopeNewMenu(base(() => started.push("unscoped"), newProject), { "new-terminal": () => started.push(computerId) });
    render(<SidebarTree rows={rows} onOpen={onOpen} onToggle={onToggle} newMenuFor={newMenuFor} initialHeight={900} />);

    const menu = openPlus("build-server");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["New chat", "New terminal", "New project"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New terminal" }));
    expect(started).toEqual(["computer:build"]);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.click(within(openPlus("Main computer")).getByRole("menuitem", { name: "New project" }));
    expect(newProject).toHaveBeenCalledOnce();
  });

  it("a project's + opens the menu for that project; the loose Terminals group has none", () => {
    const rows = buildSessionTree({ computers: [{ ...computers[0]!, projects: [
      { id: "p-kiki", name: "kiki", sessions: [] },
      { id: "__loose__", name: "Terminals", loose: true, sessions: [] },
    ] }], selection: "all" });
    const onOpen = vi.fn();
    const started: string[] = [];
    const newMenuFor = (computerId: string, project?: { id: string }) =>
      scopeNewMenu(base(() => undefined, vi.fn()), { "new-terminal": () => started.push(`${computerId}/${project?.id ?? "-"}`) });
    render(<SidebarTree rows={rows} onOpen={onOpen} onToggle={vi.fn()} newMenuFor={newMenuFor} initialHeight={900} />);
    expect(screen.queryByRole("button", { name: "New in Terminals" })).toBeNull();
    fireEvent.click(within(openPlus("kiki")).getByRole("menuitem", { name: "New terminal" }));
    expect(started).toEqual(["computer:main/p-kiki"]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("scopeNewMenu replaces only the named items and keeps the rest", () => {
    const keep = vi.fn();
    const sections = scopeNewMenu(base(keep, keep), { "new-terminal": () => undefined });
    expect(sections.map((section) => section.items.map((item) => item.id))).toEqual([["new-chat", "new-terminal"], ["new-project"]]);
    sections[1]!.items[0]!.onSelect();
    expect(keep).toHaveBeenCalledOnce();
  });
});
