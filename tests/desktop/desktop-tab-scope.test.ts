// Outcome: Electron's right panel follows the active tab's own computer and project, not the connected
// runtime (bugs/ws3-phase1-tests-ci-project-context.md, Tests & CI 3h.3/83.8).
// Faults detected: a This Mac or SSH terminal reported as the connected Matrix computer, a registered surface
// on computer B reported as A, a tab's project slug resolved against the connected computer's projects while
// the tab is on another computer, the panel's computer differing from the active tab ref's computer.
import { describe, expect, it, vi } from "vitest";
import { projectPathsByComputer, rightPanelContextFor } from "@matrix-os/ui/studio";
import { desktopTabScope } from "@desktop/renderer/src/features/studio/desktop-tab-views";
import type { Tab } from "@desktop/renderer/src/stores/tabs";

const A = "computer:primary";
const tab = (fields: Partial<Tab>): Tab => ({ id: "t1", kind: "terminal", title: "t", closable: true, ...fields });
const pathsOnA = projectPathsByComputer([{ computerId: A, projects: [{ slug: "matrix-os", localPath: "projects/matrix-os" }] }]);

describe("Electron active tab scope", () => {
  it("a terminal on the connected computer is A, with its project", () => {
    expect(desktopTabScope(tab({ sessionName: "fix-ci", projectSlug: "matrix-os" }), A)).toEqual({ computerId: A, projectId: "matrix-os", activeTab: null });
  });

  it("This Mac and SSH terminals are their own computers", () => {
    expect(desktopTabScope(tab({ sessionName: "local:abc" }), A).computerId).toBe("local");
    expect(desktopTabScope(tab({ sessionName: "local:build/abc" }), A).computerId).toBe("ssh:build");
  });

  it("an SSH tab whose project slug A also has never shows A's folder, and Open File targets the SSH computer", () => {
    const openFile = vi.fn();
    const scope = desktopTabScope(tab({ sessionName: "local:build/abc", projectSlug: "matrix-os" }), A);
    const context = rightPanelContextFor(scope, pathsOnA, openFile);
    expect(context.projectPath).toBeNull();
    context.openFile("README.md");
    expect(openFile).toHaveBeenCalledWith("ssh:build", "README.md", undefined);
  });

  it("a registered surface on computer B is B, and the panel's computer matches the tab ref's", () => {
    const ref = { kind: "project" as const, computerId: "computer:staging", projectId: "matrix-os" };
    const scope = desktopTabScope(tab({ kind: "studio", studioRef: ref }), A);
    expect(scope).toEqual({ computerId: "computer:staging", projectId: "matrix-os", activeTab: ref });
    expect(rightPanelContextFor(scope, pathsOnA, vi.fn()).projectPath).toBeNull();
  });

  it("no active tab is the connected computer without a project", () => {
    expect(desktopTabScope(undefined, A)).toEqual({ computerId: A, projectId: null, activeTab: null });
  });
});
