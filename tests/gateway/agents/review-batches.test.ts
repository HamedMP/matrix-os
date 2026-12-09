import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReviewBatchResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsReviewRoutes } from "../../../packages/gateway/src/agents/routes/review.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};
const callerFor = (tabId: string) => ({ sessionName: `matrix-w-${"5".repeat(32)}`, paneId: tabId });

// Fault detected (spec 2782 BRD-2): review comments lost past a cap, marked addressed by
// someone who never got them or without a commit, or counts that disagree with the comments.
describe("batched review comments (BRD-2)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let sent: Array<{ tabId: string; text: string }>;
  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsReviewRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => ({ workspaceId: "w1", tabId: caller.paneId === "1" ? "t-api" : "t-web" }),
    })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  async function spawn(name: string) {
    return (await services.spawn.spawn(OWNER, { target: "tab", name, harness: "claude", clientRequestId: `req-${name}-0001`, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  }
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    sent = [];
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      sendText: async (ref, text) => { sent.push({ tabId: ref.tabId, text }); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("collects comments, sends the batch, and counts what each agent addressed in which commit", async () => {
    const api = await spawn("api");
    const web = await spawn("web");
    const created = ReviewBatchResponseSchema.parse(await (await post("/api/agents/review-batches", { title: "Reconnect review", clientRequestId: "review-req-1" })).json()).batch;
    const again = ReviewBatchResponseSchema.parse(await (await post("/api/agents/review-batches", { title: "Reconnect review", clientRequestId: "review-req-1" })).json()).batch;
    expect(again.id).toBe(created.id);
    const added = ReviewBatchResponseSchema.parse(await (await post(`/api/agents/review-batches/${created.id}/comments`, { comments: [
      { kind: "diff", path: "packages/gateway/src/reconnect.ts", line: 42, body: "Wait for close before reconnecting" },
      { kind: "diff", path: "packages/gateway/src/reconnect.ts", line: 51, endLine: 58, body: "This retry loop has no cap" },
      { kind: "markdown", path: "docs/reconnect.md", body: "Say what happens after 3 failures" },
    ] })).json()).batch;
    expect(added.counts).toEqual({ total: 3, addressed: 0 });
    const out = ReviewBatchResponseSchema.parse(await (await post(`/api/agents/review-batches/${created.id}/send`, { nodeIds: [api.id] })).json()).batch;
    expect(out).toMatchObject({ state: "sent", recipients: [{ nodeId: api.id, name: "api", state: "delivered" }] });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("reconnect.ts:42");
    expect(sent[0]!.text).toContain(added.comments[0]!.id);

    const commentId = added.comments[1]!.id;
    expect((await post(`/api/agents/review-comments/${commentId}/addressed`, { caller: callerFor("1") })).status).toBe(400);
    expect((await post(`/api/agents/review-comments/${commentId}/addressed`, { caller: callerFor("2"), commit: "3fa9c1e0" })).status).toBe(403);
    const done = ReviewBatchResponseSchema.parse(await (await post(`/api/agents/review-comments/${commentId}/addressed`, { caller: callerFor("1"), commit: "3fa9c1e0" })).json()).batch;
    expect(done.counts).toEqual({ total: 3, addressed: 1 });
    expect(done.comments[1]).toMatchObject({ addressedBy: { nodeId: api.id, name: "api" }, addressedCommit: "3fa9c1e0" });
  });

  it("caps a batch at 100 comments and refuses paths that leave the project", async () => {
    const batch = await services.reviewBatches.create(OWNER, { title: "Big", clientRequestId: "review-req-2" });
    const comment = (i: number) => ({ kind: "diff" as const, path: `src/f${i}.ts`, line: 1, body: `c${i}` });
    await services.reviewBatches.add(OWNER, batch.id, Array.from({ length: 100 }, (_, i) => comment(i)));
    await expect(services.reviewBatches.add(OWNER, batch.id, [comment(100)])).rejects.toMatchObject({ code: "conflict" });
    expect((await post(`/api/agents/review-batches/${batch.id}/comments`, { comments: [{ kind: "diff", path: "../etc/passwd", line: 1, body: "x" }] })).status).toBe(400);
    expect((await post(`/api/agents/review-batches/${batch.id}/comments`, { comments: [{ kind: "diff", path: "/etc/passwd", line: 1, body: "x" }] })).status).toBe(400);
  });
});
