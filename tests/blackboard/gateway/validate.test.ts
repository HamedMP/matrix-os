// Spec 2797 → Design rules the validator enforces. Faults caught: a generated
// view that invents figures, ignores the block catalog, or breaks a taste rule
// without the owner asking; and an override that lets a hard rule through.
import { describe, expect, it } from "vitest";
import { createBlockCatalog, validateView } from "../../../packages/gateway/src/blackboard/validate.js";
import { moneyView } from "../fixtures/money-view.js";
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";

const catalog = createBlockCatalog();

function rules(view: BlackboardView, options: { author?: "owner" | "kernel"; ownerText?: string } = {}) {
  return validateView(view, { catalog, author: options.author ?? "kernel", ownerText: options.ownerText }).map((issue) => issue.rule);
}

function withChildren(children: ViewNode[], kind: BlackboardView["kind"] = "app"): BlackboardView {
  return { ...moneyView(), kind, root: { id: "n_root", type: "layout.stack", children } };
}

const text = (id: string, label = "Plain words"): ViewNode => ({ id, type: "text", props: { text: label } });

describe("blackboard validator", () => {
  it("accepts the Money example", () => {
    expect(rules(moneyView())).toEqual([]);
  });

  describe("hard rules", () => {
    it("refuses an unknown block type", () => {
      expect(rules(withChildren([{ id: "n_x", type: "chart.nope" }]))).toContain("unknown-type");
    });

    it("refuses children outside a block's limits", () => {
      expect(rules(withChildren([{ id: "n_split", type: "layout.split", children: [text("n_a")] }]))).toContain("children");
      expect(rules(withChildren([{ id: "n_stat", type: "stat", children: [text("n_a")] }]))).toContain("children");
    });

    it("refuses a binding to a prop the block does not have, or a broken expression", () => {
      expect(rules(withChildren([{ id: "n_s", type: "stat", bind: { colour: "spend | count" } }]))).toContain("unknown-binding");
      expect(rules(withChildren([{ id: "n_s", type: "stat", bind: { value: "spend |" } }]))).toContain("expression");
    });

    it("refuses props the block's schema rejects", () => {
      expect(rules(withChildren([{ id: "n_s", type: "layout.grid", props: { columns: 40 } }]))).toContain("props");
    });

    it("refuses props a block does not have, naming them and the ones it has", () => {
      // A setting the block ignores would save, and the turn would claim a change nobody sees.
      const issues = validateView(withChildren([{ id: "n_apps", type: "app.grid", props: { iconStyle: "minimal" }, bind: { apps: "spend" } }]), { catalog, author: "kernel" });
      const props = issues.find((issue) => issue.rule === "props");
      expect(props?.message).toContain("iconStyle");
      expect(props?.message).toContain("icons");
    });

    it("refuses figures the kernel typed into props, unless the owner typed them", () => {
      const view = withChildren([{ id: "n_s", type: "stat", props: { label: "Spent 1,280 this month" }, bind: { value: "spend | sum:amount" } }]);
      expect(rules(view)).toContain("numbers-from-data");
      expect(rules(view, { ownerText: "show what I spent, about 1,280 this month" })).not.toContain("numbers-from-data");
      expect(rules(view, { author: "owner" })).not.toContain("numbers-from-data");
    });

    it("does not treat format pipes as figures", () => {
      expect(rules(withChildren([{ id: "n_s", type: "stat", props: { label: "Average", format: "number:1" }, bind: { value: "spend | avg:amount" } }]))).not.toContain("numbers-from-data");
    });

    it("cannot be overridden", () => {
      const node: ViewNode = { id: "n_s", type: "stat", props: { label: "Spent 9" }, override: [{ rule: "copy", turnId: "turn_01JF9M4TAA" }] };
      expect(rules(withChildren([node]))).toContain("numbers-from-data");
    });
  });

  describe("taste rules", () => {
    it("allows one hero, and a second only when the owner asked", () => {
      const hero = (id: string, override = false): ViewNode => ({ ...text(id), emphasis: "hero", ...(override ? { override: [{ rule: "one-hero", turnId: "turn_01JF9M4TAA" }] } : {}) });
      expect(rules(withChildren([hero("n_a"), hero("n_b")]))).toContain("one-hero");
      expect(rules(withChildren([hero("n_a"), hero("n_b", true)]))).not.toContain("one-hero");
    });

    it("keeps a home view to 7 top-level blocks and any view without tabs to 12 blocks", () => {
      const eight = Array.from({ length: 8 }, (_, index) => text(`n_t${index}`));
      expect(rules(withChildren(eight, "os"))).toContain("restraint");
      expect(rules(withChildren(eight, "app"))).not.toContain("restraint");
      const thirteen = Array.from({ length: 13 }, (_, index) => text(`n_t${index}`));
      expect(rules(withChildren(thirteen, "app"))).toContain("restraint");
    });

    it("requires full grid rows and no block below its minimum span", () => {
      const grid = (spans: number[]): BlackboardView => ({
        ...moneyView(),
        root: { id: "n_root", type: "layout.grid", props: { columns: 12 }, children: spans.map((span, index) => ({ ...text(`n_g${index}`), layout: { span } })) },
      });
      expect(rules(grid([6, 6, 12]))).not.toContain("grid-integrity");
      expect(rules(grid([4, 4, 12]))).toContain("grid-integrity");
      const narrowTable: BlackboardView = { ...moneyView(), root: { id: "n_root", type: "layout.grid", props: { columns: 12 }, children: [{ id: "n_t", type: "table", layout: { span: 2 } }, { ...text("n_x"), layout: { span: 10 } }] } };
      expect(rules(narrowTable)).toContain("grid-integrity");
    });

    it("keeps labels short, in sentence case, and free of filler", () => {
      expect(rules(withChildren([{ id: "n_s", type: "stat", props: { label: "This label is far too long to read at a glance" } }]))).toContain("copy");
      expect(rules(withChildren([{ id: "n_s", type: "stat", props: { label: "spent" } }]))).toContain("copy");
      expect(rules(withChildren([{ id: "n_p", type: "layout.page", props: { title: "Welcome to Money" } }]))).toContain("copy");
    });
  });
});
