// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { computerIdentityStore } from "../../packages/ui/src/studio/computers/computer-identity-store";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

// Hamed 2026-12-13: customize a computer's icon, colour and name, or a space's colour, by right-clicking it in the
// sidebar, and see the result there. Faults caught: no menu on scope rows, the editor not opened for that computer,
// host actions missing, and a customized computer still showing the default kind mark.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderSidebar(rowMenu?: Parameters<typeof StudioSidebar>[0]["scopeRowMenu"]) {
  const space = { id: "release", name: "Release", pinned: false };
  const local = { id: "ssh:ci", label: "ci", kind: "ssh", connection: "connected", projects: [] } as const;
  const sources = { ownerSpaces: { spaces: [space] }, computers: [{ ...local, terminals: [], spaces: [space] }], now: 0 };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, STUDIO_SIDEBAR_ALL);
  render(<StudioSidebar
    computers={[local]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.4}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn(), onPinScope: vi.fn() }} onOpenScope={vi.fn()}
    scopeRowMenu={rowMenu}
  />);
  return within(screen.getByRole("region", { name: "Sidebar scopes" }));
}

describe("customize from the sidebar's right-click menu", () => {
  it("opens the icon, colour and name editor for the computer right-clicked", async () => {
    vi.spyOn(computerIdentityStore, "editable").mockReturnValue(true);
    const open = vi.spyOn(computerIdentityStore, "open").mockImplementation(() => undefined);
    const scopes = renderSidebar();
    fireEvent.contextMenu(scopes.getByRole("button", { name: "ci" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Change icon, colour and name/ }));
    expect(open).toHaveBeenCalledWith("ssh:ci", "ci");
  });

  it("adds the host's actions for a row, such as a space's colour", async () => {
    const onColor = vi.fn();
    const scopes = renderSidebar((row) => row.scope.kind === "space"
      ? [{ id: "space", items: [{ id: "color-green", label: "Green", onSelect: onColor }] }] : null);
    fireEvent.click(scopes.getByRole("button", { name: "Expand ci" }));
    fireEvent.contextMenu(scopes.getByRole("button", { name: "Release" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Green" }));
    expect(onColor).toHaveBeenCalledOnce();
  });

  it("shows a customized computer's own mark instead of its kind mark", () => {
    vi.spyOn(computerIdentityStore, "stored").mockReturnValue(new Map([["ssh:ci", { emoji: "🦊", color: "orange" }]]) as never);
    const scopes = renderSidebar();
    const row = scopes.getByRole("button", { name: "ci" });
    expect(row.querySelector(".st-computer-mark[data-color='orange']")).not.toBeNull();
  });
});
