import { describe, expect, it } from "vitest";
import type { TerminalFacts } from "./model";
import { sidebarOrder, stepFrom } from "./nav";

const facts = (key: string, computer: string, order: number, projectId?: string): TerminalFacts => ({
  key, computer, workspaceId: `tws_${key}`, tabId: `tt_${key}`, name: key, cwd: "", state: "live", order, ...(projectId ? { projectId } : {}),
});

// ⌘] / ⌘[ walk terminals the way the sidebar lists them, so the keys land where the eye expects.
describe("terminal order for ⌘] / ⌘[", () => {
  it("follows the inventory, a computer's own terminals before its projects, then tab order", () => {
    const all = Object.fromEntries([
      facts("p1", "primary", 0, "proj_a"), facts("m2", "primary", 2), facts("m1", "primary", 1), facts("l1", "laptop", 0),
    ].map((entry) => [entry.key, entry]));
    expect(sidebarOrder(all, ["laptop", "primary"]).map((entry) => entry.key)).toEqual(["l1", "m1", "m2", "p1"]);
  });

  it("wraps at both ends and starts at the first or last from nowhere", () => {
    expect(stepFrom(["a", "b", "c"], "c", 1)).toBe("a");
    expect(stepFrom(["a", "b", "c"], "a", -1)).toBe("c");
    expect(stepFrom(["a", "b", "c"], null, 1)).toBe("a");
    expect(stepFrom(["a", "b", "c"], "zz", -1)).toBe("c");
    expect(stepFrom([], null, 1)).toBeNull();
  });
});
