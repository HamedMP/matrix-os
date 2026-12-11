// Detects (composable UI, Hamed 14:0x): an agent patch that writes unknown keys, executable
// or oversized values, or past the caps; a patch on a stale revision accepted silently; a
// broken file replacing the last good config; and surfaces disagreeing on defaults.
import { describe, expect, it } from "vitest";
import {
  UI_CONFIG_SURFACES,
  applyUiConfigPatch,
  defaultUiConfig,
  parseUiConfigFile,
  UiConfigEventSchema,
} from "../../packages/contracts/src/studio/ui-config.js";

describe("ui-config schemas", () => {
  it("has a valid default for every surface, at revision 0", () => {
    expect(UI_CONFIG_SURFACES).toEqual(["sidebar", "rail", "tabs", "statusbar"]);
    for (const surface of UI_CONFIG_SURFACES) {
      expect(parseUiConfigFile(surface, defaultUiConfig(surface))).toEqual({ ok: true, config: defaultUiConfig(surface) });
      expect(defaultUiConfig(surface)).toMatchObject({ version: 1, revision: 0 });
    }
    expect(defaultUiConfig("sidebar")).toMatchObject({ groupBy: "workspace", thenBy: "none", idleShelfDays: 7, sections: [{ kind: "pinned" }, { kind: "live" }, { kind: "idle" }] });
    // Lenses (Figma 97.2): group by status; the earlier section ids still load.
    expect(applyUiConfigPatch("sidebar", defaultUiConfig("sidebar"), { baseRevision: 0, patch: { groupBy: "status", thenBy: "none", sections: [{ kind: "spaces" }] } }))
      .toMatchObject({ ok: true, config: { groupBy: "status", thenBy: "none" } });
    expect(applyUiConfigPatch("sidebar", defaultUiConfig("sidebar"), { baseRevision: 0, patch: { thenBy: "folder", groupBy: "folder" } }))
      .toMatchObject({ ok: true, config: { thenBy: "folder", groupBy: "folder" } });
    expect(applyUiConfigPatch("sidebar", defaultUiConfig("sidebar"), { baseRevision: 0, patch: { idleShelfDays: 7 } })).toMatchObject({ ok: true, config: { idleShelfDays: 7 } });
    expect(applyUiConfigPatch("sidebar", defaultUiConfig("sidebar"), { baseRevision: 0, patch: { idleShelfDays: 31 } })).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("applies a declarative patch: top-level keys replace, decorations merge, the revision moves on", () => {
    const base = defaultUiConfig("sidebar");
    const next = applyUiConfigPatch("sidebar", base, { baseRevision: 0, patch: { groupBy: "project", decorations: { badges: false } } });
    expect(next).toMatchObject({ ok: true, config: { groupBy: "project", revision: 1, decorations: { badges: false, status: true } } });
    const pinned = applyUiConfigPatch("sidebar", (next as { config: typeof base }).config, {
      baseRevision: 1, patch: { pins: [{ kind: "space", id: "sp:main:spe474ff3ac540877c875fedcb7c2b6d4a" }] },
    });
    expect(pinned).toMatchObject({ ok: true, config: { revision: 2, pins: [{ kind: "space" }] } });
  });

  it("refuses a stale revision, unknown keys, store-managed keys and values past the caps", () => {
    const base = defaultUiConfig("sidebar");
    expect(applyUiConfigPatch("sidebar", base, { baseRevision: 3, patch: { groupBy: "project" } })).toEqual({ ok: false, reason: "conflict" });
    expect(applyUiConfigPatch("sidebar", base, { baseRevision: 0, patch: { script: "alert(1)" } })).toMatchObject({ ok: false, reason: "invalid" });
    expect(applyUiConfigPatch("sidebar", base, { baseRevision: 0, patch: { revision: 99 } })).toMatchObject({ ok: false, reason: "invalid" });
    const tooMany = Array.from({ length: 65 }, (_, index) => ({ kind: "terminal", id: `t:${index}` }));
    expect(applyUiConfigPatch("sidebar", base, { baseRevision: 0, patch: { pins: tooMany } })).toMatchObject({ ok: false, reason: "invalid" });
    expect(applyUiConfigPatch("sidebar", base, { baseRevision: 0, patch: { pins: [{ kind: "space", id: "x".repeat(161) }] } }))
      .toMatchObject({ ok: false, reason: "invalid" });
    expect(applyUiConfigPatch("statusbar", defaultUiConfig("statusbar"), { baseRevision: 0, patch: { left: ["fleet", "Bad Id!"] } }))
      .toMatchObject({ ok: false, reason: "invalid" });
  });

  it("reads a hand-edited file: valid replaces, invalid reports a short reason with no file content", () => {
    expect(parseUiConfigFile("tabs", { version: 1, revision: 4, pinned: ["chat:c1"] })).toEqual({ ok: true, config: { version: 1, revision: 4, pinned: ["chat:c1"] } });
    const broken = parseUiConfigFile("rail", { version: 1, revision: 1, order: ["studio"], hidden: [], secret: "sk-live-123" });
    expect(broken).toMatchObject({ ok: false });
    expect((broken as { reason: string }).reason).not.toContain("sk-live-123");
    expect((broken as { reason: string }).reason.length).toBeLessThanOrEqual(200);
    expect(parseUiConfigFile("sidebar", "not json")).toMatchObject({ ok: false });
  });

  it("broadcasts only the surface and revision", () => {
    expect(UiConfigEventSchema.parse({ type: "ui.config.changed", surface: "sidebar", revision: 2 })).toBeTruthy();
    expect(UiConfigEventSchema.safeParse({ type: "ui.config.changed", surface: "sidebar", revision: 2, config: {} }).success).toBe(false);
  });
});
