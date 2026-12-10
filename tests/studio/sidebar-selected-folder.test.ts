// Outcome: with a folder page open, the sidebar marks the folder's project or folder group as selected, as it does a
// terminal's row. Faults detected: nothing selected on a folder page; the wrong group selected (another folder, a same
// path on another computer's different project); a non-folder tab selecting a group; a folder group missed.
import { describe, expect, it } from "vitest";
import { FOLDER_PAGE_PATH, sidebarSelectedFolderKey } from "@matrix-os/ui/studio";
import { buildSidebarModel, type SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig } from "../../packages/ui/src/studio/model/sidebar-config";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const tid = (c: string) => `tws_${c.repeat(32)}:tt_${c.repeat(32)}`;
const SOURCES: SidebarSources = {
  computers: [
    { id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
      projects: [{ id: "pantry", name: "pantry", folder: "code/pantry" }, { id: "kiki", name: "kiki", folder: "code/kiki" }],
      terminals: [
        { id: tid("a"), title: "alpha", status: "working", projectId: "pantry", updatedAt: new Date(NOW).toISOString() },
        { id: tid("b"), title: "bravo", status: "working", cwd: "scratch/notes", updatedAt: new Date(NOW).toISOString() },
      ] },
    { id: "computer:qa", label: "QA", kind: "matrix", connection: "connected", projects: [{ id: "pantry-qa", name: "Pantry", folder: "work/pantry" }], terminals: [] },
  ],
  now: NOW,
};
const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "project" } as SidebarConfig;
const rows = buildSidebarModel(config, SOURCES).rows;
const page = (computerId: string, path: string) => ({ kind: "builtin" as const, computerId, path: FOLDER_PAGE_PATH, params: { path } });

describe("sidebarSelectedFolderKey", () => {
  it("selects the project group whose root is the page's folder on its computer", () => {
    expect(sidebarSelectedFolderKey(rows, page("computer:main", "code/pantry"), SOURCES)).toBe("g:project:pantry");
    // The same-named project's root on another computer selects the same (cross-computer) group.
    expect(sidebarSelectedFolderKey(rows, page("computer:qa", "work/pantry"), SOURCES)).toBe("g:project:pantry");
    expect(sidebarSelectedFolderKey(rows, page("computer:qa", "code/pantry"), SOURCES)).toBeNull();
  });

  it("selects a folder group by its folder", () => {
    expect(sidebarSelectedFolderKey(rows, page("computer:main", "scratch/notes"), SOURCES)).toBe("g:folder:~/scratch/notes");
  });

  it("selects nothing for another tab or a folder no row stands for", () => {
    expect(sidebarSelectedFolderKey(rows, { kind: "terminal", computerId: "computer:main", sessionId: tid("a") } as never, SOURCES)).toBeNull();
    expect(sidebarSelectedFolderKey(rows, null, SOURCES)).toBeNull();
    expect(sidebarSelectedFolderKey(rows, page("computer:main", "elsewhere"), SOURCES)).toBeNull();
  });
});
