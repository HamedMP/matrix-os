// Spec 2797 → Component registry → Contract. Fault caught: a block the kernel
// cannot plan with (bad manifest, example that would not validate, unknown
// child types), or a registry that disagrees with the contracts' structure check.
import { describe, expect, it } from "vitest";
import { BlockTypeSchema, checkViewStructure, parseView, ViewNodeSchema } from "@matrix-os/contracts/blackboard";
import { BUILT_IN_BLOCKS, blockRegistry, knownBlockTypes } from "../../../packages/blocks/src/index";

const CORE_TYPES = [
  "layout.stack", "layout.grid", "layout.split", "layout.tabs", "layout.page",
  "stat", "stat.trend", "list", "table", "feed", "keyvalue", "empty", "skeleton", "text", "badge",
  "chart.line", "chart.area", "chart.bar", "chart.donut", "chart.rank", "chart.spark",
  "chat.message", "chat.thread", "chat.suggestions", "agent.card", "app.tile",
  "button", "chip", "input.text", "form",
];

/** Stack F layers add the rest of the catalog (spec 2797 plan → Stack F). */
const F1_TYPES = ["progress", "list.rich", "timeline", "calendar.week", "calendar.month", "board", "gallery", "note", "avatar.stack"];

const F2_TYPES = [
  "chart.stacked", "chart.funnel", "chart.heatmap", "chart.ring", "chart.bullet", "chart.scatter", "chart.number",
  "color", "stepper", "input.area", "search", "slider", "date",
];

const F3_TYPES = [
  "app.shelf", "app.grid", "nav.tabs", "nav.segmented", "nav.spaces", "command.palette", "toast", "notification.list",
  "terminal", "code", "diff", "files.tree", "worktree.list", "preview", "integration.card", "usage.meter",
  "agent.board", "agent.status", "bot.card", "routine.card",
];

/** The 23 Matrix 2.0 blocks plus the three layouts no other layer owns. */
const F4_TYPES = [
  "agent.tree", "agent.children", "pr.card", "links.panel", "run.graph", "run.log", "handoff.card",
  "computer.list", "computer.tabs", "page.tabs", "status.bar", "chat.command", "decision.gate",
  "store.hero", "store.categories", "app.card", "app.permissions", "integration.status", "version.history",
  "review.list", "org.apps", "role.badge", "install.status",
  "layout.orbit", "layout.rail", "layout.stage",
];

/** The layouts, app frames, Chats and Settings blocks stack D's views need. */
const F5_TYPES = [
  "layout.free", "layout.dock", "layout.window", "layout.sheet", "app.window", "app.live",
  "chat.header", "chat.tool", "chat.thinking", "chat.approval", "chat.ask", "chat.artifact", "chat.list", "nav.rail",
  "switch", "select", "checkbox", "radio",
];

/** Blocks added after the catalog layers, from what owners asked for. */
const LATER_TYPES = ["app.folder"];

const CATALOG_TYPES = [...CORE_TYPES, ...F1_TYPES, ...F2_TYPES, ...F3_TYPES, ...F4_TYPES, ...F5_TYPES, ...LATER_TYPES];

describe("built-in block manifests", () => {
  it("registers every catalog block once", () => {
    const types = BUILT_IN_BLOCKS.map((block) => block.manifest.type);
    expect([...types].sort()).toEqual([...CATALOG_TYPES].sort());
    expect(new Set(types).size).toBe(types.length);
  });

  it.each(BUILT_IN_BLOCKS.map((block) => [block.manifest.type, block] as const))("%s has a complete manifest", (_type, block) => {
    const { manifest } = block;
    expect(BlockTypeSchema.safeParse(manifest.type).success).toBe(true);
    expect(manifest.version).toBeGreaterThanOrEqual(1);
    expect(manifest.summary.length).toBeGreaterThan(10);
    expect(manifest.summary.length).toBeLessThanOrEqual(120);
    expect(manifest.use.length).toBeGreaterThan(0);
    expect(manifest.avoid.length).toBeGreaterThan(0);
    expect(manifest.empty.length).toBeGreaterThan(0);
    expect(manifest.a11y.role.length).toBeGreaterThan(0);
    expect(manifest.size.minSpan).toBeGreaterThanOrEqual(1);
    expect(manifest.size.idealSpan).toBeGreaterThanOrEqual(manifest.size.minSpan);
    expect(manifest.size.idealSpan).toBeLessThanOrEqual(12);
    expect(manifest.examples.length).toBeGreaterThanOrEqual(1);
    expect(manifest.examples.length).toBeLessThanOrEqual(3);
    for (const example of manifest.examples) {
      expect(ViewNodeSchema.safeParse(example.node).success, example.prompt).toBe(true);
      expect(example.node.type).toBe(manifest.type);
      expect(manifest.props.safeParse(example.node.props ?? {}).success, example.prompt).toBe(true);
      for (const key of Object.keys(example.node.bind ?? {})) expect(Object.keys(manifest.binds)).toContain(key);
    }
    for (const childType of manifest.children?.types ?? []) expect(CATALOG_TYPES).toContain(childType);
  });

  it("defaults every prop, so an empty props object is valid", () => {
    for (const { manifest } of BUILT_IN_BLOCKS) expect(manifest.props.safeParse({}).success, manifest.type).toBe(true);
  });

  it("feeds the contracts' unknown-type check", () => {
    const node = { id: "n_root", type: "layout.stack", children: [{ id: "n_a", type: "stat" }, { id: "n_b", type: "chart.nope" }] };
    const view = parseView({ id: "view_01JF9M4T", kind: "panel", name: "Test", root: node }, { knownTypes: knownBlockTypes() });
    expect(view.ok).toBe(false);
    const ok = { id: "view_01JF9M4T", kind: "panel" as const, name: "Test", sources: {}, root: { id: "n_root", type: "layout.stack", children: [{ id: "n_a", type: "stat" }] } };
    expect(checkViewStructure(ok, { knownTypes: knownBlockTypes() })).toEqual([]);
    expect(blockRegistry.get("stat")?.manifest.type).toBe("stat");
  });
});

describe("server-safe manifests", () => {
  it("are the same objects the rendered blocks use", async () => {
    const { BUILT_IN_MANIFESTS } = await import("../../../packages/blocks/src/manifests/index");
    expect(BUILT_IN_MANIFESTS).toEqual(BUILT_IN_BLOCKS.map((block) => block.manifest));
  });

  it("load under native Node without React, as the gateway loads them", async () => {
    const { execFileSync } = await import("node:child_process");
    const { resolve } = await import("node:path");
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
      const { BUILT_IN_MANIFESTS } = await import('@matrix-os/blocks/manifests');
      console.log(BUILT_IN_MANIFESTS.length);
    `], { cwd: resolve(import.meta.dirname, "../../../packages/blocks"), encoding: "utf8", timeout: 10_000 });
    expect(Number(output.trim())).toBe(BUILT_IN_BLOCKS.length);
  });
});
