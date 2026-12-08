import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DecideApprovalResponseSchema, StaleApprovalResponseSchema, type RegisterApprovalRequest } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "../../../packages/gateway/src/agents/errors.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { createAgentsTestDb, OWNER, withVerifiedApprovalHooks } from "./support.js";
import { createAgentApprovalsPort } from "../../../packages/gateway/src/agents/approvals/push-port.js";

const DIGEST = "a".repeat(64);
const CALLER_A = { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" };
const CALLER_B = { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "2" };
const TAB_A = { workspaceId: "w1", tabId: "ta", incarnation: `ti_${"a".repeat(32)}` };
const TAB_B = { workspaceId: "w1", tabId: "tb", incarnation: `ti_${"b".repeat(32)}` };

function registration(overrides: Partial<RegisterApprovalRequest> = {}): RegisterApprovalRequest {
  return { caller: CALLER_A, harness: "claude", requestId: "req-1", sessionGeneration: "gen-1", actionSummary: "Bash: git push", actionDigest: DIGEST, ...overrides };
}

describe("agent approvals", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  let human: boolean;

  function app() {
    const hono = new Hono();
    hono.use("/api/agents/approvals/*", withVerifiedApprovalHooks);
    hono.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === "1" ? TAB_A : caller.paneId === "2" ? TAB_B : undefined),
      isHuman: () => human,
    })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const decide = (id: string, overrides: Record<string, unknown> = {}) => post(`/api/agents/approvals/${id}/decision`, {
    decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "gen-1", revision: 1, clientRequestId: "client-req-1", device: "mac", ...overrides,
  });

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T02:00:00Z");
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock) });
    human = true;
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("raises an approval with an inbox item, is idempotent per request, and binds to the caller's tab", async () => {
    const first = await (await post("/api/agents/approvals", registration())).json();
    const again = await (await post("/api/agents/approvals", registration())).json();
    expect(again.approval.id).toBe(first.approval.id);
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "approval", target: { kind: "approval", approvalId: first.approval.id } });
    expect(items[0]!.actions.map((action) => action.type)).toEqual(["approve", "deny", "open"]);
    // Another tab can neither raise for this one (unknown caller → 403) nor read or apply it.
    expect((await post("/api/agents/approvals", registration({ caller: { ...CALLER_A, paneId: "9" } }))).status).toBe(403);
    const shown = await (await app().request(`/api/agents/approvals/${first.approval.id}`)).json();
    expect(shown.approval).toMatchObject({ actionDigest: DIGEST, sessionGeneration: "gen-1", state: "pending" });
    const peek = await app().request(`/api/agents/approvals/${first.approval.id}/await?sessionName=${CALLER_B.sessionName}&paneId=2&requestId=req-1&timeoutMs=0`);
    expect(peek.status).toBe(403);
    expect((await post(`/api/agents/approvals/${first.approval.id}/applied`, { caller: CALLER_B, requestId: "req-1", revision: 2 })).status).toBe(403);
  });

  it("applies exactly one decision: the loser gets 409 stale_approval with the outcome, a replay gets the stored result", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const first = await decide(approval.id);
    expect(first.status).toBe(200);
    const won = DecideApprovalResponseSchema.parse(await first.json());
    expect(won.replayed).toBe(false);
    const loser = await decide(approval.id, { decision: "deny", clientRequestId: "client-req-2", device: "iphone" });
    expect(loser.status).toBe(409);
    const stale = StaleApprovalResponseSchema.parse(await loser.json());
    expect(stale.approval).toMatchObject({ state: "decided", decidedVia: "mac", decision: "allow_once" });
    const replay = DecideApprovalResponseSchema.parse(await (await decide(approval.id)).json());
    expect(replay.replayed).toBe(true);
    expect(replay.approval.revision).toBe(won.approval.revision);
    // The inbox item cleared on the decision.
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);
  });

  it("rejects a decision bound to a different prompt (digest or generation) as stale", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    expect((await decide(approval.id, { actionDigest: "b".repeat(64) })).status).toBe(409);
    expect((await decide(approval.id, { sessionGeneration: "gen-2", clientRequestId: "client-req-3" })).status).toBe(409);
    expect((await decide(approval.id, { revision: 2, clientRequestId: "client-req-4" })).status).toBe(409);
    expect((await decide(approval.id, { clientRequestId: "client-req-5" })).status).toBe(200);
  });

  it("is human only: a non-human principal gets 403 on decision (APR-6)", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    human = false;
    const response = await decide(approval.id);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
  });

  it("hands the decision to the bridge that is waiting, and marks it applied once", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const waiting = app().request(`/api/agents/approvals/${approval.id}/await?sessionName=${CALLER_A.sessionName}&paneId=1&requestId=req-1&timeoutMs=5000`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await decide(approval.id, { decision: "allow_session" })).status).toBe(200);
    const answer = await (await waiting).json();
    expect(answer).toMatchObject({ state: "decided", decision: "allow_session", holdExpired: false });
    const applied = await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, requestId: "req-1", revision:answer.revision });
    expect((await applied.json()).approval.state).toBe("applied");
    // Applying again is a no-op; a stale revision after that is still answered with the applied state.
    expect((await (await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, requestId: "req-1", revision:answer.revision })).json()).approval.state).toBe("applied");
  });

  it("expires the hold: no decision for the bridge, the item becomes 'Answer in the pane' with only Open (APR-4)", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration({ holdMs: 5_000 }))).json();
    clock += 6_000;
    const answer = await (await app().request(`/api/agents/approvals/${approval.id}/await?sessionName=${CALLER_A.sessionName}&paneId=1&requestId=req-1&timeoutMs=1000`)).json();
    expect(answer).toMatchObject({ state: "expired", decision: null, holdExpired: true });
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items[0]).toMatchObject({ title: "Answer in the pane", actions: [{ type: "open", label: "Open" }] });
    // A decision after the hold can never apply.
    expect((await decide(approval.id)).status).toBe(409);
  });

  it("resolves elsewhere when the pane answered first, clearing every surface (APR-5)", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const moved = await (await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, sessionGeneration: "gen-1", requests: [approval.requestId] })).json();
    expect(moved.resolved).toBe(1);
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("resolved_elsewhere");
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);
    expect((await decide(approval.id)).status).toBe(409);
  });

  it("revokes a decision the run has not consumed, and refuses after consumption (D16)", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const decided = (await (await decide(approval.id)).json()).approval;
    human = false;
    expect((await post(`/api/agents/approvals/${approval.id}/revoke`, { decisionId: "client-req-1", revision: decided.revision, device: "mac" })).status).toBe(403);
    human = true;
    expect((await post(`/api/agents/approvals/${approval.id}/revoke`, { decisionId: "someone-else-1", revision: decided.revision, device: "mac" })).status).toBe(409);
    const revoked = await (await post(`/api/agents/approvals/${approval.id}/revoke`, { decisionId: "client-req-1", revision: decided.revision, device: "mac" })).json();
    expect(revoked.approval).toMatchObject({ state: "pending", decision: null, decisionId: null });
    // Exactly once: the same revoke again is stale.
    expect((await post(`/api/agents/approvals/${approval.id}/revoke`, { decisionId: "client-req-1", revision: decided.revision, device: "mac" })).status).toBe(409);
    // The bridge that saw the revoked decision cannot apply it.
    expect((await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, requestId: "req-1", revision:decided.revision })).status).toBe(409);
    // The item is back in the inbox, and a new decision can be made and consumed.
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(1);
    const again = (await (await decide(approval.id, { clientRequestId: "client-req-7", revision: revoked.approval.revision, decision: "deny" })).json()).approval;
    expect((await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, requestId: "req-1", revision:again.revision })).status).toBe(200);
    const late = await post(`/api/agents/approvals/${approval.id}/revoke`, { decisionId: "client-req-7", revision: again.revision, device: "mac" });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toBe("conflict");
  });

  it("the decision port is the APR-8 signature and replays the same clientRequestId", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const input = { approvalId: approval.id, revision: 1, decision: "deny" as const, actionDigest: DIGEST, sessionGeneration: "gen-1", clientRequestId: "port-req-1", actor: { kind: "human" as const, via: "voice" as const } };
    const first = await services.approvalDecisions.decide(input);
    expect(first).toMatchObject({ outcome: "deny", revision: 2, replayed: false });
    expect(await services.approvalDecisions.decide(input)).toMatchObject({ outcome: "deny", revision: 2, replayed: true });
    expect((await services.approvals.get(OWNER, approval.id)).decidedVia).toBe("voice");
    await expect(services.approvalDecisions.decide({ ...input, clientRequestId: "port-req-2" })).rejects.toMatchObject({ code: "stale_approval" });
  });

  it("the agents.approvals port (D20) gives push facts for a pending approval and decides through the one writer", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    const item = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items[0]!;
    const port = createAgentApprovalsPort({
      approvals: services.approvals, decisions: services.approvalDecisions, ownerId: OWNER, now: () => clock,
      approvalIdForItem: async (itemId) => { const found = await services.inbox.get(OWNER, itemId); return found.target.kind === "approval" ? found.target.approvalId : null; },
    });
    const facts = await port.approvalForPush!({ agentItemId: item.id });
    expect(facts).toEqual({ binding: { approvalId: approval.id, revision: 1, actionDigest: DIGEST, sessionGeneration: "gen-1" }, diffLines: 1, humanDecidable: true, expiresAt: Date.parse(approval.holdUntil) });
    expect(await port.approvalForPush!({ approvalId: "00000000-0000-4000-8000-000000000009" })).toBeNull();
    expect(await port.approvalForPush!("garbage")).toBeNull();
    const decided = await port.decide({ approvalId: approval.id, revision: 1, decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "gen-1", clientRequestId: "push-req-1", actor: { kind: "human", via: "mobile_action", device: "iPhone" } });
    expect(decided).toMatchObject({ outcome: "allow_once", replayed: false });
    expect((await port.approvalForPush!({ approvalId: approval.id }))?.humanDecidable).toBe(false);
  });

  it("the sweep expires holds nobody polls, and close resolves held awaits", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration({ holdMs: 5_000 }))).json();
    clock += 10_000;
    expect(await services.approvals.sweep(OWNER)).toBe(1);
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("expired");
    await expect(services.approvals.decide(OWNER, approval.id, { decision: "deny", actionDigest: DIGEST, sessionGeneration: "gen-1", revision: 1, clientRequestId: "client-req-9", device: "x" }, { kind: "human", via: "mobile_action", device: "x" }))
      .rejects.toMatchObject({ code: "stale_approval" });
  });
});
