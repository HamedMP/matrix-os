import { describe, expect, it } from "vitest";
import { createTeamClient, TeamClientError, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";

const org = "org_2team00000000000000000001";
const inviteId = "11111111-1111-4111-8111-111111111111";
const requestId = "77777777-7777-4777-8777-777777777777";
const scopeId = "66666666-6666-4666-8666-666666666666";

function recording(answer: (method: string, path: string) => { status: number; body: unknown }) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const transport: TeamTransport = async (method, path, body) => {
    calls.push({ method, path, body });
    return answer(method, path);
  };
  return { client: createTeamClient(transport), calls };
}

const accessRequest = (state: "approving" | "approved" | "denied") => ({
  requestId, scopeId, requester: { actorId: "user_leo", displayName: "Leo Park" }, requestedLevel: "use", grantableLevel: "use",
  state, createdAt: "2026-12-08T02:00:00.000Z", expiresAt: "2026-12-22T02:00:00.000Z", revision: 2,
});

describe("team client: join and access decisions follow the server contracts", () => {
  it("reads the join-request queue, the source of the revision a decision carries", async () => {
    const page = {
      requests: [{ inviteId, actorId: "user_leo", displayName: "Leo Park", label: "Link nw-7Hq2", role: "org:member", requestedAt: "2026-12-08T02:00:00.000Z", revision: 3 }],
      nextCursor: "next",
    };
    const { client, calls } = recording(() => ({ status: 200, body: page }));
    expect(await client.invites.joinRequests(org, { limit: 25, cursor: "from" })).toEqual(page);
    expect(calls).toEqual([{ method: "GET", path: `/api/organizations/${org}/join-requests?cursor=from&limit=25`, body: undefined }]);
  });

  it("sends the join's revision with an approval, so a stale decision is refused by the server", async () => {
    const { client, calls } = recording(() => ({ status: 200, body: { status: "joined", organizationId: org, organizationName: "Northwind" } }));
    await client.invites.decide(org, inviteId, { actorId: "user_leo", decision: "approve", revision: 3 });
    expect(calls).toEqual([{
      method: "POST", path: `/api/organizations/${org}/invites/${inviteId}/decide`,
      body: { actorId: "user_leo", decision: "approve", revision: 3 },
    }]);
  });

  it("reports a decision at an old revision as a conflict", async () => {
    const { client } = recording(() => ({ status: 409, body: { error: "Changed elsewhere" } }));
    const failure = await client.invites.decide(org, inviteId, { actorId: "user_leo", decision: "deny", revision: 1 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TeamClientError);
    expect((failure as TeamClientError).kind).toBe("conflict");
  });

  it("an access approval carries the org-wide confirmation and may come back still approving", async () => {
    const { client, calls } = recording(() => ({ status: 200, body: accessRequest("approving") }));
    const decided = await client.apps.accessRequests.decide(requestId, { decision: "approve", revision: 1, confirmOrgWide: true });
    expect(decided.state).toBe("approving");
    expect(calls[0]).toEqual({ method: "POST", path: `/api/team/access-requests/${requestId}/decide`, body: { decision: "approve", revision: 1, confirmOrgWide: true } });
  });

  it("an access denial sends no org-wide confirmation", async () => {
    const { client, calls } = recording(() => ({ status: 200, body: accessRequest("denied") }));
    await client.apps.accessRequests.decide(requestId, { decision: "deny", revision: 2 });
    expect(calls[0]?.body).toEqual({ decision: "deny", revision: 2 });
  });

  it("accepts a viewer card with no published level and one whose request is being approved", async () => {
    const open = { state: "open", scopeId, appName: "Expenses", sharedBy: "Maya Chen", organizationName: "Northwind", openPath: `/shared/app/${scopeId}` };
    const waiting = {
      state: "request", scopeId, appName: "Expenses", sharedBy: "Maya Chen", organizationName: "Northwind",
      pendingRequest: { requestId, createdAt: "2026-12-08T02:00:00.000Z", state: "approving" },
    };
    const answers = [open, waiting];
    const { client } = recording(() => ({ status: 200, body: answers.shift() }));
    expect(await client.apps.viewer(scopeId)).toEqual(open);
    expect(await client.apps.viewer(scopeId)).toEqual(waiting);
  });
});
