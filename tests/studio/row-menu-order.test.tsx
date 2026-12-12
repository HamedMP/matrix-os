// @vitest-environment jsdom
// Outcome: every sidebar row menu reads the same way (open, place, share, edit, then destructive below a
// line) and opens from the mouse and the keyboard. Faults detected: registration order leaking into menu
// order, destructive items mixed with safe ones, flag-off items shown, ⇧F10 not opening the menu.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRowMenu, ContextMenu, rowMenuToSections, sidebarRowMenus, registerSidebarRowMenu, type RowMenuContext } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); sidebarRowMenus.clear(); });

const ctx: RowMenuContext = { rowKind: "session", id: "s1", computerId: "local" };

function seed(run = vi.fn()) {
  registerSidebarRowMenu({ id: "close", rowKinds: ["session"], group: "destructive", label: "Close terminal", run });
  registerSidebarRowMenu({ id: "rename", rowKinds: ["session"], group: "edit", label: "Rename", run });
  registerSidebarRowMenu({ id: "share", rowKinds: ["session"], group: "share", label: "Share", run, flag: "studio_v2_team_org" });
  registerSidebarRowMenu({ id: "split", rowKinds: ["session"], group: "place", label: "Split right", run });
  registerSidebarRowMenu({ id: "open", rowKinds: ["session"], group: "open", label: "Open in a tab", run });
  registerSidebarRowMenu({ id: "project-only", rowKinds: ["project"], group: "open", label: "Open project", run });
  return run;
}

describe("row menus", () => {
  it("orders open, place, share, edit, destructive and hides flag-off items", () => {
    seed();
    const on = buildRowMenu(ctx, sidebarRowMenus.list(), () => true);
    expect(on.map((s) => s.group)).toEqual(["open", "place", "share", "edit", "destructive"]);
    const off = buildRowMenu(ctx, sidebarRowMenus.list(), (flag) => flag !== "studio_v2_team_org");
    expect(off.flatMap((s) => s.items.map((i) => i.id))).toEqual(["open", "split", "rename", "close"]);
  });

  it("opens on ⇧F10 with a separator before the destructive item", async () => {
    const run = seed();
    const sections = rowMenuToSections(buildRowMenu(ctx, sidebarRowMenus.list(), () => true), ctx);
    render(
      <ContextMenu sections={sections} label="Session actions">
        <div role="treeitem" aria-selected={false} tabIndex={0}>fix-ci · claude</div>
      </ContextMenu>,
    );
    fireEvent.keyDown(screen.getByRole("treeitem"), { key: "F10", shiftKey: true });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Open in a tab", "Split right", "Share", "Rename", "Close terminal"]);
    expect(screen.getAllByRole("separator").length).toBeGreaterThanOrEqual(4);
    expect(items.at(-1)).toHaveAttribute("data-destructive", "true");
    fireEvent.click(items[0]!);
    expect(run).toHaveBeenCalledWith(ctx);
  });
});
