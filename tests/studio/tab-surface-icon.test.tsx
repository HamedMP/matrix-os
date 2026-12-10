// @vitest-environment jsdom
// fid-polish on Figma 4.3: Agents, Brain and Files tabs all showed the generic page glyph. A tab takes its
// surface's icon, else its home rail item's. Faults detected: generic glyph for a registered surface.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Brain, Bot } from "lucide-react";
import { railItems, registerRailItem, registerTabSurface, tabSurfaceMeta, tabSurfaces, TabBar } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); tabSurfaces.clear(); railItems.clear(); });

describe("tab surface icon", () => {
  it("uses the surface's icon, else its rail item's", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", icon: Brain, component: () => null });
    registerRailItem({ id: "agents", label: "Agents", icon: Bot });
    registerTabSurface({ id: "agents", kind: "builtin", path: "__agents__", railId: "agents", component: () => null });
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "c", path: "__brain__" }).icon).toBe(Brain);
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "c", path: "__agents__" }).icon).toBe(Bot);
    expect(tabSurfaceMeta(null).icon).toBeNull();
  });

  it("draws the given icon on the tab", () => {
    const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };
    render(<TabBar tabs={[{ id: "b", title: "Brain", kind: "builtin", computer, icon: Brain }]} activeId="b" onActivate={() => undefined} onClose={() => undefined} />);
    expect(screen.getByRole("tab", { name: /Brain/ }).querySelector("svg.lucide-brain")).not.toBeNull();
  });
});
