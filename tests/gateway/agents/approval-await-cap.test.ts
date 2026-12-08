import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { DEFAULT_APPROVAL_OPTIONS } from "@matrix-os/contracts/agents-orchestration";
import { createApprovalsService, MAX_HELD_AWAITS } from "../../../packages/gateway/src/agents/approvals-service.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

it("reserves held poll slots before a burst of concurrent lease writes", async () => {
  const { db, close } = await createAgentsTestDb();
  await bootstrapAgentsDatabase(db);
  const service = createApprovalsService({ db, inbox: createInboxService({ db }), computerId: "main" });
  const at = Date.now();
  const approvals = await db.insertInto("agent_approvals").values(Array.from({ length: MAX_HELD_AWAITS + 1 }, (_, index) => ({
    id: randomUUID(), owner_id: index < MAX_HELD_AWAITS ? OWNER : "another-owner", node_id: `main:w1:cap-${index}:1`, workspace_id: "w1", tab_id: `cap-${index}`,
    harness: "claude", request_id: `cap-hook-${index}`, session_generation: "gen", action_summary: "Bash: git status", action_digest: "a".repeat(64),
    options: JSON.stringify(DEFAULT_APPROVAL_OPTIONS), state: "pending", revision: 1,
    hold_until: new Date(at + 120_000), expires_at: new Date(at + 120_000), created_at: new Date(at),
  }))).returning(["id", "owner_id", "tab_id", "request_id"]).execute();
  const controller = new AbortController();
  const outcomes: unknown[] = [];
  const polls = approvals.map((approval) => service.await(approval.owner_id, approval.id, {
    workspaceId: "w1", tabId: approval.tab_id, requestId: approval.request_id,
  }, 30_000, controller.signal).catch((error: unknown) => outcomes.push(error)));
  try {
    await vi.waitFor(() => {
      expect(service.stats().heldAwaits + outcomes.length).toBe(MAX_HELD_AWAITS + 1);
    }, { timeout: 10_000 });
    expect(outcomes).toEqual([expect.objectContaining({ code: "rate_limited" })]);
    expect(service.stats().heldAwaits).toBe(MAX_HELD_AWAITS);
  } finally {
    controller.abort();
    await Promise.allSettled(polls);
    service.close();
    await close();
  }
});
