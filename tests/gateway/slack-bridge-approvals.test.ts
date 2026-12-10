/**
 * Spec 2795 R-S5/R-X3 (owner side): a Slack button decision reaches the canonical Chat approval writer
 * only through the signed bridge, only for this computer's owner, and reports whether it applied.
 */
import { Hono } from "hono";
import { startOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { describe, expect, it, vi } from "vitest";
import { signSlackBridgeRequest } from "@matrix-os/contracts/slack-bridge";
import { createSlackBridgeRoutes } from "../../packages/gateway/src/startup/slack-bridge.js";

const token = "a".repeat(64);
const decision = { ownerId: "user_owner", chatId: "chat_1", runId: "run_1", approvalId: "approval_1", decision: "approve", clientRequestId: "req_slack_1" };
function app(decideApproval = vi.fn(async () => "applied" as const)) {
  return { decideApproval, routes: createSlackBridgeRoutes({ ownerId: "user_owner", token, authority: { authorize: vi.fn() } as never, receive: vi.fn(), decideApproval }) };
}
async function post(routes: ReturnType<typeof app>["routes"], body: unknown, sign = true, path = "/api/internal/slack/approvals") {
  const raw = JSON.stringify(body);
  const headers = sign ? await signSlackBridgeRequest({ token, path, body: raw }) : {};
  return routes.request(path, { method: "POST", body: raw, headers: { "content-type": "application/json", ...headers } });
}

describe("Slack bridge approvals", () => {
  it.each([
    { canonical: "approve", result: "applied" },
    { canonical: "decline", result: "already_decided" },
    { canonical: null, result: null },
  ])("reconciles an interrupted relay with the exact canonical outcome ($canonical)", async ({ canonical, result }) => {
    const routes = new Hono();
    const getApprovalOutcome = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(canonical ? { decision: canonical } : null);
    const getPendingApproval = vi.fn().mockResolvedValue({ approvalId: decision.approvalId, risk: "low", allowedDecisions: ["approve"] });
    const submitApproval = vi.fn().mockRejectedValue(new Error("Relay interrupted"));
    const runtime = await startOwnerSlack({ app: routes, ownerId: decision.ownerId, token, collaboration: null,
      bots: undefined, repository: { getApprovalOutcome, getPendingApproval } as never, orchestrator: { submitApproval } as never,
      executionRoots: null });
    try {
      const response = await post(routes, decision);
      expect(getApprovalOutcome).toHaveBeenLastCalledWith({ type: "personal", ownerId: decision.ownerId },
        decision.chatId, decision.runId, decision.approvalId);
      expect(submitApproval).toHaveBeenCalledOnce();
      expect(response.status).toBe(result ? 200 : 503);
      if (result) expect(await response.json()).toEqual({ decided: result });
    } finally { await runtime.close(); }
  });

  it.each([["approve", "applied"], ["decline", "already_decided"], [null, "open_chat"]])(
    "reads a predecessor approval outcome without applying the recovered choice (%s)", async (canonical, result) => {
      const routes = new Hono();
      const getApprovalOutcome = vi.fn().mockResolvedValue(canonical ? { decision: canonical } : null);
      const submitApproval = vi.fn(), getPendingApproval = vi.fn();
      const runtime = await startOwnerSlack({ app: routes, ownerId: decision.ownerId, token, collaboration: null,
        bots: undefined, repository: { getApprovalOutcome, getPendingApproval } as never, orchestrator: { submitApproval } as never,
        executionRoots: null });
      try {
        const response = await post(routes, decision, true, "/api/internal/slack/approval-status");
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ decided: result });
        expect(submitApproval).not.toHaveBeenCalled();
        expect(getPendingApproval).not.toHaveBeenCalled();
      } finally { await runtime.close(); }
    },
  );

  it("applies a signed decision for this owner", async () => {
    const { routes, decideApproval } = app();
    const response = await post(routes, decision);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ decided: "applied" });
    expect(decideApproval).toHaveBeenCalledWith(decision);
  });

  it("refuses unsigned requests and another owner's decision", async () => {
    const { routes, decideApproval } = app();
    expect((await post(routes, decision, false)).status).toBe(401);
    expect((await post(routes, { ...decision, ownerId: "user_other" })).status).toBe(403);
    expect((await post(routes, { ...decision, decision: "approve_for_session" })).status).toBe(400);
    expect(decideApproval).not.toHaveBeenCalled();
  });

  it("reports a decision another surface already made", async () => {
    const { routes } = app(vi.fn(async () => "already_decided" as const));
    expect(await (await post(routes, decision)).json()).toEqual({ decided: "already_decided" });
  });
});
