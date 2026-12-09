import { describe, expect, it } from "vitest";
import type { AgentStatus } from "@matrix-os/studio-ui";
import { filterRows, visibleRows } from "./filter";

const row = (status: AgentStatus, selected = false) => ({ status, selected });

describe("sidebar session filter", () => {
  it("keeps only rows with the chosen status, plus the open one", () => {
    const rows = [row("idle"), row("needs-you"), row("working"), row("idle", true)].map((entry) => ({ row: entry }));
    expect(filterRows(rows, "all")).toHaveLength(4);
    expect(filterRows(rows, "needs-you").map((entry) => entry.row)).toEqual([row("needs-you"), row("idle", true)]);
    expect(filterRows(rows, "working").map((entry) => entry.row)).toEqual([row("working"), row("idle", true)]);
  });
});

describe("Show more cap", () => {
  it("shows a long group's first rows and every later row that needs attention", () => {
    const rows = Array.from({ length: 155 }, () => row("idle"));
    rows[100] = row("needs-you");
    rows[120] = row("idle", true);
    const { shown, hidden } = visibleRows(rows, false);
    expect(shown).toHaveLength(10);
    expect(shown).toContain(rows[100]);
    expect(shown).toContain(rows[120]);
    expect(hidden).toBe(145);
  });

  it("never hides a single row behind 'Show 1 more', and shows all when expanded", () => {
    expect(visibleRows(Array.from({ length: 9 }, () => row("idle")), false).hidden).toBe(0);
    expect(visibleRows(Array.from({ length: 40 }, () => row("idle")), true)).toMatchObject({ hidden: 0 });
  });
});
