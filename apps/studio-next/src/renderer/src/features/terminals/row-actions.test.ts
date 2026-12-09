import { describe, expect, it } from "vitest";
import { canReorder, reorderedIds, rowTarget } from "./row-actions";

const ws = `tws_${"a".repeat(32)}`;
const other = `tws_${"b".repeat(32)}`;
const tab = (n: number) => `tt_${String(n).repeat(32).slice(0, 32)}`;
const key = (workspace: string, n: number, computer = "primary") => `${computer}|${workspace}:${tab(n)}`;

// Sidebar rows name live terminals by facts key; the menu and drag act only on those.
describe("terminal sidebar rows", () => {
  it("reads the terminal a row names and ignores other rows", () => {
    expect(rowTarget(key(ws, 1))).toEqual({ computer: "primary", workspaceId: ws, tabId: tab(1) });
    expect(rowTarget("chat:123")).toBeNull();
    expect(rowTarget(`primary|${ws}:not-a-tab`)).toBeNull();
  });

  it("lets a terminal move only among the terminals of its own workspace", () => {
    expect(canReorder(key(ws, 1), key(ws, 2))).toBe(true);
    expect(canReorder(key(ws, 1), key(ws, 1))).toBe(false);
    expect(canReorder(key(ws, 1), key(other, 2))).toBe(false);
    expect(canReorder(key(ws, 1), key(ws, 2, "laptop"))).toBe(false);
    expect(canReorder(key(ws, 1), "chat:1")).toBe(false);
  });

  it("drops a terminal where it lands: before the row when moving up, after it when moving down", () => {
    expect(reorderedIds(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(reorderedIds(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(reorderedIds(["a", "b"], "z", "a")).toEqual(["a", "b"]);
  });
});
