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
});
