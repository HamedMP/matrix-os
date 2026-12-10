// Outcome: a right-panel tab (Tests & CI 3h.3/83.8, Files 3b.6, Search 3b.14) sees the active tab's own
// computer and project, and Open File opens on that computer (bugs/ws3-phase1-tests-ci-project-context.md).
// Faults detected: computer A's folder shown while a tab on computer B is active because both have a project
// with the same id, Open File sent to the host's current computer instead of the tab's, a tab without a
// project showing some other project's folder, an unknown computer borrowing another computer's projects.
import { describe, expect, it, vi } from "vitest";
import { projectPathsByComputer, rightPanelContextFor } from "@matrix-os/ui/studio";

const A = "computer:primary";
const B = "computer:staging";
const paths = projectPathsByComputer([
  { computerId: A, projects: [{ slug: "matrix-os", id: "proj_a", localPath: "projects/matrix-os" }] },
  { computerId: B, projects: [{ slug: "matrix-os", id: "proj_b", localPath: "work/matrix-os-b" }] },
]);

describe("right panel context", () => {
  it("B active while A is connected: B's folder for the shared project id, and Open File goes to B", () => {
    const openFile = vi.fn();
    const ref = { kind: "project" as const, computerId: B, projectId: "matrix-os" };
    const context = rightPanelContextFor({ computerId: B, projectId: "matrix-os", activeTab: ref }, paths, openFile);
    expect(context.computerId).toBe(B);
    expect(context.projectPath).toBe("work/matrix-os-b");
    expect(context.activeTab).toBe(ref);
    context.openFile("src/index.ts", { line: 4 });
    expect(openFile).toHaveBeenCalledWith(B, "src/index.ts", { line: 4 });
  });

  it("a project id resolves by slug or id, on its own computer only", () => {
    expect(paths(A, "proj_a")).toBe("projects/matrix-os");
    expect(paths(B, "proj_a")).toBeNull();
  });

  it("a computer with no project list resolves nothing, never another computer's folder", () => {
    const context = rightPanelContextFor({ computerId: "ssh:build", projectId: "matrix-os", activeTab: null }, paths, vi.fn());
    expect(context.projectPath).toBeNull();
    expect(context.computerId).toBe("ssh:build");
  });

  it("a tab without a project has no project folder", () => {
    expect(rightPanelContextFor({ computerId: A, projectId: null, activeTab: null }, paths, vi.fn()).projectPath).toBeNull();
  });

  // Fault (fid-files-office on QA 78d7d1c4ae): Files/Search got only the gateway's absolute localPath and asked
  // /api/files for "~//home/…". The context also names the project, so they can ask the gateway for its
  // home-relative folder (files-location); projectPath stays absolute for Source control and terminal folders.
  it("names the active tab's project (id and slug) on its own computer, alongside the absolute folder", () => {
    const absolute = projectPathsByComputer([
      { computerId: A, projects: [{ slug: "site", id: "proj_site", localPath: "/home/matrix/home/projects/site/repo" }, { slug: "notes" }] },
      { computerId: B, projects: [{ slug: "site", id: "proj_other", localPath: "/srv/site" }] },
    ]);
    const bySlug = rightPanelContextFor({ computerId: A, projectId: "site", activeTab: null }, absolute, vi.fn());
    expect(bySlug.project).toEqual({ id: "proj_site", slug: "site" });
    expect(bySlug.projectPath).toBe("/home/matrix/home/projects/site/repo");
    expect(rightPanelContextFor({ computerId: A, projectId: "proj_site", activeTab: null }, absolute, vi.fn()).project).toEqual({ id: "proj_site", slug: "site" });
    expect(rightPanelContextFor({ computerId: B, projectId: "site", activeTab: null }, absolute, vi.fn()).project).toEqual({ id: "proj_other", slug: "site" });
    // A project without a folder on record (or without an id) is still named; its folder stays unknown.
    const noFolder = rightPanelContextFor({ computerId: A, projectId: "notes", activeTab: null }, absolute, vi.fn());
    expect(noFolder.project).toEqual({ id: null, slug: "notes" });
    expect(noFolder.projectPath).toBeNull();
    expect(rightPanelContextFor({ computerId: "ssh:build", projectId: "site", activeTab: null }, absolute, vi.fn()).project).toBeNull();
    expect(rightPanelContextFor({ computerId: A, projectId: null, activeTab: null }, absolute, vi.fn()).project).toBeNull();
  });
});
