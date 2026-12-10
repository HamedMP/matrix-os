// @vitest-environment jsdom
// Sidebar slice 1c (Figma 97.9 `3620:2`, 97.2 `3617:2`): the sidebar's Inbox row sits under search and above the lens
// switcher, with an orange count of what needs you; clicking it opens the Inbox page.
// Faults detected: the row missing, placed below the lens switcher, showing a "0" badge, not announcing the count in its
// accessible name, not marking itself current while the Inbox is open, or not reaching the host on click; a host
// without an inbox getting the row anyway.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, StudioSidebar, type SidebarComputerSource, type SidebarGroupBy, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(cleanup);

const SOURCES: SidebarComputerSource[] = [{
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", projects: [],
  terminals: [{ id: "t1", title: "factory", status: "needs-you" }],
}];
const TREE: TreeComputer[] = SOURCES.map(({ id, label, kind, connection }) => ({ id, label, kind, connection, projects: [] }));

function renderSidebar(inbox?: React.ComponentProps<typeof StudioSidebar>["inbox"]) {
  const rows = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, { computers: SOURCES, now: Date.now() }).rows;
  render(<StudioSidebar computers={TREE} rows={rows} groupBy={DEFAULT_SIDEBAR_CONFIG.groupBy as SidebarGroupBy} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
    onOpen={vi.fn()} onToggle={vi.fn()} onSelect={vi.fn()} {...(inbox ? { inbox } : {})} />);
}

describe("sidebar Inbox row", () => {
  it("sits above the lens switcher with the needs-you count, and opens the Inbox", () => {
    const onOpen = vi.fn();
    renderSidebar({ count: 3, selected: false, onOpen });
    const row = screen.getByRole("button", { name: "Inbox, 3 need you" });
    expect(row).toHaveTextContent("3");
    expect(row).not.toHaveAttribute("aria-current");
    const switcher = screen.getByRole("button", { name: /Group by/ });
    expect(row.compareDocumentPosition(switcher) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("shows no badge at 0 and marks itself current while the Inbox is open", () => {
    renderSidebar({ count: 0, selected: true, onOpen: vi.fn() });
    const row = screen.getByRole("button", { name: "Inbox" });
    expect(row.querySelector(".st-sidebar-inbox-count")).toBeNull();
    expect(row).toHaveAttribute("aria-current", "page");
  });

  it("is absent when the host has no Inbox", () => {
    renderSidebar();
    expect(screen.queryByRole("button", { name: /^Inbox/ })).toBeNull();
  });
});
