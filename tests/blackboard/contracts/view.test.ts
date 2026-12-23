// Spec 2797 → Field rules, Protected core, Design rules. Faults caught: a view
// that draws a host-owned surface, a stray type reaching the renderer, an
// override that bends a hard rule, and a db source outside the view's apps.
import { describe, expect, it } from "vitest";
import {
  checkViewStructure,
  ensureViewApp,
  NodeIdSchema,
  SpaceSchema,
  ViewSchema,
  type BlackboardView,
} from "@matrix-os/contracts/blackboard";
import { moneyView } from "../fixtures/money-view.js";

const KNOWN = new Set(["layout.grid", "stat.trend", "chart.donut", "table", "text"]);

function withChild(view: BlackboardView, child: Record<string, unknown>): unknown {
  return { ...view, root: { ...view.root, children: [...(view.root.children ?? []), child] } };
}

describe("node ids", () => {
  it("accepts n_ slugs and refuses anything else", () => {
    expect(NodeIdSchema.safeParse("n_total").success).toBe(true);
    expect(NodeIdSchema.safeParse("total").success).toBe(false);
    expect(NodeIdSchema.safeParse("n_Total").success).toBe(false);
    expect(NodeIdSchema.safeParse(`n_${"a".repeat(60)}`).success).toBe(false);
  });
});

describe("block types", () => {
  it("refuses a type the registry does not know", () => {
    const view = ViewSchema.parse(withChild(moneyView(), { id: "n_x", type: "chart.unknown" }));
    expect(checkViewStructure(view, { knownTypes: KNOWN }).map((issue) => issue.rule)).toContain("unknown-type");
  });

  it("accepts owner-made block types", () => {
    const view = ViewSchema.parse(withChild(moneyView(), { id: "n_clock", type: "owner.radial-clock" }));
    expect(checkViewStructure(view, { knownTypes: KNOWN })).toEqual([]);
  });

  it("refuses host-owned types: no view may draw the composer or a trust prompt", () => {
    for (const type of ["composer", "host.composer", "trust.approval", "host.permission"]) {
      expect(ViewSchema.safeParse(withChild(moneyView(), { id: "n_x", type })).success).toBe(false);
    }
  });
});

describe("taste overrides", () => {
  it("accepts an override that names a taste rule and the turn", () => {
    const view = withChild(moneyView(), {
      id: "n_pale",
      type: "text",
      props: { text: "Pale" },
      override: [{ rule: "contrast", turnId: "turn_01JF9M4T" }],
    });
    expect(ViewSchema.safeParse(view).success).toBe(true);
  });

  it("refuses an override of a hard rule", () => {
    for (const rule of ["no-fake-data", "max-nodes", "binding-shape", "scopes"]) {
      const view = withChild(moneyView(), {
        id: "n_x",
        type: "text",
        override: [{ rule, turnId: "turn_01JF9M4T" }],
      });
      expect(ViewSchema.safeParse(view).success).toBe(false);
    }
  });
});

describe("app tables a view may read", () => {
  it("refuses a db source for an app missing from the view's apps list", () => {
    const view = moneyView();
    view.sources.tasks = { op: "db.find", input: { app: "tasks", table: "items" } };
    const issues = checkViewStructure(ViewSchema.parse(view), { knownTypes: KNOWN });
    expect(issues).toContainEqual(expect.objectContaining({ rule: "app-not-allowed", source: "tasks" }));
  });

  it("adds a composed app's own slug to its view", () => {
    const view = { ...moneyView(), apps: [] };
    expect(ensureViewApp(view, "money").apps).toEqual(["money"]);
    expect(ensureViewApp(ensureViewApp(view, "money"), "money").apps).toEqual(["money"]);
  });
});

describe("actions", () => {
  it("accepts App OS and host ops and refuses free-form op names", () => {
    const ok = withChild(moneyView(), { id: "n_b", type: "text", actions: { press: { op: "state.set", input: { month: "2026-11" } } } });
    expect(ViewSchema.safeParse(ok).success).toBe(true);
    const bad = withChild(moneyView(), { id: "n_b", type: "text", actions: { press: { op: "fetch('x')" } } });
    expect(ViewSchema.safeParse(bad).success).toBe(false);
  });
});

describe("space", () => {
  it("accepts the spec example with a composer style", () => {
    const space = {
      home: "view_01JF8K2Q",
      views: ["view_01JF8K2Q", "view_01JF9M4T"],
      theme: { preset: "night", overrides: { accent: "#E8805C", radius: "soft", density: "calm" } },
      composer: {
        rest: "bottom",
        voice: "tap",
        model: "auto",
        style: { shape: "pill", size: "md", anchor: "bottom-center", orb: "ember" },
      },
    };
    expect(SpaceSchema.safeParse(space).success).toBe(true);
  });

  it("refuses a composer setting that would hide it", () => {
    const space = {
      home: "view_01JF8K2Q",
      views: ["view_01JF8K2Q"],
      theme: { preset: "night" },
      composer: { rest: "hidden", voice: "tap", model: "auto" },
    };
    expect(SpaceSchema.safeParse(space).success).toBe(false);
  });

  it("refuses a home view that is not in the view list", () => {
    const space = { home: "view_01JF8K2Q", views: ["view_01JF9M4T"], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } };
    expect(SpaceSchema.safeParse(space).success).toBe(false);
  });
});
