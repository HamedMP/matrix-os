import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import { CollaborationChatCommands } from "../../../packages/gateway/src/chat/collaboration-commands.js";
import { slackIdentity } from "../../../packages/gateway/src/slack/repository.js";
import { sanitizeSlackSharedRetryParts } from "../../../packages/gateway/src/slack/stored-request.js";
import { runSlackStorageScrub } from "../../../packages/gateway/src/slack/storage-scrub.js";
import { enqueueSlackCompanyPrompt } from "../slack-company-queue-support.js";
import { createSlackMessagingFixture } from "../slack-messaging-fixture.js";
import { priorSlackRequest, priorSlackSender } from "../slack-prior-writer-fixture.js";

// ENG-769 run 6 composed acceptance: WS-13's producer (sanitizeSlackSharedRetryParts) mounted on WS-5's retry writer.

type Fixture = Awaited<ReturnType<typeof createSlackMessagingFixture>>;
let next = 900;
const uuid = () => `76000000-0000-4000-8000-${(next++).toString().padStart(12, "0")}`;

async function storedPrior(f: Fixture, verifiedHash: string | null = null) {
  const seeded = await enqueueSlackCompanyPrompt(f.fixture, priorSlackRequest, priorSlackSender);
  const original = await f.db.updateTable("chat_queued_turns").set({ status: "interrupted" })
    .where("chat_id", "=", seeded.chatId).returningAll().executeTakeFirstOrThrow();
  await sql`UPDATE slack_company_inbox SET state = 'accepted', queued_turn_id = ${original.id}, verified_request_sha256 = ${verifiedHash}
    WHERE id = ${original.actor_request_id}::uuid`.execute(f.db);
  const commands = new CollaborationChatCommands({
    db: f.db, now: () => new Date(seeded.now), sanitizeRetryParts: sanitizeSlackSharedRetryParts,
    submitApproval: vi.fn(async () => undefined), reconcileApproval: vi.fn(async () => "failed" as const),
    submitCancellation: vi.fn(async () => undefined),
  });
  const revision = async () => Number((await f.db.selectFrom("chats").select("revision").where("id", "=", seeded.chatId)
    .executeTakeFirstOrThrow()).revision);
  const retry = async (requestId: string, newRequestId: string) => commands.retry({
    scopeId: seeded.scopeId, actorId: f.actors.owner, requestId, newRequestId, clientRequestId: uuid(),
    payloadHash: "e".repeat(64), expectedRevision: await revision(),
  });
  const parts = async (id: string) => (await f.db.selectFrom("chat_queued_turns").select("parts").where("id", "=", id)
    .executeTakeFirstOrThrow()).parts;
  return { ...seeded, original, retry, parts };
}

it("retries a stored pre-upgrade Slack request with the sender's whole message and no Brain excerpt, twice", async () => {
  const f = await createSlackMessagingFixture();
  try {
    // Restore the prior writer's persisted row behind an already completed scan.
    // Neither retry nor the claim can rely on another background pass.
    const scan = { db: f.db, ownerId: f.actors.owner, now: () => new Date(f.now.getTime() + 1_000) };
    expect(await runSlackStorageScrub(scan)).toMatchObject({ failures: 0, deferred: 0 });
    expect((await runSlackStorageScrub(scan)).skipped).toBe(true);
    const s = await storedPrior(f);
    expect(await s.parts(s.original.id)).toEqual([{ type: "text", text: priorSlackRequest }]);
    expect((await s.retry(s.original.id, "qturn_accept_retry_1")).state).toBe("completed");
    expect(await s.parts("qturn_accept_retry_1")).toEqual([{ type: "text", text: priorSlackSender }]);

    const claimed = await s.repository.claimNextQueuedTurn({ type: "personal", ownerId: f.actors.owner }, {
      chatId: s.chatId, collaborationScopeId: s.scopeId, turnId: "cturn_accept_retry", runId: "run_accept_retry",
      messageId: "msg_accept_retry", claimedAt: s.now });
    expect(claimed?.message.parts).toEqual([{ type: "text", text: priorSlackSender }]);

    // The claimed retry is lost; the second retry still resolves the original Slack receipt as its root.
    await f.db.updateTable("chat_queued_turns").set({ status: "interrupted" }).where("id", "=", "qturn_accept_retry_1").execute();
    expect((await s.retry("qturn_accept_retry_1", "qturn_accept_retry_2")).state).toBe("completed");
    expect(await s.parts("qturn_accept_retry_2")).toEqual([{ type: "text", text: priorSlackSender }]);
  } finally { await f.fixture.destroy(); }
});

it("keeps independently verified Brain evidence on retry", async () => {
  const f = await createSlackMessagingFixture();
  try {
    const s = await storedPrior(f, slackIdentity(priorSlackRequest));
    await s.retry(s.original.id, "qturn_accept_verified");
    expect(await s.parts("qturn_accept_verified")).toEqual([{ type: "text", text: priorSlackRequest }]);
  } finally { await f.fixture.destroy(); }
});

it("keeps a Matrix-authored request quoting the same excerpt in the same Slack Chat", async () => {
  const f = await createSlackMessagingFixture();
  try {
    const s = await storedPrior(f);
    const actorRequestId = uuid();
    const id = "qturn_matrix_quote";
    const parts = [{ type: "text", text: priorSlackRequest }];
    await f.db.insertInto("chat_queued_turns").values({
      ...s.original, id, accepted_seq: 2, position: 2, actor_request_id: actorRequestId,
      client_request_id: `req_${actorRequestId.replaceAll("-", "")}`, parts: JSON.stringify(parts),
    }).execute();
    expect((await s.retry(id, "qturn_matrix_quote_retry")).state).toBe("completed");
    expect(await s.parts("qturn_matrix_quote_retry")).toEqual(parts);
  } finally { await f.fixture.destroy(); }
});

it("fails the retry with nothing written when the Slack receipt binding is wrong", async () => {
  const f = await createSlackMessagingFixture();
  try {
    const s = await storedPrior(f);
    await sql`UPDATE slack_company_inbox SET queued_turn_id = NULL, expected_revision = NULL WHERE id = ${s.original.actor_request_id}::uuid`.execute(f.db);
    await expect(s.retry(s.original.id, "qturn_accept_unbound")).rejects.toMatchObject({ code: "unavailable" });
    expect(await f.db.selectFrom("chat_queued_turns").select("id").where("id", "=", "qturn_accept_unbound").executeTakeFirst()).toBeUndefined();
  } finally { await f.fixture.destroy(); }
});
