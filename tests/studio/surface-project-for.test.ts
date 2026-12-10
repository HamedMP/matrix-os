// fid-files-office (3h.1): with a built-in tab active (e.g. 'reconnect.ts (diff)'), both hosts' right panel had no
// project, so Files and Search said 'Open a project…' while Figma keeps the project's panel. A TabSurface may declare
// projectFor(ref) (a project slug or id); both hosts' panel scope use it when the tab has no project of its own.
// Faults: the panel losing the project on a built-in tab, a throwing surface breaking the panel, a tab's own project
// overridden by its surface.
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTabSurface, surfaceProjectFor, tabSurfaces, type StudioTabRef } from "@matrix-os/ui/studio";
import { desktopTabScope } from "@desktop/renderer/src/features/studio/desktop-tab-views";
import { webPanelScope } from "../../shell/src/components/studio/web-panel-scope";

afterEach(() => tabSurfaces.clear());

const diff: StudioTabRef = { kind: "builtin", computerId: "computer:primary", path: "__source-control__", instance: "diff-abc" };
const Noop = () => null;

describe("TabSurface.projectFor", () => {
  it("returns the surface's project, and null when it throws or has none", () => {
    registerTabSurface({ id: "builtin:__source-control__", kind: "builtin", path: "__source-control__", component: Noop, projectFor: () => "matrix-os" });
    expect(surfaceProjectFor(diff)).toBe("matrix-os");
    tabSurfaces.clear();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    registerTabSurface({ id: "builtin:__source-control__", kind: "builtin", path: "__source-control__", component: Noop, projectFor: () => { throw new Error("gone"); } });
    expect(surfaceProjectFor(diff)).toBeNull();
    warn.mockRestore();
    tabSurfaces.clear();
    registerTabSurface({ id: "builtin:__source-control__", kind: "builtin", path: "__source-control__", component: Noop });
    expect(surfaceProjectFor(diff)).toBeNull();
  });

  it("Electron's panel scope uses it for a studio tab without its own project, never over the tab's own", () => {
    registerTabSurface({ id: "builtin:__source-control__", kind: "builtin", path: "__source-control__", component: Noop, projectFor: () => "matrix-os" });
    const tab = { id: "t1", kind: "studio", title: "reconnect.ts (diff)", studioRef: diff } as never;
    expect(desktopTabScope(tab, "computer:primary")).toMatchObject({ computerId: "computer:primary", projectId: "matrix-os" });
    const own = { id: "t2", kind: "studio", title: "x", studioRef: diff, projectSlug: "site" } as never;
    expect(desktopTabScope(own, "computer:primary").projectId).toBe("site");
  });

  it("Web's panel scope uses it for a built-in window", () => {
    const scope = webPanelScope({ computerId: "computer:primary", activeWindow: { path: "__source-control__" }, openedTerminal: null, sessions: [],
      builtinProject: (path) => (path === "__source-control__" ? "matrix-os" : null) });
    expect(scope.projectId).toBe("matrix-os");
    expect(webPanelScope({ computerId: "computer:primary", activeWindow: { path: "__inbox__" }, openedTerminal: null, sessions: [], builtinProject: () => null }).projectId).toBeNull();
  });
});
