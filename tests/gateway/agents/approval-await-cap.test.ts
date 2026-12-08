import { expect, it, vi } from "vitest";
import { createApprovalsService, MAX_HELD_AWAITS } from "../../../packages/gateway/src/agents/approvals-service.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

it("reserves held poll slots before a burst of concurrent lease writes", async () => {
  const { db, close } = await createAgentsTestDb();
  await bootstrapAgentsDatabase(db);
  const service = createApprovalsService({ db, inbox: createInboxService({ db }), computerId: "main" });
  const hook = { workspaceId: "w1", tabId: "t1", requestId: "cap-hook" };
  const approval = await service.register(OWNER, { ...hook, title: "Claude Code" }, {
    caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude",
    requestId: hook.requestId, sessionGeneration: "gen", actionSummary: "Bash: git status", actionDigest: "a".repeat(64),
  });
  const controller = new AbortController();
  const outcomes: unknown[] = [];
  const polls = Array.from({ length: MAX_HELD_AWAITS + 1 }, () =>
    service.await(OWNER, approval.id, hook, 30_000, controller.signal).catch((error: unknown) => outcomes.push(error)));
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
