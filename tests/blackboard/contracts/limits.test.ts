// Spec 2797 → View spec → limits. Fault caught: an oversized or too-deep view
// reaching storage, where it could exhaust the renderer or the gateway.
import { describe, expect, it } from "vitest";
import {
  BLACKBOARD_LIMITS,
  checkViewStructure,
  parseView,
  ViewSchema,
  type BlackboardView,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import { moneyView } from "../fixtures/money-view.js";

const KNOWN = new Set(["layout.grid", "layout.stack", "stat.trend", "chart.donut", "table", "text"]);

function rules(view: BlackboardView): string[] {
  return checkViewStructure(view, { knownTypes: KNOWN }).map((issue) => issue.rule);
}

function flatView(nodeCount: number): BlackboardView {
  const children: ViewNode[] = Array.from({ length: nodeCount - 1 }, (_, index) => ({
    id: `n_t${index}`,
    type: "text",
    props: { text: "a" },
  }));
  return { ...moneyView(), root: { id: "n_root", type: "layout.stack", children } };
}

function deepView(depth: number): BlackboardView {
  let node: ViewNode = { id: `n_d${depth}`, type: "text", props: { text: "a" } };
  for (let level = depth - 1; level >= 1; level -= 1) {
    node = { id: `n_d${level}`, type: "layout.stack", children: [node] };
  }
  return { ...moneyView(), root: node };
}

describe("blackboard view limits", () => {
  it("accepts the Money example from the spec", () => {
    const parsed = ViewSchema.parse(moneyView());
    expect(checkViewStructure(parsed, { knownTypes: KNOWN })).toEqual([]);
  });

  it("accepts exactly the node limit and refuses one more", () => {
    expect(rules(flatView(BLACKBOARD_LIMITS.maxNodes))).not.toContain("max-nodes");
    expect(rules(flatView(BLACKBOARD_LIMITS.maxNodes + 1))).toContain("max-nodes");
  });

  it("accepts exactly the depth limit and refuses one more", () => {
    expect(rules(deepView(BLACKBOARD_LIMITS.maxDepth))).not.toContain("max-depth");
    expect(rules(deepView(BLACKBOARD_LIMITS.maxDepth + 1))).toContain("max-depth");
  });

  it("refuses more sources than the limit at the schema boundary", () => {
    const sources = Object.fromEntries(
      Array.from({ length: BLACKBOARD_LIMITS.maxSources + 1 }, (_, index) => [
        `s${index}`,
        { op: "apps.list", input: {} },
      ]),
    );
    expect(ViewSchema.safeParse({ ...moneyView(), sources }).success).toBe(false);
  });

  it("refuses a view one byte over the size limit", () => {
    const empty: BlackboardView = { ...moneyView(), state: { pad: "" } };
    const base = JSON.stringify(empty).length;
    const atLimit: BlackboardView = { ...empty, state: { pad: "x".repeat(BLACKBOARD_LIMITS.maxViewBytes - base) } };
    const overLimit: BlackboardView = { ...empty, state: { pad: "x".repeat(BLACKBOARD_LIMITS.maxViewBytes - base + 1) } };
    expect(rules(atLimit)).not.toContain("max-bytes");
    expect(rules(overLimit)).toContain("max-bytes");
  });

  it("refuses a transform limit above the row cap", () => {
    const view = moneyView();
    const sources = {
      ...view.sources,
      top: { from: "spend", transform: [{ limit: BLACKBOARD_LIMITS.maxTransformRows + 1 }] },
    };
    expect(ViewSchema.safeParse({ ...view, sources }).success).toBe(false);
  });

  it("refuses duplicate node ids, because selection and patches point at them", () => {
    const view = flatView(3);
    view.root.children![1] = { ...view.root.children![1]!, id: view.root.children![0]!.id };
    expect(rules(view)).toContain("duplicate-node-id");
  });

  it("refuses a hostile deeply nested view before the recursive schema runs", () => {
    let node: Record<string, unknown> = { id: "n_leaf", type: "text" };
    for (let level = 0; level < 20_000; level += 1) node = { id: "n_x", type: "layout.stack", children: [node] };
    const result = parseView({ ...moneyView(), root: node });
    expect(result.ok).toBe(false);
  });

  it("parses the Money example through the untrusted entry point", () => {
    expect(parseView(moneyView(), { knownTypes: KNOWN }).ok).toBe(true);
  });
});
