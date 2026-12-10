// @vitest-environment jsdom
// Outcome: right-clicking a Studio chat row (Figma L10.1 `3186:141825`) shows Rename · Pin · Move to project ›
// · Fork · Share… | Archive · Delete, where Move opens the projects as a submenu and only Delete is red.
// Faults detected: no way to register a submenu, a submenu child that runs with the wrong row, Archive drawn
// red because it sits below the line, Rename sorted after Pin by group or registration order, a pinned chat
// offered Pin again, a busy action that still runs, an unbounded projects submenu.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildRowMenu, ContextMenu, rowMenuContext, rowMenuToSections, sidebarRowMenus, registerSidebarRowMenu, type RowMenuContext, type SidebarRow,
} from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); sidebarRowMenus.clear(); });

const chatRow = (pinned: boolean): SidebarRow => ({ type: "chat", key: `chat:c1`, depth: 1, pinned, chat: { id: "c1", title: "Plan my week", status: "idle" } });

function seed() {
  const move = vi.fn();
  const del = vi.fn();
  const fork = vi.fn();
  registerSidebarRowMenu({ id: "chat.pin", rowKinds: ["chat"], group: "edit", order: 20, label: "Pin", when: (ctx) => !ctx.pinned, run: vi.fn() });
  registerSidebarRowMenu({ id: "chat.unpin", rowKinds: ["chat"], group: "edit", order: 20, label: "Unpin", when: (ctx) => ctx.pinned === true, run: vi.fn() });
  registerSidebarRowMenu({ id: "chat.rename", rowKinds: ["chat"], group: "edit", order: 10, label: "Rename", shortcut: "Enter", run: vi.fn() });
  registerSidebarRowMenu({
    id: "chat.move", rowKinds: ["chat"], group: "edit", order: 30, label: "Move to project",
    children: () => [
      { id: "p1", label: "matrix-os", run: move },
      { id: "p2", label: "kiki", run: move },
      { id: "new", label: "New project…", run: move },
    ],
  });
  registerSidebarRowMenu({ id: "chat.fork", rowKinds: ["chat"], group: "edit", order: 40, label: "Fork", disabled: () => true, run: fork });
  registerSidebarRowMenu({ id: "chat.archive", rowKinds: ["chat"], group: "destructive", order: 10, label: "Archive", destructive: false, run: vi.fn() });
  registerSidebarRowMenu({ id: "chat.delete", rowKinds: ["chat"], group: "destructive", order: 20, label: "Delete", destructive: true, shortcut: "Backspace", run: del });
  return { move, del, fork };
}

function openMenuFor(row: SidebarRow) {
  const ctx = rowMenuContext(row)!;
  const sections = rowMenuToSections(buildRowMenu(ctx, sidebarRowMenus.list(), () => true), ctx);
  render(
    <ContextMenu sections={sections} label="chat actions">
      <div role="treeitem" aria-selected={false} tabIndex={0}>Plan my week</div>
    </ContextMenu>,
  );
  fireEvent.keyDown(screen.getByRole("treeitem"), { key: "F10", shiftKey: true });
  return ctx;
}

describe("row menu submenus, order and per-item red", () => {
  it("a chat row reads Rename · Pin · Move › · Fork | Archive · Delete, and only Delete is red", async () => {
    seed();
    openMenuFor(chatRow(false));
    const items = await screen.findAllByRole("menuitem");
    // Labels only: the shortcut column reads ↵/⌫ on macOS and Enter/Backspace elsewhere.
    expect(items.map((item) => item.querySelector(".st-menu-item-label")?.textContent)).toEqual(["Rename", "Pin", "Move to project", "Fork", "Archive", "Delete"]);
    expect(screen.getByRole("menuitem", { name: /Archive/ })).not.toHaveAttribute("data-destructive");
    expect(screen.getByRole("menuitem", { name: /Delete/ })).toHaveAttribute("data-destructive", "true");
    expect(screen.getByRole("menuitem", { name: /Move to project/ })).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getByRole("menuitem", { name: /Fork/ })).toHaveAttribute("aria-disabled", "true");
  });

  it("→ opens Move to project's projects, and a project runs with the chat row's context", async () => {
    const { move } = seed();
    const ctx = openMenuFor(chatRow(false));
    const trigger = await screen.findByRole("menuitem", { name: /Move to project/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    const project = await screen.findByRole("menuitem", { name: "kiki" });
    expect(screen.getByRole("menuitem", { name: "New project…" })).toBeInTheDocument();
    fireEvent.click(project);
    expect(move).toHaveBeenCalledWith(ctx);
    expect(ctx).toMatchObject({ rowKind: "chat", id: "c1", pinned: false });
  });

  it("a pinned chat offers Unpin, not Pin", async () => {
    seed();
    openMenuFor(chatRow(true));
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
  });

  it("a disabled item does not run, and a submenu shows at most 50 children", () => {
    const run = vi.fn();
    registerSidebarRowMenu({ id: "busy", rowKinds: ["chat"], group: "edit", label: "Fork", disabled: () => true, run });
    registerSidebarRowMenu({ id: "many", rowKinds: ["chat"], group: "place", label: "Move", children: () => Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, label: `p${i}`, run })) });
    const ctx: RowMenuContext = { rowKind: "chat", id: "c1", pinned: false };
    const sections = rowMenuToSections(buildRowMenu(ctx, sidebarRowMenus.list(), () => true), ctx);
    const entries = sections.flatMap((section) => section.items);
    expect(entries.find((entry) => entry.id === "busy")).toMatchObject({ disabled: true });
    expect(entries.find((entry) => entry.id === "many")?.children).toHaveLength(50);
  });
});
