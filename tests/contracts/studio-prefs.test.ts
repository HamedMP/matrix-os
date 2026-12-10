// Outcome: Studio restores the user's layout and tabs after a reload, and bad stored data never
// blanks the shell. Faults detected: unknown view modes leaking into Desktop/Canvas, out-of-range
// widths, unbounded tab history, one corrupt tab wiping every other tab.
import { describe, expect, it } from "vitest";
import {
  combineStudioFlags,
  DEFAULT_STUDIO_LAYOUT_PREFS,
  normalizeClientViewMode,
  parseMatrixFlagsList,
  lookupMatrixFlag,
  STUDIO_V2_FOLDER_SHARE_FLAG,
  parseStudioTabsPrefs,
  StudioComputerIdSchema,
  StudioLayoutPrefsV1Schema,
  StudioShellPrefsV1Schema,
  StudioTabsPrefsV1Schema,
  studioTabKey,
  studioComputerKind,
} from "@matrix-os/contracts/studio";

const tab = (id: string, chatId = id) => ({ id, ref: { kind: "chat" as const, computerId: "local", chatId }, title: id });

describe("studio view modes", () => {
  it("keeps studio and defaults unknown values to desktop", () => {
    expect(normalizeClientViewMode("studio")).toBe("studio");
    expect(normalizeClientViewMode("canvas")).toBe("canvas");
    expect(normalizeClientViewMode("xp")).toBe("desktop");
    expect(normalizeClientViewMode(undefined)).toBe("desktop");
  });

  it("never stores studio as the last non-Studio view", () => {
    expect(StudioShellPrefsV1Schema.safeParse({ version: 1, active: true, lastNonStudioView: "studio" }).success).toBe(false);
  });
});

describe("studio layout prefs", () => {
  it("rejects sidebar widths outside 220-480", () => {
    const at = (sidebarWidth: number) => StudioLayoutPrefsV1Schema.safeParse({ ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarWidth }).success;
    expect(at(219)).toBe(false);
    expect(at(220)).toBe(true);
    expect(at(480)).toBe(true);
    expect(at(481)).toBe(false);
  });

  it("clamps the right panel to 240-560", () => {
    const at = (width: number) => StudioLayoutPrefsV1Schema.safeParse({ ...DEFAULT_STUDIO_LAYOUT_PREFS, rightPanel: { open: true, width, tab: null } }).success;
    expect(at(239)).toBe(false);
    expect(at(560)).toBe(true);
    expect(at(561)).toBe(false);
  });
});

describe("studio tabs prefs", () => {
  it("rejects 51 open tabs", () => {
    const open = Array.from({ length: 51 }, (_, i) => tab(`t${i}`));
    expect(StudioTabsPrefsV1Schema.safeParse({ version: 1, open, closed: [], activeId: null, splitId: null }).success).toBe(false);
  });

  it("drops only the corrupt tab and counts it", () => {
    const { prefs, dropped } = parseStudioTabsPrefs({
      version: 1,
      open: [tab("a"), { id: "b", ref: { kind: "chat", computerId: "computer:../x", chatId: "c" }, title: "b" }, tab("c")],
      closed: [],
      activeId: "b",
      splitId: null,
    });
    expect(prefs.open.map((t) => t.id)).toEqual(["a", "c"]);
    expect(dropped).toBe(1);
    expect(prefs.activeId).toBe("a");
  });

  it("caps restored tabs at 50 even when storage held more", () => {
    const open = Array.from({ length: 60 }, (_, i) => tab(`t${i}`));
    const { prefs, dropped } = parseStudioTabsPrefs({ version: 1, open, closed: [], activeId: null, splitId: null });
    expect(prefs.open).toHaveLength(50);
    expect(dropped).toBe(10);
  });

  it("gives each surface instance one key", () => {
    expect(studioTabKey(tab("a").ref)).toBe(studioTabKey({ kind: "chat", computerId: "local", chatId: "a" }));
    expect(studioTabKey(tab("a").ref)).not.toBe(studioTabKey({ kind: "chat", computerId: "ssh:box", chatId: "a" }));
  });
});

describe("studio computer ids", () => {
  it("accepts the three kinds and rejects traversal", () => {
    for (const id of ["local", "ssh:build-server", "computer:main"]) expect(StudioComputerIdSchema.safeParse(id).success).toBe(true);
    for (const id of ["computer:../x", "ssh:-oProxy", "remote", "computer:", "ssh:A"]) expect(StudioComputerIdSchema.safeParse(id).success).toBe(false);
    expect(studioComputerKind("ssh:a")).toBe("ssh");
  });
});

describe("studio flags", () => {
  it("is on only when every flag is on, and off as soon as one is off", () => {
    expect(combineStudioFlags([true, true])).toBe(true);
    expect(combineStudioFlags([true, false])).toBe(false);
    expect(combineStudioFlags([null, false])).toBe(false);
    expect(combineStudioFlags([true, null])).toBeNull();
    expect(combineStudioFlags([])).toBe(false);
  });

  it("parses MATRIX_FLAGS like WS-2: names, all, and -name for off", () => {
    const flags = parseMatrixFlagsList("studio_v2, studio_v2_shell,-studio_v2_first_run,BAD NAME,studio_v2_rabbits");
    expect(flags.get("studio_v2")).toBe(true);
    expect(flags.get("studio_v2_shell")).toBe(true);
    expect(flags.get("studio_v2_first_run")).toBe(false);
    expect(flags.size).toBe(4);
    const all = parseMatrixFlagsList("all,-studio_v2_first_run");
    expect(lookupMatrixFlag(all, "studio_v2_rabbits", false)).toBe(true);
    expect(lookupMatrixFlag(all, "studio_v2_first_run", true)).toBe(false);
    expect(lookupMatrixFlag(parseMatrixFlagsList("-studio_v2,studio_v2_agents"), "studio_v2_agents", true)).toBe(false);
    expect(lookupMatrixFlag(new Map(), "studio_v2_agents", false)).toBe(false);
    expect(lookupMatrixFlag(all, "ws9_routed_browser_kill", false)).toBe(false);
    expect(lookupMatrixFlag(parseMatrixFlagsList("all,ws9_routed_browser_kill"), "ws9_routed_browser_kill", false)).toBe(true);
  });

  // ENG-767 blocker (t14m, WS-11): folder Share opens the legacy org-wide grant until the common picker and exact-root
  // grant authority are proven. Fault: a dev or QA door's MATRIX_FLAGS=all turning it on.
  it("studio_v2_folder_share turns on only when named, never through all", () => {
    expect(STUDIO_V2_FOLDER_SHARE_FLAG).toBe("studio_v2_folder_share");
    expect(lookupMatrixFlag(parseMatrixFlagsList("all"), STUDIO_V2_FOLDER_SHARE_FLAG, false)).toBe(false);
    expect(lookupMatrixFlag(parseMatrixFlagsList("all,studio_v2_folder_share"), STUDIO_V2_FOLDER_SHARE_FLAG, false)).toBe(true);
  });
});
