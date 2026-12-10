// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioAppearancePage } from "../../packages/ui/src/settings/appearance/StudioAppearancePage";

// t14m 3g.13: one shared Appearance page, Figma order (Mode, Themes, Custom themes, Accent from the host's theme
// block, then Skins, Wallpaper, Layout, Terminal, Material, Motion, Live preview); Typography and Dock below in a
// collapsed 'More'. Faults: sections out of Figma order; extras shown open; a host dropping a section silently.
afterEach(cleanup);

it("lays out the sections in Figma's order with More collapsed below", () => {
  render(<StudioAppearancePage
    themes={<section aria-label="Mode"><h3>Mode</h3></section>}
    skins={{ views: null, currentView: "studio", onSelect: vi.fn(), onManageViews: vi.fn() }}
    wallpaper={{ tiles: [], selected: null, onSelect: vi.fn() }}
    view={{ value: "studio", onChange: vi.fn() }}
    terminal={null}
    material={{ state: { supported: false, enabled: false } }}
    preview={{ label: "Studio view · Matrix theme", content: <div>preview</div> }}
    more={<h4>Typography</h4>} />);
  const titles = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
  expect(titles).toEqual(["Mode", "Skins", "Wallpaper", "Layout", "Material", "Motion", "Live preview"]);
  expect(screen.getByText("Studio view · Matrix theme")).toBeTruthy();
  const more = screen.getByText("More").closest("details")!;
  expect(more.open).toBe(false);
  fireEvent.click(screen.getByText("More"));
  expect(screen.getByRole("heading", { name: "Typography" })).toBeTruthy();
});
