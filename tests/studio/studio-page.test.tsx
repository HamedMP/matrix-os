// @vitest-environment jsdom
// Outcome: a registered tab surface can be a full page (Figma 4.3 Agents `3064:23613`): hosts read `page` from
// its metadata, and the page draws one header row with Back to app, title, meta and actions.
// Faults detected: page metadata lost for a registered surface, a page header without Back when hosted,
// Back that does not call the host, a header showing Back when the surface is not a page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTabSurface, StudioPageHeader, tabSurfaceMeta, tabSurfaces } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); tabSurfaces.clear(); });

const Empty = () => null;

describe("Studio page mode", () => {
  it("a page surface's metadata says page; others do not", () => {
    registerTabSurface({ id: "builtin:__agents__", kind: "builtin", path: "__agents__", page: true, component: Empty });
    registerTabSurface({ id: "builtin:__notes-test__", kind: "builtin", path: "__notes-test__", component: Empty });
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "local", path: "__agents__" }).page).toBe(true);
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "local", path: "__notes-test__" }).page).toBe(false);
    expect(tabSurfaceMeta(null).page).toBe(false);
  });

  it("the header shows Back to app only when hosted as a page, and Back calls the host", () => {
    const onBack = vi.fn();
    const { rerender } = render(<StudioPageHeader title="Agents" meta="10 across 3 computers" onBack={onBack} actions={<button type="button">New agent</button>} />);
    expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByText("10 across 3 computers")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back to app/ }));
    expect(onBack).toHaveBeenCalledTimes(1);
    rerender(<StudioPageHeader title="Agents" />);
    expect(screen.queryByRole("button", { name: /Back to app/ })).toBeNull();
  });
});
