import { describe, expect, it } from "vitest";
import { herdrPaneTab, herdrRows, herdrSpaceLabels, herdrTabOf } from "@desktop/renderer/src/features/terminal-window/herdr-pane-tabs";
import { HerdrLayoutSchema, type HerdrLayout, type HerdrNode, type HerdrSpace, type HerdrTab } from "@desktop/shared/herdr-layouts";
import { leaves, paneRects } from "@matrix-os/ui/terminal-pane-tree";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";

// Spec 2720: what Herdr stores on a machine, as the Terminal window draws it.

const id = (prefix: "sp" | "t" | "p" | "s", n: number) => `${prefix}${n.toString(16).padStart(32, "0")}`;
const TAB = id("t", 1);

const pane = (n: number, weight = 1, machine = "vps"): HerdrNode => ({ type: "pane", id: id("p", n), terminal: `${machine}/t${n}`, weight });
const box = (type: "row" | "column", boxId: string, children: HerdrNode[], weight = 1): HerdrNode => ({ type, id: boxId, weight, children });
const terminalsOf = (node: HerdrNode): string[] => (node.type === "pane" ? [node.terminal] : node.children.flatMap(terminalsOf));
const tab = (root: HerdrNode, tabId = TAB): HerdrTab => ({ id: tabId, name: "", readOnly: false, root, terminals: terminalsOf(root) });
const readOnlyTab = (tabId: string, terminals: string[]): HerdrTab => ({ id: tabId, name: "", readOnly: true, root: null, terminals });
const space = (n: number, name: string, tabs: HerdrTab[] = []): HerdrSpace => ({ id: id("sp", n), name, tabs });
/** Parsed, so no test uses a layout the window could never receive. */
const layout = (machine: string, spaces: HerdrSpace[], state: HerdrLayout["state"] = "ready"): HerdrLayout =>
  HerdrLayoutSchema.parse({ machine, state, version: 1, spaces });

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

describe("herdrPaneTab", () => {
  it("folds a container's children right, with each gap's share of what is left", () => {
    const root = box("row", TAB, [
      box("column", id("s", 1), [pane(1), pane(3)], 0.5), pane(2, 0.25), pane(4, 0.25),
    ]);
    expect(herdrPaneTab(deepFreeze(tab(root)))).toEqual({
      id: TAB,
      focus: id("p", 1),
      zoom: null,
      root: {
        type: "split", id: `${TAB}:0`, axis: "row", ratio: 0.5,
        first: {
          type: "split", id: `${id("s", 1)}:0`, axis: "column", ratio: 0.5,
          first: { type: "leaf", id: id("p", 1), terminal: "ssh:vps|vps/t1" },
          second: { type: "leaf", id: id("p", 3), terminal: "ssh:vps|vps/t3" },
        },
        second: {
          type: "split", id: `${TAB}:1`, axis: "row", ratio: 0.5,
          first: { type: "leaf", id: id("p", 2), terminal: "ssh:vps|vps/t2" },
          second: { type: "leaf", id: id("p", 4), terminal: "ssh:vps|vps/t4" },
        },
      },
    });
  });

  it("uses weights that do not add up to 1", () => {
    const root = herdrPaneTab(tab(box("column", TAB, [pane(1, 2), pane(2, 1), pane(3, 3)])))!.root;
    expect(root).toMatchObject({ axis: "column", ratio: 2 / 6, second: { axis: "column", ratio: 1 / 4 } });
  });

  it("makes one pane a single leaf", () => {
    const leaf = { type: "leaf", id: id("p", 7), terminal: "ssh:vps|vps/t7" };
    expect(herdrPaneTab(tab(box("row", TAB, [pane(7)])))).toEqual({ id: TAB, root: leaf, focus: id("p", 7), zoom: null });
    expect(herdrPaneTab(tab(pane(7)))).toEqual({ id: TAB, root: leaf, focus: id("p", 7), zoom: null });
  });

  it("keeps all 16 panes of one row, in order and each 1/16 wide", () => {
    const panes = Array.from({ length: 16 }, (_, index) => pane(index + 1));
    const { root } = herdrPaneTab(tab(box("row", TAB, panes)))!;
    expect(leaves(root).map((leaf) => leaf.id)).toEqual(panes.map((each) => each.id));
    const rects = paneRects(root);
    expect(rects.size).toBe(16);
    for (const rect of rects.values()) expect(rect.width).toBeCloseTo(1 / 16, 10);
  });

  it("draws panes at their stored sizes, however small their share of what is left", () => {
    const { root } = herdrPaneTab(tab(box("row", TAB, [pane(1, 0.05), pane(2, 0.45), pane(3, 0.5)])))!;
    const rects = paneRects(root);
    expect(rects.get(id("p", 1))!.width).toBeCloseTo(0.05, 10);
    expect(rects.get(id("p", 2))!.width).toBeCloseTo(0.45, 10);
    expect(rects.get(id("p", 3))!.width).toBeCloseTo(0.5, 10);
  });

  it("skips single-child containers at any depth, keeping the skipped one's weight in its parent", () => {
    const inner = box("row", id("s", 3), [pane(1, 50), pane(2, 50)], 70);
    const root = box("row", TAB, [
      box("column", id("s", 1), [
        box("row", id("s", 2), [inner], 9), // the only child of an only child
      ], 3),
      pane(3, 1),
    ]);
    expect(herdrPaneTab(tab(box("column", id("s", 9), [root])))!.root).toMatchObject({
      id: `${TAB}:0`, axis: "row", ratio: 0.75,
      first: { id: `${id("s", 3)}:0`, axis: "row", ratio: 0.5 },
      second: { type: "leaf", id: id("p", 3) },
    });
  });

  it("numbers a gap by its place in the Herdr container, also after a skipped child", () => {
    const root = herdrPaneTab(tab(box("row", TAB, [box("column", id("s", 1), [pane(1)]), pane(2), pane(3), pane(4)])))!.root;
    const splits: string[] = [];
    for (let node = root; node.type === "split"; node = node.second) splits.push(node.id);
    expect(splits).toEqual([`${TAB}:0`, `${TAB}:1`, `${TAB}:2`]);
  });

  it("gives null for a read-only tab", () => {
    expect(herdrPaneTab(readOnlyTab(TAB, ["vps/t1"]))).toBeNull();
  });
});

describe("herdrSpaceLabels", () => {
  const labels = (names: string[]) => {
    const spaces = names.map((name, index) => space(index + 1, name));
    const result = herdrSpaceLabels(deepFreeze(spaces));
    expect([...result.keys()]).toEqual(spaces.map((each) => each.id));
    return [...result.values()];
  };

  it("numbers repeated and unnamed spaces", () => {
    expect(labels(["api", "api", "", ""])).toEqual(["api", "api (2)", "Space 3", "Space 4"]);
    expect(labels(["api", "api", "api"])).toEqual(["api", "api (2)", "api (3)"]);
  });

  it("trims names, so blank is unnamed and padded names repeat", () => {
    expect(labels([" api ", "api", "   "])).toEqual(["api", "api (2)", "Space 3"]);
  });

  it("never gives a space another space's own name", () => {
    expect(labels(["api", "api", "api (2)"])).toEqual(["api", "api (3)", "api (2)"]);
    expect(labels(["", "Space 1"])).toEqual(["Space 1 (2)", "Space 1"]);
  });

  it("keeps generated labels apart from each other", () => {
    expect(labels(["api", "api", "api (2)", "api (2)"])).toEqual(["api", "api (3)", "api (2)", "api (2) (2)"]);
    expect(labels(["", "Space 1", "Space 1"])).toEqual(["Space 1 (2)", "Space 1", "Space 1 (3)"]);
  });
});

const row = (key: string, machineId: string, extra: Partial<TerminalSidebarRow> = {}): TerminalSidebarRow => ({
  key, name: key, machine: { id: machineId, name: machineId, remote: machineId !== "local" }, ...extra,
});
const sshRow = (machine: string, terminal: string, extra?: Partial<TerminalSidebarRow>) =>
  row(`ssh:${machine}|${machine}/${terminal}`, `ssh:${machine}`, extra);

describe("herdrRows", () => {
  it("sets the space of rows in a ready or offline layout, and leaves the others as they are", () => {
    const rows = deepFreeze([
      row("local|t1", "local"),
      sshRow("vps", "t2", { status: "working", detail: "bun" }),
      sshRow("vps", "t99"),
      sshRow("box", "t1"),
      row(`computer:main|tws_${"0".repeat(32)}:tt_${"0".repeat(32)}`, "computer:main", { space: "main" }),
    ]);
    const result = herdrRows(rows, deepFreeze([
      layout("vps", [space(1, "api", [tab(pane(1))]), space(2, "api", [tab(pane(2), id("t", 2))])]),
      layout("box", [space(1, "", [tab(pane(1, 1, "box"))])], "offline"),
    ]));
    expect(result.map((each) => each.space)).toEqual([undefined, "api (2)", undefined, "Space 1", "main"]);
    expect(result[1]).toEqual({ ...rows[1], space: "api (2)" });
    for (const index of [0, 2, 4]) expect(result[index]).toBe(rows[index]);
  });

  it("sets the space of a terminal in a read-only tab", () => {
    const layouts = [layout("vps", [space(1, "api", [readOnlyTab(TAB, ["vps/t5"])])])];
    expect(herdrRows([sshRow("vps", "t5")], layouts)[0]!.space).toBe("api");
  });

  it("ignores layouts that are neither ready nor offline", () => {
    const rows = [sshRow("vps", "t1")];
    for (const state of ["none", "unsupported"] as const) {
      expect(herdrRows(rows, [layout("vps", [space(1, "api", [tab(pane(1))])], state)])).toBe(rows);
    }
  });

  it("returns the same array, or the same row, when nothing changes", () => {
    const layouts = [layout("vps", [space(1, "api", [tab(box("row", TAB, [pane(1), pane(2)]))])])];
    const labelled = [sshRow("vps", "t1", { space: "api" }), row("local|t1", "local")];
    expect(herdrRows(labelled, layouts)).toBe(labelled);
    expect(herdrRows(labelled, [])).toBe(labelled);
    const mixed = [...labelled, sshRow("vps", "t2", { space: "old" })];
    const result = herdrRows(mixed, layouts);
    expect(result[0]).toBe(mixed[0]);
    expect(result[1]).toBe(mixed[1]);
    expect(result[2]).toEqual({ ...mixed[2], space: "api" });
  });
});

describe("herdrTabOf", () => {
  const api = space(1, "api", [tab(pane(1)), readOnlyTab(id("t", 2), ["vps/t5"])]);
  const web = space(1, "web", [tab(pane(1, 1, "box"))]);

  it("finds a row's tab on its own machine, read-only tabs too", () => {
    const layouts = deepFreeze([layout("vps", [api]), layout("box", [web], "offline")]);
    expect(herdrTabOf(layouts, "ssh:vps|vps/t1")).toEqual({ machine: "vps", space: api, tab: api.tabs[0] });
    expect(herdrTabOf(layouts, "ssh:vps|vps/t5")).toEqual({ machine: "vps", space: api, tab: api.tabs[1] });
    expect(herdrTabOf(layouts, "ssh:box|box/t1")).toEqual({ machine: "box", space: web, tab: web.tabs[0] });
  });

  it("gives null for a local, unknown or untabbed row, and for other layout states", () => {
    const layouts = [layout("vps", [api])];
    for (const key of ["local|t1", "ssh:vps|vps/t9", "ssh:box|box/t1"]) expect(herdrTabOf(layouts, key)).toBeNull();
    expect(herdrTabOf([layout("vps", [api], "none")], "ssh:vps|vps/t1")).toBeNull();
    expect(herdrTabOf([layout("vps", [api], "unsupported")], "ssh:vps|vps/t1")).toBeNull();
  });

  it("gives the same space as the sidebar when Herdr shows a terminal twice", () => {
    const layouts = [layout("vps", [space(1, "first", [tab(pane(1))]), space(2, "second", [tab(pane(1), id("t", 2))])])];
    expect(herdrTabOf(layouts, "ssh:vps|vps/t1")!.space.name).toBe("first");
    expect(herdrRows([sshRow("vps", "t1")], layouts)[0]!.space).toBe("first");
  });
});
