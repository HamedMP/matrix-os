import { describe, expect, it } from "vitest";
import { applyNames, cleanName } from "@/features/computers/labels";
import type { StudioComputer } from "@/platform/computers";
import { healthChecks } from "./computer-health";

// A computer's page says plainly which part answers and which doesn't.
describe("healthChecks", () => {
  it("shows three checking rows before the probe returns", () => {
    expect(healthChecks(null).map((row) => row.state)).toEqual(["running", "running", "running"]);
  });

  it("reads a healthy computer", () => {
    const rows = healthChecks({ info: { version: "0.9.0", updateChannel: "stable", uptime: 7200, build: { sha: "f5aa099f8a0e" } }, infoMs: 42, terminals: { workspaces: 1, tabs: 17 } });
    expect(rows.map((row) => [row.id, row.state, row.detail])).toEqual([
      ["reachable", "ok", "Answered in 42 ms · up 2h"],
      ["version", "ok", "0.9.0 · stable · f5aa099"],
      ["terminals", "ok", "17 tabs in 1 project"],
    ]);
  });

  it("fails each part that did not answer", () => {
    const rows = healthChecks({ info: null, infoMs: null, terminals: null });
    expect(rows.every((row) => row.state === "failed")).toBe(true);
  });
});

// Rename: the name the person chose shows everywhere the computer does, and Reset brings the platform name back.
describe("computer names", () => {
  const base: StudioComputer = { slot: "primary", label: "Main Computer", kind: "cloud", health: "online", meta: "", identity: { emoji: "🐇", color: "violet" } };

  it("cleans control characters and long names", () => {
    expect(cleanName("  Build\u0007  box  ")).toBe("Build box");
    expect(cleanName("x".repeat(60))).toHaveLength(40);
  });

  it("applies a rename and restores the platform name", () => {
    const originals = new Map<string, string>();
    const renamed = applyNames([base], { "slot:primary": "Home" }, originals);
    expect(renamed[0]!.label).toBe("Home");
    expect(applyNames(renamed, {}, originals)[0]!.label).toBe("Main Computer");
    const same = [base];
    expect(applyNames(same, {}, new Map())).toBe(same);
  });
});
