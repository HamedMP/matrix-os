// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioSidebar, studioHost, resolveTabSurface, type SidebarRow, type TreeComputer } from "@matrix-os/ui/studio";
import * as studio from "@matrix-os/ui/studio";
import type { StudioTabRef } from "@matrix-os/contracts/studio";

afterEach(cleanup);

const computer: TreeComputer = { id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [] };
const id = "fe34e9de-c642-4d97-a30b-12075d85f104";
const scopeId = `user:${id}`;
const unrelated: SidebarRow = { type: "chat", key: "chat:other", depth: 1, pinned: false, chat: { id: "other", title: "Unrelated chat", status: "idle" } };
const member: SidebarRow = { type: "chat", key: "chat:member", depth: 1, pinned: false, chat: { id: "member", title: "Release summary", status: "idle" } };
const space = { id: scopeId, label: "V1 owner release Space", pinned: false, rows: [member] };

it("selects owner Space independently of opening it and renders server-confirmed pins", () => {
  const onOpenSpace = vi.fn();
  const onPinSpace = vi.fn();
  function Harness({ pinned = false }: { pinned?: boolean }) {
    const [selectedId, onSelectSpace] = useState<string | null>(null);
    return <StudioSidebar computers={[computer]} rows={[member, unrelated]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()}
      split={0.45} onOpen={vi.fn()} onToggle={vi.fn()} ownerSpaces={{ spaces: [{ ...space, pinned }], selectedId, onSelectSpace, onOpenSpace, onPinSpace }} />;
  }
  const { rerender } = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: space.label }));
  expect(screen.getByRole("button", { name: space.label })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("treeitem", { name: /Release summary/ })).toBeVisible();
  expect(screen.queryByRole("treeitem", { name: /Unrelated chat/ })).toBeNull();
  expect(onOpenSpace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: `Pin ${space.label}` }));
  expect(onPinSpace).toHaveBeenCalledWith(scopeId, true);
  expect(screen.queryByRole("region", { name: "Pinned" })).toBeNull();
  rerender(<Harness pinned />);
  expect(within(screen.getByRole("region", { name: "Pinned" })).getByRole("button", { name: space.label })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(screen.getByRole("region", { name: "Pinned" })).getByRole("button", { name: `Open ${space.label} in tab` }));
  expect(onOpenSpace).toHaveBeenCalledWith(scopeId);
});

it("opens the exact registered owner Space and its rows without an Inbox provider", () => {
  const unregister = studio.registerStudioSpacePage();
  const onOpen = vi.fn();
  const openTab = vi.fn<(ref: StudioTabRef, options?: { title?: string }) => void>();
  const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  try {
    studio.openStudioSpacePage({ spaceId: scopeId, title: space.label });
    const ref = openTab.mock.calls[0]?.[0];
    expect(ref).toMatchObject({ kind: "builtin", path: "__space__", computerId: "local", params: { space: expect.stringMatching(/^user-fe34e9de-/) } });
    const Surface = resolveTabSurface(ref!)?.component;
    expect(Surface).toBeDefined();
    if (!Surface || !ref) throw new Error("Missing registered Space surface");
    const { rerender } = render(<studio.StudioScopePageContext.Provider value={{ spaces: [], status: "loading", onOpen }}><Surface tabId="space-tab" tabRef={ref} active /></studio.StudioScopePageContext.Provider>);
    expect(screen.getByRole("status")).toHaveTextContent("Loading space");
    rerender(<studio.StudioScopePageContext.Provider value={{ spaces: [space], status: "ready", onOpen }}><Surface tabId="space-tab" tabRef={ref} active /></studio.StudioScopePageContext.Provider>);
    expect(screen.getByRole("heading", { level: 1, name: space.label })).toBeVisible();
    expect(screen.getByRole("list", { name: `Items in ${space.label}` }).closest(".ph-no-capture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Release summary" }));
    expect(onOpen).toHaveBeenCalledWith(member, scopeId);
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    rerender(<studio.StudioScopePageContext.Provider value={{ spaces: [{ ...space, rows: [] }], status: "ready", onOpen }}><Surface tabId="space-tab" tabRef={ref} active /></studio.StudioScopePageContext.Provider>);
    expect(screen.getByRole("heading", { level: 1, name: space.label })).toBeVisible();
  } finally {
    unbind();
    unregister();
  }
});

it("runs only the host's optional row action and preserves exact Open", () => {
  const onOpen = vi.fn();
  const onAction = vi.fn();
  const unregister = studio.registerStudioSpacePage();
  try {
    const ref = { kind: "builtin", computerId: "local", path: "__space__", params: { space: studio.studioScopeToken(scopeId) } } as const;
    const Surface = resolveTabSurface(ref)?.component;
    if (!Surface) throw new Error("Missing registered Space surface");
    const { rerender } = render(<studio.StudioScopePageContext.Provider value={{ spaces: [space], status: "ready", onOpen,
      renderRowActions: (row) => <button type="button" onClick={() => onAction(row)}>Mark done</button> }}>
      <Surface tabId="space-tab" tabRef={ref} active />
    </studio.StudioScopePageContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    expect(onAction).toHaveBeenCalledWith(member);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open Release summary" }));
    expect(onOpen).toHaveBeenCalledWith(member, scopeId);
    rerender(<studio.StudioScopePageContext.Provider value={{ spaces: [space], status: "ready", onOpen, canOpenRow: () => false }}>
      <Surface tabId="space-tab" tabRef={ref} active />
    </studio.StudioScopePageContext.Provider>);
    expect(screen.queryByRole("button", { name: "Open Release summary" })).toBeNull();
  } finally {
    unregister();
  }
});
