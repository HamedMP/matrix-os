import { describe, expect, it, vi } from "vitest";
import { academyClientFrom, academyOrgClientFrom, createMatrixClient, MatrixClientError } from "../../packages/client/src/index.js";

const track = { id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "b", roles: [], lessonCount: 6, lessonsDone: 0, estimate: "~3 h", meta: null, tag: null };

// Fault detected: the Academy client calls the wrong operation, skips the contract projection, or returns
// the wire wrapper instead of the value the UI expects.
describe("academyClientFrom", () => {
  it("calls academy.* operations and unwraps their results", async () => {
    const call = vi.fn(async (operation: string) => {
      if (operation === "academy.tracks.list") return { tracks: [track] };
      if (operation === "academy.settings.put") return { tutorEnabled: false, contributeToTeam: true, revision: 2 };
      throw new MatrixClientError("unavailable");
    });
    const client = createMatrixClient({ platformUrl: "", gatewayTransport: { call }, auth: { kind: "session" } });
    const academy = academyClientFrom(client);
    expect(await academy.tracks.list()).toEqual([track]);
    expect(await academy.settings.put({ tutorEnabled: false, contributeToTeam: true, baseRevision: 1 })).toEqual({ tutorEnabled: false, contributeToTeam: true, revision: 2 });
    expect(call).toHaveBeenCalledWith("academy.settings.put", { tutorEnabled: false, contributeToTeam: true, baseRevision: 1 }, undefined);
    // Invalid input never reaches the transport.
    await expect(academy.lessons.start({ lessonId: "../x", computerId: "local", project: null })).rejects.toMatchObject({ code: "invalid_request" });
    expect(call).not.toHaveBeenCalledWith("academy.lessons.start", expect.anything(), undefined);
  });

  it("reaches academy.org.* on the platform transport and has no nudge path yet", async () => {
    const platform = vi.fn(async () => ({ plan: null }));
    const client = createMatrixClient({ platformUrl: "", gatewayTransport: { call: vi.fn() }, platformTransport: { call: platform }, auth: { kind: "session" } });
    const org = academyOrgClientFrom(client);
    expect(await org.plans.get({ orgId: "org_1" })).toBeNull();
    expect(platform).toHaveBeenCalledWith("academy.org.plans.get", { orgId: "org_1" }, undefined);
    await expect(org.assignments.nudge({ orgId: "org_1", assignmentId: "a" })).rejects.toMatchObject({ code: "unavailable" });
  });
});
