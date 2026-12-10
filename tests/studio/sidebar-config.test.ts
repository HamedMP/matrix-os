// @vitest-environment jsdom
// Sidebar option A, slice 1 (requests/sidebar-option-a.md): the sidebar is built from a declarative, bounded config
// that an agent can change later. Faults detected: a corrupt or hostile stored config breaking the sidebar, unknown
// values (a groupBy the model cannot render) getting through, the pins list growing without bound, one owner's
// config leaking to another, and a patch mutating the caller's config.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applySidebarConfigPatch, DEFAULT_SIDEBAR_CONFIG, MAX_SIDEBAR_PINS, parseSidebarConfig,
} from "../../packages/ui/src/studio/model/sidebar-config";

const KEY = (owner: string) => `matrix.studio.sidebar.config.v1:${owner}`;

async function load() {
  vi.resetModules();
  return import("../../packages/ui/src/studio/model/sidebar-config");
}

describe("SidebarConfig", () => {
  beforeEach(() => { localStorage.clear(); });

  it("defaults reproduce 95.1b Space: spaces pane, scoped list, chats, every decoration on, no pins", () => {
    expect(DEFAULT_SIDEBAR_CONFIG).toEqual({
      version: 1,
      groupBy: "space",
      sections: [{ id: "spaces", visible: true }, { id: "scoped", visible: true }, { id: "chats", visible: true }],
      decorations: { agentIcon: true, status: true, meta: true, badges: true },
      idleShelfDays: 3,
      pins: [],
    });
  });

  it("parses a stored config and falls back field by field on bad values", () => {
    expect(parseSidebarConfig({ version: 1, groupBy: "folder" }).groupBy).toBe("folder");
    const odd = parseSidebarConfig({ version: 1, groupBy: "status", idleShelfDays: 9999, decorations: { meta: false, junk: 1 }, pins: ["t:a:b:c", 4] });
    expect(odd.groupBy).toBe("space");
    expect(odd.idleShelfDays).toBe(3);
    expect(odd.decorations).toEqual({ agentIcon: true, status: true, meta: false, badges: true });
    expect(odd.pins).toEqual(["t:a:b:c"]);
    expect(parseSidebarConfig("nope")).toEqual(DEFAULT_SIDEBAR_CONFIG);
    expect(parseSidebarConfig(null)).toEqual(DEFAULT_SIDEBAR_CONFIG);
  });

  it("keeps each section once, in the stored order, and adds missing ones at the end", () => {
    const parsed = parseSidebarConfig({ sections: [{ id: "chats", visible: false }, { id: "chats", visible: true }, { id: "bogus", visible: true }] });
    expect(parsed.sections).toEqual([{ id: "chats", visible: false }, { id: "spaces", visible: true }, { id: "scoped", visible: true }]);
  });

  it("applies a typed patch without mutating the input", () => {
    const before = structuredClone(DEFAULT_SIDEBAR_CONFIG);
    const next = applySidebarConfigPatch(DEFAULT_SIDEBAR_CONFIG, { groupBy: "project", decorations: { badges: false }, pins: { add: ["t:c:w:t1"] } });
    expect(next.groupBy).toBe("project");
    expect(next.decorations.badges).toBe(false);
    expect(next.decorations.status).toBe(true);
    expect(next.pins).toEqual(["t:c:w:t1"]);
    expect(DEFAULT_SIDEBAR_CONFIG).toEqual(before);
    expect(applySidebarConfigPatch(next, { pins: { remove: ["t:c:w:t1"] } }).pins).toEqual([]);
  });

  it("ignores an invalid patch as a whole", () => {
    const next = applySidebarConfigPatch(DEFAULT_SIDEBAR_CONFIG, { groupBy: "status" } as never);
    expect(next).toEqual(DEFAULT_SIDEBAR_CONFIG);
  });

  it("caps pins at MAX_SIDEBAR_PINS, deduplicated, newest kept", () => {
    let config = DEFAULT_SIDEBAR_CONFIG;
    for (let i = 0; i < MAX_SIDEBAR_PINS + 10; i += 1) config = applySidebarConfigPatch(config, { pins: { add: [`t:c:w:t${i}`] } });
    config = applySidebarConfigPatch(config, { pins: { add: [`t:c:w:t${MAX_SIDEBAR_PINS + 9}`] } });
    expect(config.pins).toHaveLength(MAX_SIDEBAR_PINS);
    expect(config.pins).not.toContain("t:c:w:t0");
    expect(config.pins.at(-1)).toBe(`t:c:w:t${MAX_SIDEBAR_PINS + 9}`);
    expect(parseSidebarConfig({ pins: Array.from({ length: 500 }, (_, i) => `k${i}`) }).pins).toHaveLength(MAX_SIDEBAR_PINS);
  });

  it("persists per owner across a reload, and corrupt storage reads as the default", async () => {
    const first = await load();
    const a = renderHook(() => first.useSidebarConfig("owner_a"));
    act(() => a.result.current[1]({ groupBy: "computer" }));
    expect(a.result.current[0].groupBy).toBe("computer");
    expect(JSON.parse(localStorage.getItem(KEY("owner_a")) ?? "{}").groupBy).toBe("computer");

    localStorage.setItem(KEY("owner_b"), "{not json");
    const reloaded = await load();
    expect(renderHook(() => reloaded.useSidebarConfig("owner_a")).result.current[0].groupBy).toBe("computer");
    expect(renderHook(() => reloaded.useSidebarConfig("owner_b")).result.current[0]).toEqual(reloaded.DEFAULT_SIDEBAR_CONFIG);
    // No owner (dev doors, signed out) still works, under its own key.
    expect(renderHook(() => reloaded.useSidebarConfig(null)).result.current[0].groupBy).toBe("space");
  });

  it("refuses an oversized stored record", async () => {
    localStorage.setItem(KEY("owner_c"), JSON.stringify({ groupBy: "folder", pad: "x".repeat(40_000) }));
    const mod = await load();
    expect(renderHook(() => mod.useSidebarConfig("owner_c")).result.current[0].groupBy).toBe("space");
  });
});
