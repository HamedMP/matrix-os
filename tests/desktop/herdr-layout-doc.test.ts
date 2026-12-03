import { describe, expect, it } from "vitest";
import { parseHerdrDoc } from "@desktop/main/local-terminals/herdr-layout-doc";
import { HerdrLayoutSchema } from "@desktop/shared/herdr-layouts";

// Spec 2720: the `herdr-app` document is untrusted. One odd tab turns read-only
// on its own; an odd document is never shown as if it were whole.

const id = (prefix: "sp" | "t" | "p" | "s", n: number) => `${prefix}${n.toString(16).padStart(32, "0")}`;
type Raw = Record<string, unknown>;
const block = (n: number, terminal = `t${n}`, extra: Raw = {}): Raw => ({ type: "block", id: id("p", n), content: { terminal }, ...extra });
const tab = (n: number, children: unknown[], extra: Raw = {}): Raw => ({
  id: id("t", n), name: `tab ${n}`, root: { type: "row", id: id("t", n), children }, ...extra,
});
const space = (n: number, tabs: unknown[], extra: Raw = {}): Raw => ({ folder: "", id: id("sp", n), name: `space ${n}`, tabs, ...extra });
const doc = (...tabs: unknown[]) => ({ spaces: [space(1, tabs)] });
/** A pane inside containers, `depth` nodes from the tab's root to the pane. */
function nested(depth: number): Raw {
  let node = block(1);
  for (let n = 1; n <= depth - 2; n += 1) node = { type: n % 2 ? "column" : "row", id: id("s", n), children: [node] };
  return tab(1, [node]);
}
const tabsOf = (raw: unknown) => parseHerdrDoc("vps", raw).spaces.flatMap((entry) => entry.tabs);
const UNSUPPORTED = { state: "unsupported", spaces: [] };

// The shape check 0 recorded, with ids replaced.
const CHECK0 = {
  spaces: [space(1, [tab(1, [
    { type: "column", id: id("s", 1), size: { weight: 0.5 }, children: [block(1), block(3)] },
    block(2, "t2", { size: { weight: 0.25 } }),
    block(4, "t4", { size: { weight: 0.25 } }),
  ], { name: "from-herdr" })], { name: "check0" })],
};

describe("a readable document", () => {
  it("keeps the tree, prefixes terminals with the machine and fills in missing weights", () => {
    const parsed = parseHerdrDoc("vps", CHECK0);
    expect(parsed).toEqual({
      state: "ready",
      spaces: [{
        id: id("sp", 1), name: "check0",
        tabs: [{
          id: id("t", 1), name: "from-herdr", readOnly: false,
          terminals: ["vps/t1", "vps/t3", "vps/t2", "vps/t4"],
          root: {
            type: "row", id: id("t", 1), weight: 1,
            children: [
              {
                type: "column", id: id("s", 1), weight: 0.5,
                children: [
                  { type: "pane", id: id("p", 1), terminal: "vps/t1", weight: 1 },
                  { type: "pane", id: id("p", 3), terminal: "vps/t3", weight: 1 },
                ],
              },
              { type: "pane", id: id("p", 2), terminal: "vps/t2", weight: 0.25 },
              { type: "pane", id: id("p", 4), terminal: "vps/t4", weight: 0.25 },
            ],
          },
        }],
      }],
    });
    expect(HerdrLayoutSchema.safeParse({ machine: "vps", version: 3, ...parsed }).success).toBe(true);
  });

  it("accepts unknown extra fields everywhere", () => {
    const raw = { x_probe: 1, spaces: [space(1, [tab(1, [block(1, "t1", { x_probe: 1 })], { x_probe: 1 })], { x_probe: 1 })] };
    const parsed = parseHerdrDoc("vps", raw);
    expect(parsed.state).toBe("ready");
    expect(parsed.spaces[0]!.tabs[0]).toEqual({
      id: id("t", 1), name: "tab 1", readOnly: false, terminals: ["vps/t1"],
      root: { type: "row", id: id("t", 1), weight: 1, children: [{ type: "pane", id: id("p", 1), terminal: "vps/t1", weight: 1 }] },
    });
  });

  it("accepts documents without spaces and spaces without tabs", () => {
    expect(parseHerdrDoc("vps", { spaces: [] })).toEqual({ state: "ready", spaces: [] });
    expect(parseHerdrDoc("vps", doc())).toEqual({ state: "ready", spaces: [{ id: id("sp", 1), name: "space 1", tabs: [] }] });
  });

  it("strips control and bidirectional characters from names and cuts them to 64", () => {
    const name = `\u001b\u202e\u2066${"a".repeat(100)}`;
    const parsed = parseHerdrDoc("vps", { spaces: [space(1, [tab(1, [block(1)], { name })], { name })] });
    expect(parsed.spaces[0]!.name).toBe("a".repeat(64));
    expect(parsed.spaces[0]!.tabs[0]!.name).toBe("a".repeat(64));
  });

  it("accepts the limits themselves", () => {
    const sixteen = Array.from({ length: 16 }, (_, n) => block(n + 1));
    expect(tabsOf(doc(tab(1, sixteen)))[0]).toMatchObject({ readOnly: false, terminals: { length: 16 } });
    const deepest = parseHerdrDoc("vps", doc(nested(16)));
    expect(deepest.spaces[0]!.tabs[0]).toMatchObject({ readOnly: false, terminals: ["vps/t1"] });
    expect(HerdrLayoutSchema.safeParse({ machine: "vps", version: 0, ...deepest }).success).toBe(true);
    const spaces = Array.from({ length: 64 }, (_, s) => space(s + 1, Array.from({ length: 4 }, (_, t) => {
      const n = s * 4 + t + 1;
      return tab(n, [block(n)]);
    })));
    const full = parseHerdrDoc("vps", { spaces });
    expect(full.state).toBe("ready");
    expect(full.spaces).toHaveLength(64);
    expect(full.spaces.flatMap((entry) => entry.tabs).filter((entry) => !entry.readOnly)).toHaveLength(256);
  });
});

describe("a tab it cannot read", () => {
  const good = tab(99, [block(99)]);
  const weight = (value: unknown) => tab(1, [block(1), block(2, "t2", { size: { weight: value } })]);
  const both = ["vps/t1", "vps/t2"];
  const cases: Array<[string, Raw, string[]]> = [
    ["node type stack", tab(1, [block(1), { type: "stack", id: id("s", 1), children: [block(2)] }]), both],
    ["a pixel size", tab(1, [block(1), block(2, "t2", { size: { px: 100 } })]), both],
    ["a pixel size beside a weight", tab(1, [block(1), block(2, "t2", { size: { weight: 1, px: 100 } })]), both],
    ["a container with a pixel size beside a weight", tab(1, [block(1), { type: "column", id: id("s", 1), size: { weight: 1, px: 100 }, children: [block(2)] }]), both],
    ["a weight of 0", weight(0), both],
    ["a negative weight", weight(-1), both],
    ["a weight over 1,000,000", weight(1_000_001), both],
    ["a weight that is not a number", weight("1"), both],
    ["a terminal on another machine", tab(1, [block(1), block(2, "other/t1")]), ["vps/t1"]],
    ["a terminal with its own machine's prefix", tab(1, [block(1), block(2, "vps/t2")]), ["vps/t1"]],
    ["mod content", tab(1, [block(1), block(2, "t2", { content: { mod: "x" } })]), ["vps/t1"]],
    ["the same terminal twice", tab(1, [block(1), block(2, "t1")]), ["vps/t1"]],
    ["17 panes", tab(1, Array.from({ length: 17 }, (_, n) => block(n + 1))), Array.from({ length: 17 }, (_, n) => `vps/t${n + 1}`)],
    ["17 panes in two columns", tab(1, [8, 9].map((count, column) => ({
      type: "column", id: id("s", column + 1), children: Array.from({ length: count }, (_, n) => block(column * 8 + n + 1)),
    }))), Array.from({ length: 17 }, (_, n) => `vps/t${n + 1}`)],
    ["depth 17", nested(17), ["vps/t1"]],
    ["a container without children", tab(1, [block(1), { type: "column", id: id("s", 1), children: [] }]), ["vps/t1"]],
    ["a child that is not a node", tab(1, [block(1), null]), ["vps/t1"]],
    ["a malformed node id", tab(1, [block(1, "t1", { id: "p1" })]), ["vps/t1"]],
    ["a pane that also has children", tab(1, [block(1, "t1", { children: [block(2)] })]), both],
    ["a root without the tab's id", tab(1, [], { root: { type: "row", id: id("s", 7), children: [block(1)] } }), ["vps/t1"]],
    ["a root that is a single pane", tab(1, [], { root: block(1) }), ["vps/t1"]],
    ["no root", { id: id("t", 1), name: "tab 1" }, []],
  ];
  it.each(cases)("makes only that tab read-only: %s", (_label, odd, terminals) => {
    const parsed = parseHerdrDoc("vps", doc(odd, good));
    expect(parsed.state).toBe("ready");
    expect(parsed.spaces[0]!.tabs[0]).toEqual({ id: id("t", 1), name: "tab 1", readOnly: true, root: null, terminals });
    expect(parsed.spaces[0]!.tabs[1]).toMatchObject({ id: id("t", 99), readOnly: false, terminals: ["vps/t99"] });
    expect(HerdrLayoutSchema.safeParse({ machine: "vps", version: 0, ...parsed }).success).toBe(true);
  });

  it("makes a tab without a readable name read-only", () => {
    expect(tabsOf(doc(tab(1, [block(1)], { name: 7 })))).toEqual([{ id: id("t", 1), name: "", readOnly: true, root: null, terminals: ["vps/t1"] }]);
  });

  it("makes both tabs read-only when they hold the same terminal", () => {
    const tabs = tabsOf({ spaces: [space(1, [tab(1, [block(1)]), good]), space(2, [tab(2, [block(2, "t1")])])] });
    expect(tabs.map((entry) => [entry.id, entry.readOnly, entry.root === null, entry.terminals])).toEqual([
      [id("t", 1), true, true, ["vps/t1"]],
      [id("t", 99), false, false, ["vps/t99"]],
      [id("t", 2), true, true, ["vps/t1"]],
    ]);
  });
});

describe("a document it cannot read", () => {
  it("tells a missing document from an unknown one", () => {
    expect(parseHerdrDoc("vps", null)).toEqual({ state: "none", spaces: [] });
    for (const raw of [undefined, {}, [], "spaces", { spaces: {} }, { spaces: [null] }]) expect(parseHerdrDoc("vps", raw)).toEqual(UNSUPPORTED);
    expect(parseHerdrDoc("vps", { spaces: [space(1, [], { id: "sp1" })] })).toEqual(UNSUPPORTED);
    expect(parseHerdrDoc("vps", doc(tab(1, [block(1)], { id: "t1" })))).toEqual(UNSUPPORTED);
  });

  it("measures 1 MiB in UTF-8 bytes of the JSON text", () => {
    const sized = (pad: string) => ({ ...CHECK0, pad });
    const room = 1024 * 1024 - Buffer.byteLength(JSON.stringify(sized("")));
    expect(parseHerdrDoc("vps", sized("a".repeat(room))).state).toBe("ready");
    expect(parseHerdrDoc("vps", sized("a".repeat(room + 1)))).toEqual(UNSUPPORTED);
    expect(parseHerdrDoc("vps", sized("é".repeat(Math.floor(room / 2) + 1)))).toEqual(UNSUPPORTED);
  });

  it("refuses 65 spaces, and 257 tabs across spaces", () => {
    expect(parseHerdrDoc("vps", { spaces: Array.from({ length: 65 }, (_, n) => space(n + 1, [])) })).toEqual(UNSUPPORTED);
    const tabs = Array.from({ length: 257 }, (_, n) => tab(n + 1, [block(n + 1)]));
    expect(parseHerdrDoc("vps", { spaces: [space(1, tabs.slice(0, 128)), space(2, tabs.slice(128))] })).toEqual(UNSUPPORTED);
  });

  it("refuses a repeated space, tab or node id, also inside a read-only tab", () => {
    const twice = [
      { spaces: [space(1, []), space(1, [])] },
      doc(tab(1, [block(1)]), tab(1, [block(2)])),
      doc(tab(1, [block(1), block(1, "t2")])),
      doc(tab(1, [block(1)]), tab(2, [block(1, "t2")])),
      doc(tab(1, [{ type: "column", id: id("t", 1), children: [block(1)] }])),
      doc(tab(1, [block(1)]), tab(2, [{ type: "stack", id: id("s", 1), children: [block(1, "t2")] }])),
    ];
    for (const raw of twice) expect(parseHerdrDoc("vps", raw)).toEqual(UNSUPPORTED);
  });

  it("refuses a tab that names more terminals than a core can list", () => {
    const panes = Array.from({ length: 1_001 }, (_, n) => ({ type: "block", content: { terminal: `t${n}` } }));
    expect(parseHerdrDoc("vps", doc(tab(1, panes)))).toEqual(UNSUPPORTED);
  });

  it("does not overflow the stack on extreme nesting", () => {
    const depth = 50_000;
    const raw: unknown = JSON.parse(`{"spaces":[{"id":"${id("sp", 1)}","name":"","tabs":[{"id":"${id("t", 1)}","name":"","root":${'{"children":['.repeat(depth)}${"]}".repeat(depth)}}]}]}`);
    expect(parseHerdrDoc("vps", raw)).toEqual(UNSUPPORTED);
  });
});

describe("the layout schema", () => {
  it("refuses unknown fields, malformed machine names and unsafe names", () => {
    const ready = { machine: "vps", version: 1, ...parseHerdrDoc("vps", CHECK0) };
    expect(HerdrLayoutSchema.safeParse(ready).success).toBe(true);
    expect(HerdrLayoutSchema.safeParse({ ...ready, raw: {} }).success).toBe(false);
    expect(HerdrLayoutSchema.safeParse({ ...ready, machine: "../vps" }).success).toBe(false);
    expect(HerdrLayoutSchema.safeParse({ ...ready, spaces: [{ ...ready.spaces[0], name: "a\u202eb" }] }).success).toBe(false);
  });
});
