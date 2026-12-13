// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioPalette } from "../../packages/ui/src/studio/shell/StudioPalette";
import { studioPalettePlaces } from "../../packages/ui/src/studio/shell/palette-places";
import { studioPaletteInventory } from "../../packages/ui/src/studio/shell/palette-inventory";

// Hamed 2026-12-13: ⌘K should show computers, spaces, projects and agents with their icon and colour. Faults caught:
// places missing from search, a generic icon where the sidebar shows a computer tile, space colour or agent logo, and
// choosing a place not selecting it.
afterEach(cleanup);

const sources = {
  now: 0,
  ownerSpaces: { spaces: [{ id: "factory", name: "factory", color: "green" }] },
  computers: [{
    id: "ssh:ci", label: "ci", kind: "ssh", connection: "connected", projects: [{ id: "matrix-os", name: "matrix-os" }],
    spaces: [{ id: "factory", name: "factory", color: "green" }],
    terminals: [{ id: "ci/t1", title: "orchestrator-codex", agent: "codex", status: "working", updatedAt: "2026-12-13T10:00:00Z",
      currentFolder: "projects/matrix-os", herdrSession: "s1", herdrSpaceId: "sp1", herdrSpace: "studio" }],
  }],
} as never;

function renderPalette(onSelect = vi.fn()) {
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, STUDIO_SIDEBAR_ALL);
  const inventory = studioPaletteInventory(sources, "computer:main", {
    canOpenTerminal: () => true, openTerminal: vi.fn(), openChat: vi.fn(),
  });
  render(<StudioPalette open onOpenChange={vi.fn()} recent={inventory.recent} searchItems={inventory.searchItems}
    places={studioPalettePlaces(model, onSelect)} actions={[]} computerLabel="Main computer" />);
  return onSelect;
}

describe("⌘K places and marks", () => {
  it("shows an agent's logo on its terminal row", () => {
    renderPalette();
    const row = screen.getByRole("option", { name: /orchestrator-codex/ });
    expect(row.querySelector("[data-agent-mark]")).not.toBeNull();
  });

  // Hamed 2026-12-13: ⌘K shows where a running agent is: its space, folder and computer.
  it("shows a running agent's space, folder and computer", () => {
    renderPalette();
    const row = screen.getByRole("option", { name: /orchestrator-codex/ });
    expect(row).toHaveTextContent("studio · ~/projects/matrix-os · ci");
  });

  it("finds computers, spaces and projects with their sidebar marks, and selects the one chosen", () => {
    const onSelect = renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "ci" } });
    const group = screen.getByRole("group", { name: "Go to" });
    const computer = within(group).getByRole("option", { name: /^ci/ });
    expect(computer.querySelector(".st-v1-computer-mark[data-kind='ssh']")).not.toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "factory" } });
    const space = within(screen.getByRole("group", { name: "Go to" })).getByRole("option", { name: /factory/ });
    expect(space.querySelector(".st-v1-space-dot[data-color='green']")).not.toBeNull();
    fireEvent.click(space);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "space" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "matrix-os" } });
    expect(within(screen.getByRole("group", { name: "Go to" })).getByRole("option", { name: /matrix-os/ })).toBeInTheDocument();
  });
});
