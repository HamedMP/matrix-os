import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, parseSidebarConfig, patchSidebarConfig } from "./config";

describe("SidebarConfig (declarative, agent-patchable)", () => {
  it("defaults reproduce Figma 95.1b: group by Space, projects shown, Idle 3d+ shelf", () => {
    expect(DEFAULT_SIDEBAR_CONFIG.groupBy).toBe("space");
    // Hamed 14:3x (Figma 97.2): one live list of lenses, then by status, is the default; 95.16's spaces pane stays a choice.
    expect(DEFAULT_SIDEBAR_CONFIG.layout).toBe("lenses");
    expect(DEFAULT_SIDEBAR_CONFIG.thenBy).toBe("status");
    expect(DEFAULT_SIDEBAR_CONFIG.showProjects).toBe(true);
    expect(DEFAULT_SIDEBAR_CONFIG.idle).toEqual({ enabled: true, days: 3 });
    expect(DEFAULT_SIDEBAR_CONFIG.sections.map((section) => section.id)).toEqual(["scopes", "list"]);
  });

  it("falls back to the defaults for anything it can't read, never throws", () => {
    expect(parseSidebarConfig(undefined)).toEqual(DEFAULT_SIDEBAR_CONFIG);
    expect(parseSidebarConfig("nope")).toEqual(DEFAULT_SIDEBAR_CONFIG);
    expect(parseSidebarConfig({ version: 99, groupBy: "space" })).toEqual(DEFAULT_SIDEBAR_CONFIG);
  });

  it("keeps the valid keys of a partly broken file and defaults the rest", () => {
    const parsed = parseSidebarConfig({ version: 1, groupBy: "folder", spaceIcon: "<script>", idle: { enabled: false, days: 7 } });
    expect(parsed.groupBy).toBe("folder");
    expect(parsed.spaceIcon).toBe(DEFAULT_SIDEBAR_CONFIG.spaceIcon);
    expect(parsed.idle).toEqual({ enabled: false, days: 7 });
  });

  it("patch applies validated keys only and reports the first error instead of applying it", () => {
    const ok = patchSidebarConfig(DEFAULT_SIDEBAR_CONFIG, { groupBy: "project" });
    expect(ok).toEqual({ ok: true, config: { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "project" } });
    const bad = patchSidebarConfig(DEFAULT_SIDEBAR_CONFIG, { groupBy: "team" });
    expect(bad.ok).toBe(false);
    const unknown = patchSidebarConfig(DEFAULT_SIDEBAR_CONFIG, { script: "alert(1)" });
    expect(unknown.ok).toBe(false);
  });

  it("bounds every number (idle days, row limit)", () => {
    expect(patchSidebarConfig(DEFAULT_SIDEBAR_CONFIG, { idle: { enabled: true, days: 0 } }).ok).toBe(false);
    expect(patchSidebarConfig(DEFAULT_SIDEBAR_CONFIG, { rowLimit: 100_000 }).ok).toBe(false);
  });
});
