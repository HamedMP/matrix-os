// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BUILTIN_VIEW_SUMMARIES, type ViewList } from "@matrix-os/contracts/view-registry";

const BUILTIN_VIEWS = BUILTIN_VIEW_SUMMARIES.filter((view) => view.tier === "builtin");
import { AppearanceSkins } from "../../packages/ui/src/settings/appearance/AppearanceSkins";

// Figma 3g.13 Skins (3050:12976): 'Full UI skins built on Matrix API.', one card per installed view that isn't a
// built-in layout (XP Classic first-party, sandboxed app views), with 'View · first-party' / 'View · sandboxed' and its
// description; a card switches to that view; 'Manage views' opens Views & plugins. Faults: built-in layouts listed as
// skins; a card that does nothing; Manage views missing.
afterEach(cleanup);

const views: ViewList = {
  items: [
    ...BUILTIN_VIEW_SUMMARIES,
    { id: "app:agents-first", title: "Agents-first", description: "Agents across computers as columns", icon: "columns", tier: "sandboxed",
      publisher: "Kai", publisherVerified: false, version: "0.2.0", permissions: [], skin: false },
  ],
} as unknown as ViewList;

it("lists skins and views as cards that switch the view, and opens Manage views", () => {
  const onSelect = vi.fn();
  const onManageViews = vi.fn();
  render(<AppearanceSkins views={views} currentView="studio" onSelect={onSelect} onManageViews={onManageViews} />);
  const section = screen.getByRole("region", { name: "Skins" });
  expect(section.textContent).toContain("Full UI skins built on Matrix API.");
  const cards = within(section).getAllByRole("button", { name: /^Use / });
  expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Use XP Classic", "Use Win11", "Use Agents-first"]);
  expect(cards[0]!.textContent).toContain("View · first-party");
  expect(cards[2]!.textContent).toContain("View · sandboxed");
  expect(cards[2]!.textContent).toContain("Agents across computers as columns");
  fireEvent.click(cards[2]!);
  expect(onSelect).toHaveBeenCalledWith("app:agents-first");
  fireEvent.click(within(section).getByRole("button", { name: "Manage views" }));
  expect(onManageViews).toHaveBeenCalled();
});

it("says while views load and when none are installed", () => {
  const { rerender } = render(<AppearanceSkins views={null} currentView="studio" onSelect={vi.fn()} onManageViews={vi.fn()} />);
  expect(screen.getByRole("status").textContent).toBe("Loading skins…");
  rerender(<AppearanceSkins views={{ items: BUILTIN_VIEWS } as unknown as ViewList} currentView="studio" onSelect={vi.fn()} onManageViews={vi.fn()} />);
  expect(screen.getByText("No skins installed yet.")).toBeTruthy();
});
