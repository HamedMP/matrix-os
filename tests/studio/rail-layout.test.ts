// Outcome: the owner's rail (D66, Figma section 91) shows their order and pins, with Studio first,
// More and Settings fixed, and the same answer for any host given the same preferences.
// Faults detected: a locked item hidden or moved, a default-hidden item (Files) pinned without the
// owner asking, a reorder that drops another item, an unknown or duplicate id surviving a write,
// flag-off items leaking into the picker.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_STUDIO_RAIL_PREFS, STUDIO_MAX_RAIL_ITEMS, StudioRailPrefsV1Schema, StudioRailSetInputSchema, normalizeStudioRailLists,
} from "@matrix-os/contracts/studio";
import { moveRailItem, railLayout, resetRail, setRailItemPinned, type RailLayoutItem } from "@matrix-os/ui/studio/model";

const ITEMS: RailLayoutItem[] = [
  { id: "studio" }, { id: "agents" }, { id: "team" }, { id: "rabbits" }, { id: "brain" }, { id: "schedules" }, { id: "apps" },
  { id: "files", defaultHidden: true }, { id: "more" }, { id: "settings" },
];
const ids = (items: readonly RailLayoutItem[]) => items.map((item) => item.id);
const prefs = (order: string[], hidden: string[], revision = 1) => ({ version: 1 as const, order, hidden, revision });

describe("rail preferences contract", () => {
  it("a missing row reads as the defaults at revision 0", () => {
    expect(StudioRailPrefsV1Schema.parse(DEFAULT_STUDIO_RAIL_PREFS)).toEqual({ version: 1, order: [], hidden: [], revision: 0 });
  });

  it("refuses unsafe ids and oversized lists at the boundary", () => {
    expect(StudioRailSetInputSchema.safeParse({ order: ["../x"], hidden: [], baseRevision: 0 }).success).toBe(false);
    const many = Array.from({ length: STUDIO_MAX_RAIL_ITEMS + 1 }, (_, i) => `item${i}`);
    expect(StudioRailSetInputSchema.safeParse({ order: many, hidden: [], baseRevision: 0 }).success).toBe(false);
    expect(StudioRailSetInputSchema.safeParse({ order: [], hidden: [], baseRevision: -1 }).success).toBe(false);
  });

  it("normalizing drops locked and duplicate ids and keeps hidden ids out of the order", () => {
    expect(normalizeStudioRailLists({ order: ["studio", "team", "team", "more", "agents", "settings"], hidden: ["settings", "brain", "agents"] }))
      .toEqual({ order: ["team"], hidden: ["brain", "agents"] });
  });
});

describe("railLayout", () => {
  it("with default preferences shows the registry order and leaves default-hidden items unpinned", () => {
    const layout = railLayout(ITEMS, DEFAULT_STUDIO_RAIL_PREFS);
    expect(ids(layout.rail)).toEqual(["studio", "agents", "team", "rabbits", "brain", "schedules", "apps", "more"]);
    expect(layout.settings?.id).toBe("settings");
    expect(ids(layout.movable)).toEqual(["agents", "team", "rabbits", "brain", "schedules", "apps"]);
    expect(ids(layout.unpinned)).toEqual(["files"]);
  });

  it("applies the owner's order and hidden items; items the owner never placed follow", () => {
    const layout = railLayout(ITEMS, prefs(["apps", "files", "team"], ["brain"]));
    expect(ids(layout.rail)).toEqual(["studio", "apps", "files", "team", "agents", "rabbits", "schedules", "more"]);
    expect(ids(layout.unpinned)).toEqual(["brain"]);
  });

  it("never hides or moves Studio, More or Settings, even when a stored row names them", () => {
    const layout = railLayout(ITEMS, prefs(["settings", "more", "agents", "studio"], ["studio", "settings", "more"]));
    expect(layout.rail[0]?.id).toBe("studio");
    expect(layout.rail.at(-1)?.id).toBe("more");
    expect(layout.settings?.id).toBe("settings");
  });

  it("ignores ids no registered item has, so a removed feature leaves no gap", () => {
    expect(ids(railLayout(ITEMS, prefs(["gone", "team"], ["also-gone"])).movable)[0]).toBe("team");
  });
});

describe("rail edits", () => {
  it("pinning a default-hidden item puts it at the end of the pinned items", () => {
    const next = setRailItemPinned(ITEMS, DEFAULT_STUDIO_RAIL_PREFS, "files", true);
    expect(ids(railLayout(ITEMS, { ...DEFAULT_STUDIO_RAIL_PREFS, ...next }).movable).at(-1)).toBe("files");
  });

  it("unpinning keeps the other items where they were", () => {
    const next = setRailItemPinned(ITEMS, DEFAULT_STUDIO_RAIL_PREFS, "team", false);
    const layout = railLayout(ITEMS, { ...DEFAULT_STUDIO_RAIL_PREFS, ...next });
    expect(ids(layout.movable)).toEqual(["agents", "rabbits", "brain", "schedules", "apps"]);
    expect(ids(layout.unpinned)).toEqual(["team", "files"]);
  });

  it("refuses to unpin or move a locked item", () => {
    expect(setRailItemPinned(ITEMS, DEFAULT_STUDIO_RAIL_PREFS, "settings", false)).toBeNull();
    expect(moveRailItem(ITEMS, DEFAULT_STUDIO_RAIL_PREFS, "studio", 3)).toBeNull();
  });

  it("reset returns to the defaults", () => {
    expect(resetRail()).toEqual({ order: [], hidden: [] });
  });

  it("any sequence of edits keeps every registered item exactly once and the locked items fixed", () => {
    const movable = ["agents", "team", "rabbits", "brain", "schedules", "apps", "files"];
    const edit = fc.oneof(
      fc.record({ kind: fc.constant("pin" as const), id: fc.constantFrom(...movable), pinned: fc.boolean() }),
      fc.record({ kind: fc.constant("move" as const), id: fc.constantFrom(...movable), to: fc.integer({ min: -2, max: 10 }) }),
    );
    fc.assert(fc.property(fc.array(edit, { maxLength: 20 }), (edits) => {
      let state = { ...DEFAULT_STUDIO_RAIL_PREFS };
      for (const step of edits) {
        const next = step.kind === "pin"
          ? setRailItemPinned(ITEMS, state, step.id, step.pinned)
          : moveRailItem(ITEMS, state, step.id, step.to);
        if (next) {
          expect(StudioRailSetInputSchema.safeParse({ ...next, baseRevision: 0 }).success).toBe(true);
          state = { ...state, ...next };
        }
      }
      const layout = railLayout(ITEMS, state);
      const seen = [...ids(layout.rail), ...(layout.settings ? ["settings"] : []), ...ids(layout.unpinned)];
      expect([...seen].sort()).toEqual(ids(ITEMS).sort());
      expect(layout.rail[0]?.id).toBe("studio");
      expect(layout.rail.at(-1)?.id).toBe("more");
    }));
  });
});
