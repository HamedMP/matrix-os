// Outcome: the Studio sidebar shows today's projects and terminals with one true status lane.
// Faults detected: agent status ignored, sessions lost when their project is unknown, archived projects shown.
import { describe, expect, it } from "vitest";
import { buildCurrentComputer, relativeAge, sessionStatus } from "@matrix-os/ui/studio/model";

const NOW = Date.parse("2026-12-08T02:00:00Z");

describe("current computer model", () => {
  it("maps live agent status over the session status", () => {
    expect(sessionStatus({ name: "a", visualStatus: "idle", agentVisualStatus: "waiting" })).toBe("needs-you");
    expect(sessionStatus({ name: "a", status: "degraded", visualStatus: "running" })).toBe("failed");
    expect(sessionStatus({ name: "a", status: "exited" })).toBe("done");
    expect(sessionStatus({ name: "a" })).toBe("idle");
  });

  it("groups sessions under their project and keeps unknown ones under Terminals", () => {
    const computer = buildCurrentComputer({
      id: "computer:primary", label: "Main computer", kind: "matrix", connection: "connected", now: NOW,
      projects: [{ id: "p1", slug: "matrix-os", name: "matrix-os", defaultBranch: "main" }, { slug: "old", name: "old", archivedAt: "2026-01-01" }],
      sessions: [
        { name: "fix-ci", projectId: "p1", agent: "claude", agentVisualStatus: "running", updatedAt: "2026-12-08T01:58:00Z" },
        { name: "scratch", visualStatus: "idle" },
      ],
    });
    expect(computer.projects.map((p) => p.name)).toEqual(["matrix-os", "Terminals"]);
    expect(computer.projects[0]!.sessions[0]).toMatchObject({ title: "fix-ci · claude", status: "working", meta: "2m" });
  });

  it("shows the user's terminal name, not the terminal address", () => {
    const computer = buildCurrentComputer({ id: "computer:primary", label: "Main", kind: "matrix", connection: "connected", now: NOW, projects: [],
      sessions: [{ name: "tws_0123:tt_4567", title: "fix-ci", agent: "claude" }] });
    expect(computer.projects[0]!.sessions[0]).toMatchObject({ id: "tws_0123:tt_4567", title: "fix-ci · claude" });
  });

  it("formats ages", () => {
    expect(relativeAge("2026-12-08T01:00:00Z", NOW)).toBe("1h");
    expect(relativeAge("2026-12-05T02:00:00Z", NOW)).toBe("3d");
    expect(relativeAge("garbage", NOW)).toBeUndefined();
  });
});
