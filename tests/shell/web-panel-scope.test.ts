// Outcome: Web Studio's right panel (Tests & CI 3h.3/83.8, Files 3b.6, Search 3b.14) sees the computer this
// page is served by and the active terminal's project, so Tests & CI reaches a real project on Web
// (bugs/ws3-phase1-tests-ci-project-context.md).
// Faults detected: every window reported as computer:primary with no project, a staging runtime reported as
// primary, the project folder dropped from the gateway's project list, an app window given a project.
import { describe, expect, it } from "vitest";
import { projectPathsByComputer, rightPanelContextFor } from "@matrix-os/ui/studio";
import { webPanelScope, webRuntimeComputerId } from "../../shell/src/components/studio/web-panel-scope";
import { webProjects } from "../../shell/src/components/studio/web-studio-terminals";

const sessions = [{ name: "tws_1:tt_1", status: "active" as const, projectId: "proj_1" }, { name: "tws_2:tt_2", status: "active" as const }];

describe("Web right panel scope", () => {
  it("the active terminal's project resolves to its folder on this computer", () => {
    const projects = webProjects({ projects: [{ id: "proj_1", slug: "matrix-os", name: "matrix-os", localPath: "projects/matrix-os" }] });
    const scope = webPanelScope({ computerId: "computer:staging", activeWindow: { path: "__terminal__" }, openedTerminal: "tws_1:tt_1", sessions });
    expect(scope).toEqual({ computerId: "computer:staging", projectId: "proj_1", activeTab: null });
    const context = rightPanelContextFor(scope, projectPathsByComputer([{ computerId: "computer:staging", projects }]), () => undefined);
    expect(context.projectPath).toBe("projects/matrix-os");
  });

  it("a terminal outside any project, an app and no window have no project", () => {
    expect(webPanelScope({ computerId: "computer:primary", activeWindow: { path: "__terminal__" }, openedTerminal: "tws_2:tt_2", sessions }).projectId).toBeNull();
    expect(webPanelScope({ computerId: "computer:primary", activeWindow: { path: "notes" }, openedTerminal: "tws_1:tt_1", sessions })).toEqual({
      computerId: "computer:primary", projectId: null, activeTab: { kind: "app", computerId: "computer:primary", path: "notes" },
    });
    expect(webPanelScope({ computerId: "computer:primary", activeWindow: undefined, openedTerminal: null, sessions }).projectId).toBeNull();
  });

  it("the served runtime's slot names this computer; an unreadable answer names none", () => {
    expect(webRuntimeComputerId({ runtime: { runtimeSlot: "staging" } })).toBe("computer:staging");
    expect(webRuntimeComputerId({ runtime: { runtimeSlot: null } })).toBe("computer:primary");
    expect(webRuntimeComputerId({ runtime: { runtimeSlot: "../x" } })).toBeNull();
    expect(webRuntimeComputerId("nope")).toBeNull();
  });
});
