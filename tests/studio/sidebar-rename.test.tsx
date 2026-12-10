// @vitest-environment jsdom
// Hamed 2026-12-10 (12:2x): rename a terminal inline in the sidebar (double-click the row or F2; Enter saves, Esc
// cancels) and show its ID subtly (row hover tooltip). Faults detected: rename only from the pane header, Enter not
// saving, Escape or a click away renaming anyway, an empty name saved, the row menu's Rename not starting the edit.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, requestSidebarRename, SidebarTree, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const computers: TreeComputer[] = [{
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "__loose__", name: "Terminals", loose: true, sessions: [
    { id: "tws_a:tt_one", title: "matrix-os", kind: "terminal", status: "idle" },
    { id: "tws_a:tt_two", title: "kiki", kind: "terminal", status: "idle" },
  ] }],
}];

function setup() {
  const rows = buildSessionTree({ computers, selection: "all" });
  const onRename = vi.fn<(row: { session: { id: string } }, name: string) => void>();
  const onOpen = vi.fn();
  render(<SidebarTree rows={rows} onOpen={onOpen} onToggle={vi.fn()} onRenameSession={onRename as never} initialHeight={900} />);
  const row = (title: string) => screen.getAllByRole("treeitem").find((el) => el.getAttribute("aria-label")?.startsWith(title))!;
  return { onRename, onOpen, row };
}

describe("sidebar inline rename", () => {
  it("double-click edits in place; Enter saves the trimmed name", () => {
    const { onRename, row } = setup();
    fireEvent.doubleClick(row("matrix-os"));
    const field = screen.getByRole("textbox", { name: "Rename matrix-os" });
    expect(field).toHaveValue("matrix-os");
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "  api server  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename).toHaveBeenCalledOnce();
    expect(onRename.mock.calls[0]![0].session.id).toBe("tws_a:tt_one");
    expect(onRename.mock.calls[0]![1]).toBe("api server");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("Escape, a click away, an unchanged or empty name rename nothing", () => {
    const { onRename, row } = setup();
    fireEvent.doubleClick(row("matrix-os"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "other" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.doubleClick(row("matrix-os"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "other" } });
    fireEvent.blur(screen.getByRole("textbox"));
    fireEvent.doubleClick(row("matrix-os"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    fireEvent.doubleClick(row("matrix-os"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
  });

  it("F2 on the focused row and the row menu's request both start the edit", () => {
    const { row } = setup();
    fireEvent.keyDown(row("kiki"), { key: "F2" });
    expect(screen.getByRole("textbox", { name: "Rename kiki" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    act(() => requestSidebarRename("tws_a:tt_one"));
    expect(screen.getByRole("textbox", { name: "Rename matrix-os" })).toBeInTheDocument();
  });

  it("shows the terminal ID on hover", () => {
    const { row } = setup();
    expect(row("matrix-os")).toHaveAttribute("title", expect.stringContaining("tt_one"));
  });

  it("without a host rename, double-click does not edit", () => {
    const rows = buildSessionTree({ computers, selection: "all" });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    fireEvent.doubleClick(screen.getAllByRole("treeitem").find((el) => el.getAttribute("aria-label")?.startsWith("kiki"))!);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
