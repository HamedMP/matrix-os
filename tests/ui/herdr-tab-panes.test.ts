import { describe, expect, it } from "vitest";
import { balancedPaneTab, leaves, paneRects } from "../../packages/ui/src/terminal-pane-tree/index.js";
import { herdrTabTerminalIds } from "../../packages/ui/src/studio/model/herdr-tab-panes.js";
import type { SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model.js";

// Hamed 2026-12-13: a Herdr tab running several agents in panes opened as separate Matrix tabs. Opening any
// pane must bring the whole Herdr tab, laid out like Herdr's binary splits. Faults caught: siblings from another
// tab or session leaking in, a pane missing from the layout, and a lone pane getting a layout.

let next = 0;
const id = () => `n${++next}`;

describe("balancedPaneTab", () => {
  it("lays out panes as Herdr-style halves and focuses the requested pane", () => {
    const tab = balancedPaneTab(["a", "b", "c", "d"], id, "c")!;
    expect(leaves(tab.root).map((leaf) => leaf.terminal)).toEqual(["a", "b", "c", "d"]);
    const focused = leaves(tab.root).find((leaf) => leaf.id === tab.focus)!;
    expect(focused.terminal).toBe("c");
    const rects = [...paneRects(tab.root).values()];
    expect(rects.every((rect) => rect.width === 0.5 && rect.height === 0.5)).toBe(true);
  });

  it("puts two panes side by side and three as one left, two stacked right", () => {
    expect(balancedPaneTab(["a", "b"], id)!.root).toMatchObject({ type: "split", axis: "row", ratio: 0.5 });
    const three = balancedPaneTab(["a", "b", "c"], id)!.root;
    expect(three).toMatchObject({ type: "split", axis: "row", first: { type: "leaf", terminal: "a" }, second: { type: "split", axis: "column" } });
  });

  it("returns null for no panes and never exceeds the pane cap", () => {
    expect(balancedPaneTab([], id)).toBeNull();
    const many = balancedPaneTab(Array.from({ length: 40 }, (_, index) => `t${index}`), id)!;
    expect(leaves(many.root)).toHaveLength(16);
  });
});

describe("herdrTabTerminalIds", () => {
  const sources = {
    now: 0,
    computers: [{
      id: "ssh:ci", label: "ci", kind: "ssh", connection: "connected", projects: [], terminals: [
        { id: "ci/t1", title: "orchestrator", herdrSession: "s1", herdrTabId: "tabA", status: "working" },
        { id: "ci/t2", title: "worker", herdrSession: "s1", herdrTabId: "tabA", status: "idle" },
        { id: "ci/t3", title: "other tab", herdrSession: "s1", herdrTabId: "tabB", status: "idle" },
        { id: "ci/t4", title: "other session", herdrSession: "s2", herdrTabId: "tabA", status: "idle" },
        { id: "ci/t5", title: "plain", status: "idle" },
      ],
    }],
  } as unknown as SidebarSources;

  it("lists every pane of the same Herdr tab in the same session, in source order", () => {
    expect(herdrTabTerminalIds(sources, "ssh:ci", "ci/t2")).toEqual(["ci/t1", "ci/t2"]);
  });

  it("returns only the pane itself when it isn't part of a multi-pane Herdr tab", () => {
    expect(herdrTabTerminalIds(sources, "ssh:ci", "ci/t3")).toEqual(["ci/t3"]);
    expect(herdrTabTerminalIds(sources, "ssh:ci", "ci/t5")).toEqual(["ci/t5"]);
    expect(herdrTabTerminalIds(sources, "elsewhere", "ci/t1")).toEqual(["ci/t1"]);
  });
});
